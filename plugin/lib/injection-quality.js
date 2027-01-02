import { explicitTags, estimateTokens, TAG_QUERY_ALIASES, tokenize, withoutTags, subjectQuery, preferObservations } from './retrieval.js';
import { normalizeFactText } from './capture-quality.js';
import { containsTerm, genericTerms, versionTokens } from './retrieval-hints.js';
import { asksReleaseContents, onlyUnpublished, requestedField } from './question-cues.js';

export const DEFAULT_INJECTION_QUALITY = Object.freeze({
  limit: 3,
  maxTokens: 900,
  semanticThreshold: 0.3,
  semanticOnlyThreshold: 0.65,
  semanticMargin: 0.04,
  preferObservations: true,
  rerankerThreshold: 0.35,
  minKeywordScore: 1,
  minKeywordCoverage: 0.12,
  relativeKeywordScore: 0.4,
  minTagScore: 0.65,
  longQueryTerms: 4,
  minLongQueryMatchedTerms: 2,
});

export function injectionOptions(cfg = {}) {
  return {
    limit: Math.max(1, Math.min(10, Number(cfg.injectionLimit) || DEFAULT_INJECTION_QUALITY.limit)),
    maxTokens: Number(cfg.injectionMaxTokens) || DEFAULT_INJECTION_QUALITY.maxTokens,
    semanticThreshold: Number(cfg.injectionSemanticThreshold ?? DEFAULT_INJECTION_QUALITY.semanticThreshold),
    semanticOnlyThreshold: Number(cfg.injectionSemanticOnlyThreshold ?? DEFAULT_INJECTION_QUALITY.semanticOnlyThreshold),
    semanticMargin: Number(cfg.injectionSemanticMargin ?? DEFAULT_INJECTION_QUALITY.semanticMargin),
    preferObservations: cfg.injectionPreferObservations !== false,
    rerankerThreshold: Number(cfg.injectionRerankerThreshold ?? DEFAULT_INJECTION_QUALITY.rerankerThreshold),
    minKeywordScore: Number(cfg.injectionMinKeywordScore ?? DEFAULT_INJECTION_QUALITY.minKeywordScore),
    minKeywordCoverage: Number(cfg.injectionMinKeywordCoverage ?? DEFAULT_INJECTION_QUALITY.minKeywordCoverage),
    relativeKeywordScore: Number(cfg.injectionRelativeKeywordScore ?? DEFAULT_INJECTION_QUALITY.relativeKeywordScore),
    minTagScore: Number(cfg.injectionMinTagScore ?? DEFAULT_INJECTION_QUALITY.minTagScore),
    longQueryTerms: Number(cfg.injectionLongQueryTerms ?? DEFAULT_INJECTION_QUALITY.longQueryTerms),
    minLongQueryMatchedTerms: Number(cfg.injectionMinLongQueryMatchedTerms ?? DEFAULT_INJECTION_QUALITY.minLongQueryMatchedTerms),
  };
}

const idOf = item => String(item?.entry?.id || item?.entry?.msgId || item?.id || '');
const normalizedText = item => normalizeFactText(item.entry?.text || '');

/**
 * 只在自动注入层去重：同一证据链和规范化同文保留一个代表，raw facts 不变。
 * 被跳过的桥接 observation 也会登记全部证据，避免随后再次选中其另一条原始事实。
 */
export function dedupeEvidenceResults(results = []) {
  const ordered = [...results].sort((a, b) => {
    const score = Number(b.finalScore ?? b.rrf ?? 0) - Number(a.finalScore ?? a.rrf ?? 0);
    if (score) return score;
    const aObservation = a.entry?.kind === 'observation' ? 1 : 0;
    const bObservation = b.entry?.kind === 'observation' ? 1 : 0;
    return bObservation - aObservation;
  });
  const seenEvidence = new Set();
  const seenText = new Set();
  const selected = [];
  let duplicates = 0;
  for (const item of ordered) {
    const entry = item.entry || {};
    const evidence = [...new Set([idOf(item), ...(entry.sourceMemoryIds || []).map(String)].filter(Boolean))];
    const text = normalizedText(item);
    const textKey = text && JSON.stringify([text, entry.occurredStart, entry.occurredEnd]);
    const duplicate = evidence.some(id => seenEvidence.has(id)) || (textKey && seenText.has(textKey));
    if (duplicate) duplicates++;
    else {
      selected.push(item);
      if (textKey) seenText.add(textKey);
    }
    for (const id of evidence) seenEvidence.add(id);
  }
  return { results: selected, duplicates };
}

