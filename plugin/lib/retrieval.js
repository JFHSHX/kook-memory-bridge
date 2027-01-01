import { canonicalTag, containsTerm, fold, lookupTags, matchesTag, TAG_QUERY_ALIASES } from './retrieval-hints.js';
import { lexicalSignals } from './lexical.js';
export { TAG_QUERY_ALIASES };

// 各臂独立排序，RRF 融合。
const idOf = e => String(e?.id || e?.msgId || '');
const timeOf = (e, field = 'occurred') => {
  if (field === 'mentioned') return Date.parse(e.mentionedAt);
  if (field === 'created') return Number(e.ts ?? NaN);
  if (field === 'edited') return new Date(e.metadata?.editedAt || e.updatedAt || '').getTime();
  const parsed = Date.parse(e?.occurredStart || e?.occurredEnd || e?.mentionedAt || '');
  return Number.isFinite(parsed) ? parsed : Number(e?.ts || 0);
};
const clamp = (x, min = 0, max = 1) => Math.min(max, Math.max(min, x));
const ranked = items => items.map((item, i) => ({ ...item, rank: i + 1 }));

export function tokenize(input) {
  const text = String(input || '').toLocaleLowerCase();
  const out = [];
  for (const match of text.matchAll(/[a-z0-9_][a-z0-9_.+-]*|[\u3400-\u9fff]+/g)) {
    const part = match[0];
    if (/^[\u3400-\u9fff]+$/.test(part)) {
      if (part.length === 1) out.push(part);
      else {
        if (part.length <= 6) out.push(part);
        for (let i = 0; i + 2 <= part.length; i++) out.push(part.slice(i, i + 2));
      }
    } else out.push(part);
  }
  return out;
}

export function bm25Rank(entries, query, { k1 = 1.5, b = 0.75, limit = 60, injection = false, signals } = {}) {
  let queryTerms = [...new Set(tokenize(query))];
  if (!queryTerms.length) return [];
  // 明文标签已有单独的召回臂，自动注入不能把同一个标签再当成正文证据。
  const docs = entries.map(entry => ({
    entry, tokens: tokenize(injection ? entry.text : `${entry.text || ''} ${(entry.tags || []).join(' ')}`),
  }));
  const df = new Map();
  for (const doc of docs) for (const token of new Set(doc.tokens)) df.set(token, (df.get(token) || 0) + 1);
  if (injection && queryTerms.length > 32) {
    queryTerms = queryTerms.filter(term => df.has(term)).sort((a, b) => df.get(a) - df.get(b)).slice(0, 32);
  }
  const avg = docs.reduce((sum, doc) => sum + doc.tokens.length, 0) / Math.max(1, docs.length);
  const idfOf = term => {
    const n = df.get(term) || 0;
    return Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
  };
  const totalWeight = queryTerms.filter(term => injection || df.has(term)).reduce((sum, term) => sum + idfOf(term), 0);
  const scored = [];
  for (const doc of docs) {
    const tf = new Map();
    for (const token of doc.tokens) tf.set(token, (tf.get(token) || 0) + 1);
    let score = 0;
    let matchedWeight = 0;
    let matchedTerms = 0;
    for (const term of queryTerms) {
      const f = tf.get(term) || 0;
      if (!f) continue;
      const idf = idfOf(term);
      matchedTerms++;
      matchedWeight += idf;
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * doc.tokens.length / Math.max(1, avg)));
    }
    const lexical = signals?.get(doc.entry);
    if (lexical) score = (score + lexical.bonus) * (lexical.conflict ? 0.1 : 1);
    if (score > 0) scored.push({
      id: idOf(doc.entry), entry: doc.entry, score, matchedTerms,
      ...(lexical ? { lexical } : {}),
      coverage: totalWeight ? matchedWeight / totalWeight : 0,
    });
  }
  return ranked(scored.sort((a, b) => b.score - a.score)).slice(0, limit);
}

