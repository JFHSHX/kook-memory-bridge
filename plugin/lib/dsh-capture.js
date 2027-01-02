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

// 按 seq 顺序扫描已解析的会话记录，抽取已完成回合的输入与最终回答。
// 只认 source.kind === 'user' 的真实用户输入；系统注入（审批、时间、技能目录等）不计入。
// aborted 回合不产出但照常推进水位；水位之前的记录一律忽略。
export function collectTurns(records, watermark = -1) {
  const turns = [];
  let inputs = [];
  const answers = new Map();
  let maxSeq = watermark;
  for (const record of records) {
    const seq = Number(record?.seq);
    if (!Number.isFinite(seq) || seq <= maxSeq) continue;
    maxSeq = seq;
    const data = record.data || {};
    if (record.type === 'user/message' && data.source?.kind === 'user') {
      const text = textOf(data.message || data);
      if (text.trim()) inputs.push(text);
    } else if (record.type === 'assistant/message' && Number.isInteger(data.turn)) {
      const text = textOf(data.message);
      if (text.trim()) answers.set(data.turn, text);
    } else if (record.type === 'turn/end') {
      const turn = data.turn;
      if (data.reason?.kind === 'completed' && Number.isInteger(turn)) {
        const answer = answers.get(turn);
        if (answer && inputs.length) turns.push({ turn, inputMessages: inputs.slice(), answer });
      }
      inputs = [];
      answers.delete(turn);
    }
  }
  return { turns, watermark: maxSeq };
}
