import { canonicalTag, isInactive } from './retrieval-hints.js';
import { deviceKey } from './devices.js';

const CONTINUATIONS = new Set([
  '继续', '好的', '好', '嗯', '是的', '对', '没错', '没问题', '可以', '行', '收到', '了解', '明白',
  '开始', '执行', '重试', '再来', '确认', '同意', '谢谢', '感谢', 'ok', 'okay', 'yes', 'continue',
]);

export function normalizeFactText(value) {
  return String(value || '').normalize('NFKC').toLocaleLowerCase().trim()
    .replace(/\s+/g, ' ')
    // 保留比较符、前导小数点和逻辑取反，不把 <30、>30 或 .5、5 合并。
    .replace(/^[，。？、,?；;：:"“”‘’（）()[\]{}《》]+|[，。！？、,.!?；;：:"“”‘’（）()[\]{}《》]+$/g, '');
}

export function lowValueAutoFactReason(value) {
  const text = String(value || '').normalize('NFKC').trim();
  if (!text) return 'empty';
  const compact = normalizeFactText(text);
  if (!compact) return 'empty';
  if (CONTINUATIONS.has(compact)) return 'continuation';
  if (/^像.{1,80}一样$/.test(compact)) return 'meta-reference';
  const withoutActor = compact.replace(/^(用户|系统|服务|应用|助手|dsh|kook|user|assistant)/i, '');
  if (/^(已|已经|刚刚|刚)?(完成)?(重启|重新启动|restart)(了|完成)?$/i.test(withoutActor)
    || /^(重启|重新启动|restart)(已|已经)?完成$/i.test(withoutActor)) return 'transient-status';
  // 疑问句也可能包含明确偏好（如“以后都用 pnpm，好吗？”），不能用正则猜语义。
  return '';
}

export function shouldSkipAutoCapture(session, prompt, assistant) {
  const conversation = [prompt, assistant].filter(Boolean).join('\n\n');
  return conversation === session.capturedConversation || (!assistant && prompt === session.capturedPrompt);
}

const sorted = values => [...new Set(values || [])].sort();
const tags = values => sorted((values || []).map(canonicalTag));
const systemFields = new Set([
  'sourceDevice', 'sourceDeviceName', 'deviceScope',
  'mode', 'chunkIndex', 'contentHash', 'extractionIndex', 'linkPruned', 'explicitLinks', 'hintsPruned',
  'duplicateOf', 'duplicateMatch', 'duplicateScore', 'embeddingFallback', 'embeddingSkipped', 'editedAt',
]);

// 自动抓取和手动写入共用边界。分片、分块由文档写入逻辑按位置核对。
export function factScope(entry) {
  const meta = entry.metadata || {};
  if ((entry.kind || 'memory') !== 'memory' || entry.factType === 'observation' || isInactive(entry)
      || meta.splitTotal > 1 || meta.chunkTotal > 1 || meta.chunkRequest) return null;
  const hints = entry.retrieval || {};
  const aliases = Object.keys(hints.aliases || {}).sort().map(key => [key, sorted(hints.aliases[key])]);
  // 自动补出的链接会随索引变化，不能参与比较。老索引没有标记时保守保留显式关系。
  const explicit = entry.msgId ? (meta.explicitLinks || 0) : entry.links?.length;
  const links = (entry.links || []).slice(0, explicit);
  const custom = Object.keys(meta).filter(key => !systemFields.has(key)).sort().map(key => [key, meta[key]]);
  return JSON.stringify([
    entry.bank || 'default', deviceKey(entry), entry.factType || 'world', entry.occurredStart, entry.occurredEnd, entry.context || null,
    tags(entry.tags || ['#fact']), tags(entry.privateTags), tags(hints.topics), sorted(hints.keywords), aliases,
    hints.purpose, hints.status, hints.validUntil, hints.stateKey, hints.validFrom, sorted(entry.scope), custom,
    sorted((entry.entities || []).map(e => JSON.stringify([e.type, e.canonical || e.name || e]))),
    sorted(links.map(link => JSON.stringify([link.type, link.target, link.weight]))),
  ]);
}

export function filterAutoCaptureUnits(units, existing) {
  const keyOf = entry => {
    const hash = entry.contentHash || entry.metadata?.contentHash;
    const scope = hash && factScope(entry);
    return scope ? JSON.stringify([scope, hash, normalizeFactText(entry.text)]) : null;
  };
  // 跨文档同文可能是新的项目进展，交给 consolidation 强化证据；这里只做同文档幂等和批内去重。
  const seen = new Set(existing.filter(entry => entry.kind === 'memory').map(keyOf).filter(Boolean));
  const kept = [];
  const lowValue = [];
  const duplicates = [];
  for (const unit of units) {
    const reason = lowValueAutoFactReason(unit.text);
    if (reason) { lowValue.push({ text: unit.text, reason }); continue; }
    const key = keyOf(unit);
    if (key && seen.has(key)) { duplicates.push(unit.text); continue; }
    if (key) seen.add(key);
    kept.push(unit);
  }
  return { units: kept, lowValue, duplicates };
}