const tagPattern = /(?<![a-zA-Z0-9_])(-?)#([\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)*(?:\/\*)?)/gu;
const excludedTerm = /(?:^|\s)-([\p{L}\p{N}_][\p{L}\p{N}_.+-]*)|(?:排除|不含|不要包含)\s*[“"「]([^“”"「」]{1,48})[”"」]/gu;
function queryTags(query, sign) {
  return [...new Set([...fold(query).matchAll(tagPattern)].filter(m => m[1] === sign).map(m => canonicalTag(m[2])))];
}
export function explicitTags(query) {
  return queryTags(query, '');
}

export function withoutTags(query) {
  return String(query || '').normalize('NFKC').replace(tagPattern, ' ').replace(excludedTerm, ' ').trim();
}

// “昨天提到的”等时间限定单独处理，保留可能属于原文的“上周深圳”等短语。
export function subjectQuery(query) {
  return withoutTags(query)
    .replace(/^(?:为什么|为何|请问|why\b)\s*/iu, '')
    .replace(/(?:\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?(?:\s*(?:至|到|~|\.\.)\s*\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?)?|最近\s*\d+\s*(?:天|日|周|星期|个月|月|年)|最近|近期|前天|昨天|今天|今日|上周|上个星期|本周|这周|本星期|上个月|上月|本月|这个月|去年|今年)(?:我们|我)?(?:发生|说过|提到|提过|聊过|保存|编辑|修改|写入|举行)(?:的|了)?/gu, ' ')
    .trim();
}

export function timeAxis(query, { timeField, plan } = {}) {
  if (timeField) {
    if (!['occurred', 'mentioned', 'created', 'edited'].includes(timeField)) throw new Error('不支持的 timeField');
    return timeField;
  }
  if (/提到|提过|说过|告诉|聊过|谈到/.test(query)) return 'mentioned';
  if (/修改|编辑/.test(query)) return 'edited';
  if (/写入|保存|创建记录/.test(query)) return 'created';
  if (/发生|举行/.test(query)) return 'occurred';
  return plan?.timeField || 'occurred';
}

export function filterCandidates(entries, query, {
  bank = 'default', factTypes, kinds = ['memory', 'observation'], tags, scope, window, timeField, injection, now,
} = {}) {
  const kindSet = new Set(kinds);
  const typeSet = factTypes ? new Set(Array.isArray(factTypes) ? factTypes : [factTypes]) : null;
  const supplied = Array.isArray(tags) ? tags : tags ? [tags] : [];
  const requiredTags = [...new Set([...explicitTags(query), ...supplied.map(canonicalTag)])];
  const excludedTags = queryTags(query, '-');
  const exclude = [...fold(query).matchAll(excludedTerm)].map(m => m[1] || m[2]);
  const text = withoutTags(query);
  const axis = timeAxis(text, { timeField });
  const needsEvent = axis === 'occurred' && (timeField === 'occurred' || /发生|举行/.test(text));
  const temporal = injection && !window && parseTemporalQuery(text, { now });
  const inferred = temporal && temporal.source !== 'recent-default' && normalizeWindow(temporal);
  const range = normalizeWindow(window);
  if (window && !range) throw new Error('window 需要有效的 start 和 end 时间');
  const filtered = entries.filter(e => {
    if ((e.bank || 'default') !== bank || !kindSet.has(e.kind || 'memory')) return false;
    if (typeSet && !typeSet.has(e.factType)) return false;
    if (scope?.length && !scope.some(tag => e.tags?.includes(tag))) return false;
    if (exclude.length && exclude.some(term => containsTerm(fold(e.text), term))) return false;
    if ((range || inferred) && needsEvent && !e.occurredStart && !e.occurredEnd) return false;
    if (range || (inferred && (axis !== 'occurred' || e.occurredStart || e.occurredEnd))) {
      const start = timeOf(e, axis);
      const end = axis === 'occurred' && e.occurredEnd ? Date.parse(e.occurredEnd) : start;
      if (!Number.isFinite(end) || end < (range || inferred).start || (range ? start > range.end : start >= inferred.end)) return false;
    }
    if (!requiredTags.length && !excludedTags.length) return true;
    const ownTags = lookupTags(e);
    if (excludedTags.some(t => ownTags.some(tag => matchesTag(tag, t)))) return false;
    return requiredTags.every(required => ownTags.some(tag => matchesTag(tag, required)));
  });
  return { filtered, requiredTags };
}

/** 标签是辅助检索臂；只有显式 #tag 才在外层硬过滤。 */
export function tagRank(entries, query, { limit = 60, aliases = TAG_QUERY_ALIASES, topics = [] } = {}) {
  const explicit = explicitTags(query);
  const suggested = topics.map(canonicalTag);
  const text = fold(withoutTags(query));
  const systemTags = new Set(['fact', 'exp', 'observation', 'opinion', 'digest', 'auto-capture']);
  const scored = [];
  for (const entry of entries) {
    let score = 0;
    const matchedTags = [];
    const manual = new Set([...(entry.tags || []), ...(entry.privateTags || [])].map(canonicalTag));
    for (const tag of lookupTags(entry)) {
      const leaf = tag.split('/').pop() || tag;
      if (explicit.some(required => matchesTag(tag, required))) {
        score = Math.max(score, 1);
        matchedTags.push(tag);
        continue;
      }
      if (explicit.length || systemTags.has(tag)) continue;
      // 推断标签只参与排序，不能当作用户指定的过滤条件或独立证据。
      if (suggested.some(name => tag === name || tag.startsWith(name + '/'))) {
        score = Math.max(score, 0.55);
        matchedTags.push(tag);
      }
      const full = tag.replaceAll('/', ' ');
      const candidates = [
        [tag, 0.9], [full, 0.85], [leaf, 0.7], ...tag.split('/').slice(1, -1).map(term => [term, 0.65]),
        ...tag.split('/').slice(1).flatMap(name => Object.hasOwn(aliases, name)
          ? aliases[name].map(alias => [alias, 0.7]) : []),
      ];
      for (const [candidate, value] of candidates) {
        const minimum = /^[a-z0-9_.-]+$/.test(candidate) ? 3 : 2;
        if (candidate.length >= minimum && containsTerm(text, candidate)) {
          score = Math.max(score, manual.has(tag) ? value : 0.5);
          matchedTags.push(tag);
          break;
        }
      }
    }
    if (score > 0) scored.push({ id: idOf(entry), entry, score, matchedTags: [...new Set(matchedTags)] });
  }
  const frequency = new Map();
  for (const { matchedTags } of scored) {
    for (const tag of matchedTags) frequency.set(tag, (frequency.get(tag) || 0) + 1);
  }
  const rarity = item => Math.min(...item.matchedTags.map(t => frequency.get(t)));
  return ranked(scored.sort((a, b) => b.score - a.score || rarity(a) - rarity(b) || timeOf(b.entry) - timeOf(a.entry))).slice(0, limit);
}

export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 0;
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; aa += a[i] ** 2; bb += b[i] ** 2; }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}