// 查询与许多候选的相似度接近时，单靠相似度排序不能证明相关。
// 用本轮候选的中位数估计背景分，不能把 lexical-hash 当成独立语义证据。
function semanticFloor(results, quality) {
  const scores = results.map(item => item.sources?.semantic?.score).filter(Number.isFinite).sort((a, b) => a - b);
  const background = scores.length >= 3 ? scores[Math.floor(scores.length / 2)] + quality.semanticMargin : 0;
  return Math.max(quality.semanticThreshold, quality.semanticOnlyThreshold, background);
}

/** 取重叠窗口中包含最多不同查询词的片段，给命中句留下前后文。 */
export function evidenceExcerpt(value, query, size = 220) {
  const body = String(value || '').replace(/\s+/g, ' ').replace(/<(\/?kook_memory)>/gi, '＜$1＞');
  const characters = Array.from(body);
  if (characters.length <= size) return body;
  const terms = [...new Set(tokenize(withoutTags(query)))].filter(t => !genericTerms.has(t));
  const step = Math.max(1, Math.floor(size / 2));
  let best = '', score = -1;
  for (let start = 0; start < characters.length; start += step) {
    const end = Math.min(start + size, characters.length);
    const part = characters.slice(start, end).join('');
    const tokens = new Set(tokenize(part));
    const matches = terms.reduce((n, t) => n + Number(tokens.has(t)), 0);
    if (matches > score) {
      score = matches;
      best = (start ? '…' : '') + part + (end < characters.length ? '…' : '');
    }
    if (matches === terms.length || end === characters.length) break;
  }
  return best;
}

