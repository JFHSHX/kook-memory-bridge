import { summarizeCodex } from './codex-capture.js';

// DSH 会话记录归一成 Codex 通知事件的形状，复用 summarizeCodex 的全部质量闸门：
// opt-out、敏感内容跳过、成果句抽取（最多三句、380 字）、deviceScope 判定。
export function turnEvent(turn) {
  return {
    type: 'agent-turn-complete',
    'input-messages': turn.inputMessages,
    'last-assistant-message': turn.answer,
  };
}

export function summarizeDsh(event) {
  return summarizeCodex(event);
}

function textOf(message) {
  const content = message?.content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
}

// 抽取已完成回合：只认 source.kind === 'user' 的真实用户输入；
// 系统注入（审批、时间、技能目录等）不计入。aborted 回合不产出但照常推进水位。
// 回合边界在全量记录数组里按 turn/start→turn/end 回查：DSH 的回合常跨多次轮询，
// 用户输入与最终回答可能低于水位，回查保证长回合也能完整抽取。
export function collectTurns(records, watermark = -1, floor = -1) {
  const endSequences = [];
  const turns = [];
  let maxSeq = watermark;
  const seqOf = (record) => Number(record?.seq);
  for (const record of records) {
    const seq = seqOf(record);
    if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
  }
  for (let endIdx = 0; endIdx < records.length; endIdx++) {
    const record = records[endIdx];
    const seq = seqOf(record);
    if (!Number.isFinite(seq) || seq <= watermark) continue;
    if (record.type !== 'turn/end') continue;
    const turn = record.data?.turn;
    if (record.data?.reason?.kind !== 'completed' || !Number.isInteger(turn)) continue;
    // 回查回合边界：turn/end 之前最近的该回合 turn/start；找不到退回上一个
    // turn/end；再没有则取水位之后的首条新记录，绝不把更早的历史卷进来。
    let startIdx = -1;
    let boundaryIdx = -1;
    for (let i = endIdx - 1; i >= 0; i--) {
      const r = records[i];
      if (r.type === 'turn/start' && r.data?.turn === turn) {
        startIdx = i;
        break;
      }
      if (r.type === 'turn/end') {
        boundaryIdx = i;
        break;
      }
    }
    let from;
    if (startIdx >= 0) from = startIdx + 1;
    else if (boundaryIdx >= 0) from = boundaryIdx + 1;
    else {
      from = endIdx;
      for (let i = 0; i < endIdx; i++) {
        const s = seqOf(records[i]);
        if (Number.isFinite(s) && s > watermark) {
          from = i;
          break;
        }
      }
    }
    let startedBeforeOptIn = false;
    const inputMessages = [];
    let answer = '';
    for (let i = from; i < endIdx; i++) {
      const r = records[i];
      const data = r.data || {};
      if (r.type === 'user/message' && data.source?.kind === 'user') {
        if (!Number.isFinite(seqOf(r)) || seqOf(r) <= floor) startedBeforeOptIn = true;
        const text = textOf(data.message || data);
        if (text.trim()) inputMessages.push(text);
      } else if (r.type === 'assistant/message' && data.turn === turn) {
        const text = textOf(data.message);
        if (text.trim()) answer = text;
      }
    }
    if (!startedBeforeOptIn && answer && inputMessages.length) {
      turns.push({ turn, inputMessages, answer });
      endSequences.push(seq);
    }
  }
  return { turns, endSequences, watermark: maxSeq };
}