export function semanticRank(entries, queryEmbedding, { getEmbedding = e => e.embedding, threshold = 0.3, limit = 60 } = {}) {
  if (!Array.isArray(queryEmbedding)) return [];
  const scored = [];
  for (const entry of entries) {
    const vector = getEmbedding(entry);
    const score = cosineSimilarity(queryEmbedding, vector);
    if (score >= threshold) scored.push({ id: idOf(entry), entry, score });
  }
  return ranked(scored.sort((a, b) => b.score - a.score)).slice(0, limit);
}

const day = ts => { const d = new Date(ts); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
const iso = ts => new Date(ts).toISOString();

/** 明确支持的轻量子集，不冒充上游 dateparser/T5。 */
export function parseTemporalQuery(query, { now = Date.now() } = {}) {
  const text = String(query || '');
  const today = day(now);
  const range = text.match(/(\d{4}[-/]\d{1,2}[-/]\d{1,2})\s*(?:到|至|~|\.\.)\s*(\d{4}[-/]\d{1,2}[-/]\d{1,2})/);
  if (range) {
    const start = day(Date.parse(range[1].replaceAll('/', '-')));
    const end = day(Date.parse(range[2].replaceAll('/', '-'))) + 86400000;
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    return { start: iso(Math.min(start, end - 86400000)), end: iso(Math.max(start, end - 86400000) + 86400000), source: 'explicit-range' };
  }
  const single = text.match(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?/);
  if (single) {
    const start = Date.UTC(Number(single[1]), Number(single[2]) - 1, Number(single[3]));
    if (new Date(start).getUTCMonth() + 1 !== Number(single[2]) || new Date(start).getUTCDate() !== Number(single[3])) return null;
    if (/之后|以后|以来|起/.test(text)) return { start: iso(start), end: iso(today + 86400000), source: 'since' };
    if (/之前|以前/.test(text)) return { start: iso(0), end: iso(start + 86400000), source: 'before' };
    return { start: iso(start), end: iso(start + 86400000), source: 'date' };
  }
  const recent = text.match(/最近\s*(\d+)\s*(天|日|周|星期|个月|月|年)/);
  if (recent) {
    if (Number(recent[1]) < 1 || Number(recent[1]) > 10000) return null;
    const unit = { 天: 1, 日: 1, 周: 7, 星期: 7, 个月: 30, 月: 30, 年: 365 }[recent[2]];
    return { start: iso(today - (Number(recent[1]) * unit - 1) * 86400000), end: iso(today + 86400000), source: 'recent' };
  }
  if (/最近|近期/.test(text)) return { start: iso(today - 6 * 86400000), end: iso(today + 86400000), source: 'recent-default' };
  if (/前天/.test(text)) return { start: iso(today - 2 * 86400000), end: iso(today - 86400000), source: 'relative-day' };
  if (/昨天/.test(text)) return { start: iso(today - 86400000), end: iso(today), source: 'relative-day' };
  if (/今天|今日/.test(text)) return { start: iso(today), end: iso(today + 86400000), source: 'relative-day' };
  const date = new Date(now);
  const weekday = (date.getUTCDay() + 6) % 7;
  if (/上周|上个星期/.test(text)) {
    const end = today - weekday * 86400000;
    return { start: iso(end - 7 * 86400000), end: iso(end), source: 'last-week' };
  }
  if (/本周|这周|本星期/.test(text)) {
    const start = today - weekday * 86400000;
    return { start: iso(start), end: iso(start + 7 * 86400000), source: 'this-week' };
  }
  if (/上月|上个月/.test(text)) {
    const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1);
    const end = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
    return { start: iso(start), end: iso(end), source: 'last-month' };
  }
  if (/本月|这个月/.test(text)) {
    const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
    const end = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
    return { start: iso(start), end: iso(end), source: 'this-month' };
  }
  if (/去年/.test(text)) {
    const start = Date.UTC(date.getUTCFullYear() - 1, 0, 1);
    return { start: iso(start), end: iso(Date.UTC(date.getUTCFullYear(), 0, 1)), source: 'last-year' };
  }
  if (/今年/.test(text)) {
    const start = Date.UTC(date.getUTCFullYear(), 0, 1);
    return { start: iso(start), end: iso(Date.UTC(date.getUTCFullYear() + 1, 0, 1)), source: 'this-year' };
  }
  return null;
}