/** RRF 只负责排序；注入资格必须来自可解释的相关性证据。 */
export function selectInjectionResults(results = [], options = {}) {
  const quality = { ...DEFAULT_INJECTION_QUALITY, ...options };
  const queryTags = explicitTags(options.query);
  const normalizedQuery = normalizeFactText(subjectQuery(options.query));
  const versions = versionTokens(normalizedQuery);
  const field = requestedField(normalizedQuery);
  const release = versions.size === 1 && asksReleaseContents(normalizedQuery);
  const excluded = options.explain ? new Map() : null;
  function incompatible(entry) {
    if (versions.size && ![...versionTokens(entry?.text)].some(v => versions.has(v))) return 'version';
    if (field && !field.variants.some(term => entry?.text?.includes(term))) return 'attribute';
    if (release && onlyUnpublished(entry?.text, versions)) return 'unreleased';
    return '';
  }
  // An unrelated high score must not raise the threshold for eligible rows.
  const candidates = versions.size || field ? results.filter(item => {
    const reason = incompatible(item.entry);
    if (reason) excluded?.set(idOf(item), reason);
    return !reason;
  }) : results;
  const terms = [...new Set(tokenize(normalizedQuery))];
  const tagOnly = queryTags.length > 0 && terms.length === 0;
  // 中英混合的技术问题中，产品名或代码标识符往往决定主题。
  // 例如询问 MongoDB 缓存过期时间时，不能仅凭后六个字注入 Redis 配置。
  const names = /\p{Script=Han}/u.test(normalizedQuery)
    ? terms.filter(t => /^[a-z][a-z0-9_.+-]{2,}$/.test(t) && !genericTerms.has(t)
      && !(versions.size && (versionTokens(t).size || /^(?:versions?|compare|diff)$/.test(t)))) : [];
  const strongSemantic = semanticFloor(candidates, quality);
  const rerankerActive = Boolean(options.reranker && !['rrf', 'none', 'off'].includes(options.reranker));
  const topKeywordScore = Math.max(0, ...candidates.map(item => Number(item.sources?.keyword?.score || 0)));
  const acceptedBy = { tag: 0, reranker: 0, semantic: 0, keyword: 0, lexical: 0, cause: 0 };
  const accepted = [];
  for (const item of candidates) {
    const sources = item.sources || {};
    const tagScore = Number(sources.tag?.score || 0);
    const explicitTag = tagOnly && tagScore >= 1;
    const semanticScore = Number(sources.semantic?.score || 0);
    const keywordScore = Number(sources.keyword?.score || 0);
    const keywordCoverage = Number(sources.keyword?.coverage || 0);
    const lexical = sources.keyword?.lexical;
    const body = normalizedText(item);
    const tokens = new Set(tokenize(body));
    if (lexical?.conflict && !explicitTag) {
      excluded?.set(idOf(item), 'conflict');
      continue;
    }
    if (names.length && !(lexical?.qualified && lexical.coverage === 1)) {
      const entities = new Set((item.entry.entities || []).flatMap(e => tokenize(e.name || e)));
      if (!names.some(name => tokens.has(name) || entities.has(name) || containsTerm(body, name))) {
        excluded?.set(idOf(item), 'name');
        continue;
      }
    }
    const matched = terms.filter(term => tokens.has(term) && !genericTerms.has(term));
    const exactPhrase = normalizedQuery.length >= 2 && matched.length > 0 && body.includes(normalizedQuery);
    // 标签别名与同一个正文词不构成两份证据，例如「测试」与 #topic/testing。
    const tagSupport = tagScore >= quality.minTagScore && tagScore < 1
      && sources.tag?.matchedTags?.some(tag => {
        const leaf = tag.split('/').pop();
        const aliases = Object.hasOwn(TAG_QUERY_ALIASES, leaf) ? TAG_QUERY_ALIASES[leaf] : [];
        return matched.some(term => term !== leaf && !aliases.includes(term));
      });
    const sufficientTerms = exactPhrase || terms.length < quality.longQueryTerms
      || matched.length >= quality.minLongQueryMatchedTerms || tagSupport;
    // 小库或过滤后的单条候选中，精确命中的 BM25 也可能很低。
    const scoreFloor = (exactPhrase || queryTags.length || lexical?.qualified) && quality.corpusSize <= 2
      ? quality.minKeywordScore * Math.log(1 + (quality.corpusSize - 0.5) / 1.5)
      : quality.minKeywordScore;
    const coverage = keywordCoverage + (tagSupport ? 1 / terms.length : 0);
    const lexicalFloor = lexical?.coverage === 1 && quality.corpusSize <= 5 ? quality.minKeywordScore * 0.5 : scoreFloor;
    const lexicalEvidence = lexical?.qualified && lexical.coverage >= quality.minKeywordCoverage
      && keywordScore >= lexicalFloor && keywordScore >= topKeywordScore * quality.relativeKeywordScore;
    const keywordEvidence = lexicalEvidence || matched.length > 0 && sufficientTerms
      && keywordScore >= scoreFloor
      && keywordScore >= topKeywordScore * quality.relativeKeywordScore
      && coverage >= quality.minKeywordCoverage;
    const semanticEvidence = semanticScore >= quality.semanticThreshold && semanticScore > 0;
    const independentSemantic = semanticEvidence && options.embedding !== 'lexical-hash'
      && semanticScore >= strongSemantic;
    let reason = '';
    if (explicitTag) reason = 'tag';
    else if (rerankerActive) {
      if (Number.isFinite(item.base) && item.base >= quality.rerankerThreshold
          && ((semanticEvidence && options.embedding !== 'lexical-hash') || keywordEvidence)) reason = 'reranker';
    } else if (independentSemantic || (semanticEvidence && keywordEvidence)) reason = 'semantic';
    else if (keywordEvidence) reason = lexicalEvidence ? 'lexical' : tagSupport ? 'tag' : 'keyword';
    // 非显式标签只加权，不允许“测试/部署”等常见别名单独触发注入。
    if (!reason) {
      if (excluded) {
        let rejection = 'weak';
        if (rerankerActive) rejection = 'reranker';
        else if (!sufficientTerms) rejection = 'terms';
        else if (keywordScore > 0 && keywordScore < lexicalFloor) rejection = 'keyword';
        else if (keywordScore > 0 && keywordScore < topKeywordScore * quality.relativeKeywordScore) rejection = 'relative';
        else if (keywordScore > 0 && coverage < quality.minKeywordCoverage) rejection = 'coverage';
        excluded.set(idOf(item), rejection);
      }
      continue;
    }
    acceptedBy[reason]++;
    const excerpt = evidenceExcerpt(item.entry.text, [options.query, ...(lexical?.terms || [])].join(' '));
    accepted.push({ ...item, excerpt, injectionReason: reason });
  }
  const inBudget = accepted.filter(item => estimateTokens(item.excerpt) <= quality.maxTokens);
  // A long, verbatim lookup has stronger evidence than an overlapping keyword.
  // Preserve other independently supported answers and the direct-cause path below.
  const phrase = normalizeFactText(withoutTags(options.query));
  const verbatim = phrase.length >= 16 || (phrase.length >= 10 && terms.filter(t => !genericTerms.has(t)).length >= 4);
  const exact = verbatim && !rerankerActive && inBudget.some(item => normalizedText(item).includes(phrase));
  const phrases = exact ? inBudget.filter(item => item.injectionReason === 'semantic'
    || normalizedText(item).includes(phrase)) : inBudget;
  // If two keyword hits cover the same subject and only one also covers
  // the requested detail, keep the more specific evidence. Incomparable
  // matches and independent semantic evidence remain eligible.
  const mask = item => item.sources?.keyword?.lexical?.conceptMask || 0;
  const fitting = rerankerActive || tagOnly || versions.size > 1 ? phrases : phrases.filter(item => {
    const bits = mask(item);
    if (!bits || item.injectionReason === 'semantic') return true;
    return !phrases.some(other => mask(other) !== bits && (mask(other) & bits) === bits &&
      !(quality.preferObservations && item.entry.kind === 'observation' && item.entry.sourceMemoryIds?.includes(idOf(other))));
  });
  const preferred = quality.preferObservations ? preferObservations(fitting, quality.limit) : fitting;
  const deduped = dedupeEvidenceResults(preferred);
  const packed = [];
  if (excluded) {
    for (const item of accepted) {
      if (!inBudget.includes(item)) excluded.set(idOf(item), 'budget');
      else if (!phrases.includes(item)) excluded.set(idOf(item), 'partial');
      else if (!fitting.includes(item)) excluded.set(idOf(item), 'less-specific');
      else if (!deduped.results.includes(item)) excluded.set(idOf(item), 'duplicate');
      else excluded.set(idOf(item), 'limit');
    }
  }
  let remaining = quality.maxTokens;
  let overBudget = accepted.length - inBudget.length;
  for (const item of deduped.results) {
    const tokens = estimateTokens(item.excerpt);
    if (tokens > remaining) {
      overBudget++;
      excluded?.set(idOf(item), 'budget');
      continue;
    }
    packed.push({ ...item, tokens });
    remaining -= tokens;
    if (packed.length >= quality.limit) break;
  }
  // 最多追加一条直接原因。不越过外部重排的拒识，也不挤掉正文直接命中。
  if (!rerankerActive && options.causes?.size && packed.length < quality.limit) {
    for (const seed of packed) {
      const cause = options.causes.get(idOf(seed));
      if (!cause || !seed.sources?.keyword || incompatible(cause.entry)) continue;
      const excerpt = evidenceExcerpt(cause.entry.text, options.query);
      const tokens = estimateTokens(excerpt);
      if (tokens > remaining || dedupeEvidenceResults([...packed, cause]).duplicates) continue;
      packed.push({ id: idOf(cause), entry: cause.entry, excerpt, tokens, causeOf: idOf(seed), injectionReason: 'cause' });
      acceptedBy.cause++;
      break;
    }
  }
  if (excluded) for (const item of packed) excluded.delete(idOf(item));
  return {
    results: packed,
    stats: {
      ...(excluded && { excluded: Array.from(excluded, ([id, reason]) => ({ id, reason })) }),
      candidates: results.length,
      relevant: accepted.length,
      rejected: results.length - accepted.length,
      duplicates: fitting.length - deduped.results.length,
      partial: inBudget.length - phrases.length,
      lessSpecific: phrases.length - fitting.length,
      overBudget,
      semanticFloor: strongSemantic,
      returned: packed.length,
      acceptedBy,
    },
  };
}

