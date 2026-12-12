import { explicitTags, packBudget, tokenize } from './retrieval.js';

export const DEFAULT_INJECTION_QUALITY = Object.freeze({
  limit: 3,
  maxTokens: 900,
  semanticThreshold: 0.3,
  rerankerThreshold: 0.35,
  minKeywordScore: 1,
  minKeywordCoverage: 0.12,
  relativeKeywordScore: 0.4,
  minTagScore: 0.65,
  longQueryTerms: 4,
  minLongQueryMatchedTerms: 2,
});

const idOf = item => String(item?.entry?.id || item?.entry?.msgId || item?.id || '');
const normalizeText = value => String(value || '').normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const normalizedText = item => normalizeText(item?.entry?.text);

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
    const textKey = normalizedText(item);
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

/** RRF 只负责排序；注入资格必须来自可解释的相关性证据。 */
export function selectInjectionResults(results = [], options = {}) {
  const quality = { ...DEFAULT_INJECTION_QUALITY, ...options };
  const queryTags = explicitTags(options.query);
  const queryTokenCount = tokenize(options.query || '').length;
  const normalizedQuery = normalizeText(options.query);
  const rerankerActive = Boolean(options.reranker && !['rrf', 'none', 'off'].includes(options.reranker));
  const topKeywordScore = Math.max(0, ...results.map(item => Number(item.sources?.keyword?.score || 0)));
  const acceptedBy = { tag: 0, reranker: 0, semantic: 0, keyword: 0 };
  const accepted = [];
  for (const item of results) {
    const sources = item.sources || {};
    const tagScore = Number(sources.tag?.score || 0);
    const explicitTag = queryTags.length > 0 && tagScore >= 1;
    const semanticScore = Number(sources.semantic?.score || 0);
    const keywordScore = Number(sources.keyword?.score || 0);
    const keywordCoverage = Number(sources.keyword?.coverage || 0);
    const keywordTerms = Number(sources.keyword?.matchedTerms || 0);
    const exactPhrase = normalizedQuery.length >= 2 && normalizedText(item).includes(normalizedQuery);
    const weakLongQueryMatch = queryTokenCount >= quality.longQueryTerms
      && keywordTerms < quality.minLongQueryMatchedTerms && !exactPhrase;
    let reason = '';
    if (explicitTag) reason = 'tag';
    else if (rerankerActive && Number.isFinite(item.base) && item.base >= quality.rerankerThreshold) reason = 'reranker';
    else if (rerankerActive) continue;
    else if (semanticScore >= quality.semanticThreshold) reason = 'semantic';
    else if (
      keywordScore >= quality.minKeywordScore
      && keywordCoverage >= quality.minKeywordCoverage
      && keywordScore >= topKeywordScore * quality.relativeKeywordScore
      // 标签与关键词是两条独立证据；无标签的长句才要求至少两个关键词或完整短语。
      && (tagScore >= quality.minTagScore || !weakLongQueryMatch)
    ) reason = tagScore >= quality.minTagScore ? 'tag' : 'keyword';
    // 非显式标签只加权，不允许“测试/部署”等常见别名单独触发注入。
    if (!reason) continue;
    acceptedBy[reason]++;
    accepted.push({ ...item, injectionReason: reason });
  }
  const deduped = dedupeEvidenceResults(accepted);
  const packed = packBudget(deduped.results, { maxTokens: quality.maxTokens }).slice(0, quality.limit);
  return {
    results: packed,
    stats: {
      candidates: results.length,
      relevant: accepted.length,
      rejected: results.length - accepted.length,
      duplicates: deduped.duplicates,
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