function normalizeWindow(window) {
  if (!window) return null;
  const stamp = x => typeof x === 'number' ? x : Date.parse(x);
  const start = stamp(window.start ?? window[0]);
  const end = stamp(window.end ?? window[1]);
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? { start, end } : null;
}

function diversifyTemporal(items, window, { buckets = 8, limit = 60, timeField } = {}) {
  const groups = Array.from({ length: buckets }, () => []);
  const span = Math.max(1, window.end - window.start);
  for (const item of items) {
    const index = Math.min(buckets - 1, Math.max(0, Math.floor((timeOf(item.entry, timeField) - window.start) / span * buckets)));
    groups[index].push(item);
  }
  const out = [];
  while (out.length < Math.min(limit, items.length)) {
    let added = false;
    for (const group of groups) if (group.length && out.length < limit) { out.push(group.shift()); added = true; }
    if (!added) break;
  }
  return out;
}

export function propagateTemporal(entries, seeds, { decay = 0.7, iterations = 5 } = {}) {
  const byId = new Map(entries.map(e => [idOf(e), e]));
  const scores = new Map(seeds.map(s => [s.id, s.score]));
  let frontier = new Set(scores.keys());
  const boosts = { causes: 2, caused_by: 2, enables: 1.5, prevents: 1.5 };
  for (let round = 0; round < iterations; round++) {
    const next = new Set();
    for (const id of frontier) {
      const entry = byId.get(id);
      const parent = scores.get(id) || 0;
      const links = (entry?.links || []).filter(link => ['temporal', 'causes', 'caused_by', 'enables', 'prevents'].includes(link.type));
      for (const link of links) {
        const target = String(link.target);
        if (!byId.has(target)) continue;
        const score = parent * (link.weight ?? 1) * (boosts[link.type] || 1) * decay;
        if (score > (scores.get(target) || 0)) { scores.set(target, score); next.add(target); }
      }
    }
    if (!next.size) break;
    frontier = next;
  }
  return scores;
}