/** 评估宏平均 Turn Hit@K、微平均 Precision@K、无答案拒识和重复率。 */
export function evaluateInjectionRows(rows = []) {
  const answerable = rows.filter(row => row.relevantIds?.length);
  const noAnswer = rows.filter(row => !row.relevantIds?.length);
  const returned = rows.reduce((sum, row) => sum + row.results.length, 0);
  const relevant = rows.reduce((sum, row) => sum + row.results.filter(item => row.relevantIds.includes(idOf(item))).length, 0);
  const duplicateTurns = rows.filter(row => {
    const seen = new Set();
    for (const item of row.results) {
      const entry = item.entry || {};
      const evidence = entry.sourceMemoryIds?.length ? entry.sourceMemoryIds : [idOf(item)];
      if (evidence.some(id => seen.has(id))) return true;
      for (const id of evidence) seen.add(id);
    }
    return false;
  }).length;
  return {
    queries: rows.length,
    turnHitAt3: answerable.length ? answerable.filter(row => row.results.some(item => row.relevantIds.includes(idOf(item)))).length / answerable.length : 0,
    precisionAt3: returned ? relevant / returned : 0,
    noAnswerFalseAccept: noAnswer.length ? noAnswer.filter(row => row.results.length > 0).length / noAnswer.length : 0,
    noAnswerRejection: noAnswer.length ? noAnswer.filter(row => row.results.length === 0).length / noAnswer.length : 0,
    duplicateTurns,
    returned,
    relevant,
  };
}
