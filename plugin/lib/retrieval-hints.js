import { redactSecrets } from './defense.js';

export const fold = value => String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

// Keep a full version together. Exclude IPv4, partial components and
// identifiers such as "sdk1.2.3". A trailing sentence period is allowed.
export function versionTokens(text) {
  const result = new Set();
  for (const m of fold(text).matchAll(/(?<![\w.])v?(\d+\.\d+\.\d+(?:-[a-z0-9-]+(?:\.[a-z0-9-]+)*)?(?:\+[a-z0-9-]+(?:\.[a-z0-9-]+)*)?)(?![\w+-]|\.\w)/g)) {
    result.add(m[1]);
  }
  return result;
}

export const TAG_QUERY_ALIASES = Object.freeze({
  retrieval: ['检索', '召回'], embedding: ['嵌入', '向量', '向量模型', '向量化'], relevance: ['相关性', '相关度'],
  dedup: ['去重', '重复'], preference: ['偏好'], deployment: ['部署'], testing: ['测试'],
  security: ['安全', '隐私'], frontend: ['前端'], backend: ['后端'],
  decision: ['决策', '决定'], performance: ['性能', '延迟'], cost: ['成本', '费用'],
});

const topicNames = new Map(Object.entries(TAG_QUERY_ALIASES)
  .flatMap(([name, aliases]) => aliases.map(alias => [alias, name])));

export function canonicalTag(value) {
  const parts = fold(value).replace(/^#+/, '').split('/');
  if (parts[0] === 'topic' && topicNames.has(parts[1])) parts[1] = topicNames.get(parts[1]);
  return parts.join('/');
}

export function cleanPrivateTags(tags) {
  if (!Array.isArray(tags)) return [];
  const out = new Set();
  for (const tag of tags) {
    if (typeof tag !== 'string' || tag.length > 64) continue;
    const name = canonicalTag(tag);
    if (/^(?:topic|project)\/[\p{L}\p{N}][\p{L}\p{N}_.-]*(?:\/[\p{L}\p{N}][\p{L}\p{N}_.-]*){0,2}$/u.test(name)
        && !redactSecrets(name).hits.length) out.add('#' + name);
    if (out.size === 6) break;
  }
  return [...out];
}

export function lookupTags(entry) {
  return [...new Set([...(entry.tags || []), ...(entry.privateTags || []), ...(entry.retrieval?.topics || [])]
    .map(canonicalTag).filter(Boolean))];
}

export function matchesTag(tag, required) {
  return required.endsWith('/*') ? tag.startsWith(required.slice(0, -1)) : tag === required;
}

export const genericTerms = new Set([
  '如何', '什么', '怎么', '怎样', '一下', '这个', '那个', '可以', '是否', '需要', '用户', '使用',
  '最近', '今天', '昨天', '上周', '项目', '问题', '帮我', '现在', '目前', '关于', '方法',
  'the', 'and', 'how', 'what', 'with', 'for', 'this', 'can', 'you', 'please', 'does',
  '为什么', '一个', '之前', '以前', '当时', '我们', '上次', '后来', '哪个', '哪些', '东西', '如何做',
  'why', 'was', 'our', 'did', 'that', '记得', '记忆', '请问', '之前的', '相关', '内容',
]);

export function cleanTerm(value) {
  if (typeof value !== 'string' || value.length > 48) return '';
  const term = fold(value);
  if (term.length < 2 || term.length > 32 || genericTerms.has(term)
      || !/^[\p{L}\p{N}][\p{L}\p{N} .+#_-]*$/u.test(term) || redactSecrets(term).hits.length) return '';
  return term;
}

// 保留标识符边界，避免 redis 命中 redis2 或 myredis。
export function containsTerm(text, term) {
  if (!term) return false;
  let at = text.indexOf(term);
  while (at >= 0) {
    const before = at > 0 ? text[at - 1] : '';
    const after = text[at + term.length] || '';
    if (!(/^[a-z0-9_]/.test(term) && /[a-z0-9_]/.test(before))
        && !(/[a-z0-9_]$/.test(term) && /[a-z0-9_]/.test(after))) return true;
    at = text.indexOf(term, at + 1);
  }
  return false;
}

export function cleanTerms(values, limit = 6) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.slice(0, 24).map(cleanTerm).filter(Boolean))].slice(0, limit);
}

export function cleanAliases(input, evidence, maxGroups = 4) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const pairs = [];
  for (const [key, values] of Object.entries(input).slice(0, maxGroups * 3)) {
    const term = cleanTerm(key);
    if (!term || (evidence !== undefined && !containsTerm(evidence, term))) continue;
    const aliases = cleanTerms(values, 3).filter(value => value !== term);
    if (aliases.length) pairs.push([term, aliases]);
    if (pairs.length >= maxGroups) break;
  }
  return Object.fromEntries(pairs);
}

export const HINT_PROMPT = [
  'retrieval 为可选的加密检索信息。keywords 是正文中逐字出现的 1–6 个关键短语。',
  'aliases 是以正文原词为键的对象，值为该词的同义说法数组，最多 4 组、每组 3 个，不添加仅仅相关的词。',
  'topics 是最多 3 个私有分层标签，例如 #topic/embedding/latency、#project/atlas。不要添加凭据。',
  'purpose 选 decision、preference、constraint 或 event。仅原文明确废弃或终止时写 status=superseded 或 ended。仅明确到期时写 ISO validUntil。',
].join('\n');

export function isoInstant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)) return;
  return new Date(timestamp).toISOString();
}

export function stateKey(value) {
  const key = typeof value === 'string' && fold(value);
  if (key && key.length <= 96 && /^[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+){1,3}$/u.test(key) &&
      !redactSecrets(key).hits.length) return key;
}

export function normalizeHints(input, text) {
  if (!input || typeof input !== 'object') return undefined;
  const evidence = fold(text);
  const keywords = cleanTerms(input.keywords).filter(term => containsTerm(evidence, term));
  const aliases = cleanAliases(input.aliases, evidence);
  const topics = cleanPrivateTags(input.topics).slice(0, 3);
  const hints = {};
  if (keywords.length) hints.keywords = keywords;
  if (Object.keys(aliases).length) hints.aliases = aliases;
  if (topics.length) hints.topics = topics;
  if (['decision', 'preference', 'constraint', 'event'].includes(input.purpose)) hints.purpose = input.purpose;
  if (['superseded', 'ended'].includes(input.status)) hints.status = input.status;
  const slot = stateKey(input.stateKey), from = isoInstant(input.validFrom);
  if (slot) hints.stateKey = slot;
  if (from) hints.validFrom = from;
  if (typeof input.validUntil === 'string' && /^\d{4}-\d\d-\d\dT/.test(input.validUntil)
      && Number.isFinite(Date.parse(input.validUntil))) hints.validUntil = new Date(input.validUntil).toISOString();
  return Object.keys(hints).length ? hints : undefined;
}

export function isInactive(entry, now = Date.now()) {
  const hints = entry.retrieval;
  return hints?.status === 'superseded' || hints?.status === 'ended'
    || Date.parse(hints?.validFrom) > now || Date.parse(hints?.validUntil) <= now;
}