export function temporalRank(entries, inputWindow, { timeField = 'occurred', limit = 60, buckets = 8 } = {}) {
  const window = normalizeWindow(inputWindow);
  if (!window) return [];
  const direct = [];
  for (const entry of entries) {
    const effective = timeOf(entry, timeField);
    const start = effective;
    const end = timeField === 'occurred' && entry.occurredEnd ? Date.parse(entry.occurredEnd) : start;
    if (!Number.isFinite(start) || start > window.end || end < window.start) continue;
    const center = (window.start + window.end) / 2;
    const half = Math.max(1, (window.end - window.start) / 2);
    const proximity = window.end === window.start ? 1 : clamp(1 - Math.abs(effective - center) / half);
    direct.push({ id: idOf(entry), entry, score: proximity });
  }
  direct.sort((a, b) => b.score - a.score);
  const diversified = diversifyTemporal(direct, window, { buckets, limit, timeField });
  const propagated = propagateTemporal(entries, diversified, { iterations: 5 });
  const merged = entries.map(entry => {
    const id = idOf(entry);
    return propagated.has(id) ? { id, entry, score: propagated.get(id) } : null;
  }).filter(Boolean).sort((a, b) => b.score - a.score);
  return ranked(merged).slice(0, limit);
}

function entitySet(entry, byId) {
  const out = new Set((entry.entities || []).map(e => `${e.type || 'OTHER'}:${e.canonical || String(e.name || e).toLocaleLowerCase()}`));
  for (const sourceId of entry.sourceMemoryIds || []) {
    for (const entity of byId.get(String(sourceId))?.entities || []) out.add(`${entity.type || 'OTHER'}:${entity.canonical || String(entity.name || entity).toLocaleLowerCase()}`);
  }
  return out;
}

/** 当前上游图臂：semantic seeds 的共享实体 + semantic/causal 链接扩展，分数 0..3。 */
export function linkExpansionRank(entries, seeds, { limit = 60 } = {}) {
  const byId = new Map(entries.map(e => [idOf(e), e]));
  const seedIds = new Set(seeds.map(s => s.id));
  const seedEntities = new Set();
  for (const seed of seeds) for (const entity of entitySet(seed.entry || byId.get(seed.id) || {}, byId)) seedEntities.add(entity);
  const results = [];
  for (const candidate of entries) {
    const id = idOf(candidate);
    if (seedIds.has(id)) continue;
    const shared = [...entitySet(candidate, byId)].filter(e => seedEntities.has(e)).length;
    let semantic = 0;
    let causal = 0;
    const links = (candidate.links || []).filter(link => seedIds.has(String(link.target)));
    for (const seed of seeds) {
      const seedEntry = seed.entry || byId.get(seed.id);
      for (const link of seedEntry?.links || []) if (String(link.target) === id) links.push(link);
    }
    for (const link of links) {
      if (link.type === 'semantic') semantic = Math.max(semantic, Number(link.weight ?? 1));
      if (['causes', 'caused_by', 'enables', 'prevents'].includes(link.type)) causal = Math.max(causal, Number(link.weight ?? 1));
    }
    const entityScore = Math.tanh(0.5 * shared);
    const score = entityScore + semantic + causal;
    if (score > 0) results.push({ id, entry: candidate, score, sharedEntities: shared });
  }
  return ranked(results.sort((a, b) => b.score - a.score)).slice(0, limit);
}

export function spreadActivation(entries, seeds, { decay = 0.7, iterations = 5, multipliers = {} } = {}) {
  const scores = new Map(seeds.map(s => [s.id, s.score]));
  const byId = new Map(entries.map(e => [idOf(e), e]));
  let frontier = new Set(scores.keys());
  for (let round = 0; round < iterations; round++) {
    const next = new Set();
    for (const id of frontier) for (const link of byId.get(id)?.links || []) {
      const score = (scores.get(id) || 0) * (link.weight ?? 1) * decay * (multipliers[link.type] || 1);
      if (score > (scores.get(String(link.target)) || 0)) { scores.set(String(link.target), score); next.add(String(link.target)); }
    }
    if (!next.size) break;
    frontier = next;
  }
  return scores;
}

export function rrfFusion(arms, { k = 60, limit = 300 } = {}) {
  const merged = new Map();
  for (const [arm, list] of Object.entries(arms || {})) {
    for (const [index, item] of (list || []).entries()) {
      const id = String(item.id);
      const rank = item.rank || index + 1;
      if (!merged.has(id)) merged.set(id, { id, entry: item.entry, rrf: 0, sources: {} });
      const target = merged.get(id);
      const weight = arm === 'tag' ? clamp(item.score ?? 1) : 1;
      target.rrf += weight / (k + rank);
      target.sources[arm] = {
        rank, score: item.score,
        ...(item.coverage !== undefined ? { coverage: item.coverage } : {}),
        ...(item.matchedTerms !== undefined ? { matchedTerms: item.matchedTerms } : {}),
        ...(item.lexical ? { lexical: item.lexical } : {}),
        ...(item.matchedTags ? { matchedTags: item.matchedTags } : {}),
      };
    }
  }
  const out = [...merged.values()].sort((a, b) => b.rrf - a.rrf).slice(0, limit);
  return out.map((item, i) => ({ ...item, rrfRank: i + 1 }));
}

export const rrfFallbackScore = (index, count) => 1 - 0.9 * index / Math.max(1, count - 1);
const sigmoid = x => 1 / (1 + Math.exp(-x));

export function applyBoosts(results, { rerankScores, now = Date.now() } = {}) {
  const external = Array.isArray(rerankScores) ? rerankScores : null;
  const rawAllUnit = external?.length && external.every(x => x >= 0 && x <= 1);
  return results.map((item, index) => {
    let base;
    if (external && index < external.length) base = rawAllUnit ? external[index] : sigmoid(external[index]);
    else if (rerankScores && !Array.isArray(rerankScores) && rerankScores[item.id] !== undefined) base = rerankScores[item.id];
    else base = rrfFallbackScore(index, results.length);
    const timestamp = timeOf(item.entry);
    const recency = timestamp ? clamp(1 - Math.max(0, now - timestamp) / 86400000 / 365, 0.1, 1) : 0.5;
    const temporal = item.sources.temporal?.score ?? 0.5;
    const proofCount = Math.max(1, Number(item.entry.proofCount || item.entry.proof_count || 1));
    const proof = clamp(0.5 + Math.log(proofCount) / 10);
    const recencyBoost = 1 + 0.2 * (recency - 0.5);
    const temporalBoost = 1 + 0.2 * (temporal - 0.5);
    const proofBoost = 1 + 0.1 * (proof - 0.5);
    return { ...item, base, recency, temporal, proof, finalScore: base * recencyBoost * temporalBoost * proofBoost };
  }).sort((a, b) => b.finalScore - a.finalScore);
}

/** 在已通过相关性门槛的候选里，优先保留有机会展示的观察。 */
export function preferObservations(results, limit) {
  const covered = new Set();
  for (const item of results.slice(0, limit * 2)) {
    if (item.entry.kind !== 'observation') continue;
    for (const id of item.entry.sourceMemoryIds || []) covered.add(String(id));
  }
  const shortlist = results.filter(item => !covered.has(idOf(item.entry))).slice(0, limit);
  const returned = new Set(shortlist.flatMap(item => item.entry.kind === 'observation' ? item.entry.sourceMemoryIds || [] : []));
  return results.filter(item => !returned.has(idOf(item.entry)));
}

export function estimateTokens(value) {
  let units = 0;
  for (const char of String(value || '')) units += char.codePointAt(0) < 128 ? 0.25 : 0.75;
  return Math.max(1, Math.ceil(units));
}

export function packBudget(results, { maxTokens = 4096, getText = item => item.entry.text } = {}) {
  const out = [];
  let used = 0;
  for (const item of results) {
    const tokens = estimateTokens(getText(item));
    if (!out.length) { out.push({ ...item, tokens }); used += tokens; continue; }
    if (used + tokens > maxTokens) continue;
    out.push({ ...item, tokens });
    used += tokens;
  }
  return out;
}

// 只沿有方向的因果边找原因。构图时已限制 bank、标签、类型与时间，最终以通过门槛的结果为起点。
function causeIndex(entries) {
  const byId = new Map(entries.map(row => [idOf(row), row]));
  // 下标只在本次文档、分块和抽取批次内有效。重放或重复下标时放弃解析。
  const slots = new Map();
  const slot = (row, index) => JSON.stringify([row.bank, row.documentId, row.contentHash, row.chunkId, row.mentionedAt, index]);
  for (const row of entries) {
    if (!row.documentId || !Number.isInteger(row.metadata?.extractionIndex)) continue;
    const key = slot(row, row.metadata.extractionIndex);
    slots.set(key, slots.has(key) ? null : row);
  }
  const best = new Map();
  for (const row of entries) {
    for (const link of row.links || []) {
      if (!['caused_by', 'causes'].includes(link.type)) continue;
      const ref = String(link.target);
      const index = ref.slice(ref.lastIndexOf(':') + 1);
      const relative = row.documentId && /^\d+$/.test(index)
        && (ref === 'documentId:' + index || ref === row.documentId + ':' + index);
      const target = relative ? slots.get(slot(row, Number(index))) : byId.get(ref);
      if (!target || row === target) continue;
      const [effect, cause] = link.type === 'caused_by' ? [row, target] : [target, row];
      const id = idOf(effect), weight = Number(link.weight ?? 1);
      if (weight >= 0.7 && weight > (best.get(id)?.weight || 0)) best.set(id, { entry: cause, weight });
    }
  }
  return best;
}

export function searchMemories(entries, query, options = {}) {
  const {
    now = Date.now(), candidateLimit = 300, injection = false,
    limit = 10, maxTokens = 4096, queryEmbedding, getEmbedding = e => e.embedding,
    rerankScores, window, semanticThreshold = 0.3,
  } = options;
  const { filtered, requiredTags } = filterCandidates(entries, query, options);
  const contentQuery = subjectQuery(query);
  const signals = lexicalSignals(filtered, contentQuery, options);
  const keyword = tokenize(contentQuery).length ? bm25Rank(filtered, contentQuery, { limit: candidateLimit, injection, signals })
    : ranked(filtered.map(entry => ({ id: idOf(entry), entry, score: 1 })).sort((a, b) => timeOf(b.entry) - timeOf(a.entry))).slice(0, candidateLimit);
  const semantic = Array.isArray(queryEmbedding) ? semanticRank(filtered, queryEmbedding, { getEmbedding, threshold: semanticThreshold, limit: candidateLimit }) : [];
  const tag = tokenize(query).length ? tagRank(filtered, query, { limit: candidateLimit, topics: options.plan?.topics }) : [];
  const queryWindow = normalizeWindow(window) || parseTemporalQuery(withoutTags(query), { now }) || options.plan?.window;
  const temporal = queryWindow ? temporalRank(filtered, queryWindow, {
    timeField: timeAxis(withoutTags(query), window ? { timeField: options.timeField } : options), limit: candidateLimit,
  }) : [];
  const graph = semantic.length ? linkExpansionRank(filtered, semantic.slice(0, 10), { limit: candidateLimit }) : [];
  const fused = rrfFusion({ semantic, keyword, tag, graph, temporal }, { limit: candidateLimit });
  const boosted = applyBoosts(fused, { rerankScores, now });
  const results = packBudget(boosted, { maxTokens }).slice(0, Math.max(limit, 1));
  return {
    results, candidates: fused.length, corpusSize: filtered.length, candidateResults: fused, queryWindow, requiredTags,
    causes: injection && options.plan?.intent === 'reason' ? causeIndex(filtered) : undefined,
    armStats: { semantic: semantic.length, keyword: keyword.length, tag: tag.length, graph: graph.length, temporal: temporal.length },
    disabledArms: [Array.isArray(queryEmbedding) ? null : 'semantic', semantic.length ? null : 'graph', queryWindow ? null : 'temporal'].filter(Boolean),
  };
}
