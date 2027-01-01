import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  bm25Rank, temporalRank, parseTemporalQuery, rrfFusion, applyBoosts,
  packBudget, searchMemories,
} from '../lib/retrieval.js';
import {
  dedupeEvidenceResults, evaluateInjectionRows, selectInjectionResults,
} from '../lib/injection-quality.js';

const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/injection-quality.json', import.meta.url), 'utf8'));
const originalFixture = JSON.stringify(fixture);
const now = Date.parse('2026-12-12T00:00:00Z');
const kinds = ['memory', 'observation', 'mental_model'];

// 固化优化前路径：BM25 + temporal → RRF → top3，无语义、标签臂、质量门槛或同源去重。
function legacySearch(query) {
  const entries = fixture.entries.filter(entry => entry.bank === 'default' && kinds.includes(entry.kind));
  const keyword = bm25Rank(entries, query, { limit: 300 });
  const window = parseTemporalQuery(query, { now });
  const temporal = window ? temporalRank(entries, window, { now, limit: 300 }) : [];
  const fused = rrfFusion({ keyword, temporal }, { limit: 300 });
  return packBudget(applyBoosts(fused, { now }), { maxTokens: 900 }).slice(0, 3);
}
function optimizedSearch(query) {
  const search = searchMemories(fixture.entries, query, {
    bank: 'default', kinds, injection: true, limit: 30, candidateLimit: 30,
    maxTokens: Number.MAX_SAFE_INTEGER, now,
  });
  return selectInjectionResults(search.results, { query, reranker: 'rrf', corpusSize: search.corpusSize, limit: 3, maxTokens: 900 }).results;
}
const baselineRows = fixture.queries.map(item => ({ relevantIds: item.relevant, results: legacySearch(item.query) }));
const optimizedRows = fixture.queries.map(item => ({ relevantIds: item.relevant, results: optimizedSearch(item.query) }));
const baseline = evaluateInjectionRows(baselineRows);
const optimized = evaluateInjectionRows(optimizedRows);
assert.ok(optimized.turnHitAt3 >= baseline.turnHitAt3, '优化不得降低 Turn Hit@3');
assert.ok(optimized.precisionAt3 > baseline.precisionAt3, '优化必须提高合成集 Precision@3');
assert.ok(optimized.duplicateTurns < baseline.duplicateTurns, '优化必须降低同源重复');
assert.equal(optimized.noAnswerFalseAccept, 0, '无答案问题不得误注入');
assert.equal(JSON.stringify(fixture), originalFixture, '评估和去重不得修改 raw fixture');
console.log('✓ 36 条匿名合成评估：命中率不降、精确率提升、无答案拒识、同源重复下降');
console.log(JSON.stringify({ baseline, optimized }, null, 2));

const temporalOnly = selectInjectionResults([
  { id: 'recent', entry: { id: 'recent', text: '仅时间相邻', kind: 'memory' }, sources: { temporal: { score: 1 } }, finalScore: 1 },
], { query: '最近', reranker: 'rrf' });
assert.equal(temporalOnly.results.length, 0, '时间臂单独命中不构成相关证据');
const weakKeyword = selectInjectionResults([
  { id: 'weak', entry: { id: 'weak', text: '弱匹配', kind: 'memory' }, sources: { keyword: { score: 0.2, coverage: 1 } }, finalScore: 1 },
], { query: '弱匹配', reranker: 'rrf' });
assert.equal(weakKeyword.results.length, 0, '低 BM25 分不得凑数');
const rerankRejected = selectInjectionResults([
  { id: 'semantic', entry: { id: 'semantic', text: '语义近似', kind: 'memory' }, sources: { semantic: { score: 0.95 } }, base: 0.1, finalScore: 0.1 },
], { query: '改写问题', reranker: 'tei' });
assert.equal(rerankRejected.results.length, 0, 'reranker 低分拥有最终拒识权');
const rerankAccepted = selectInjectionResults([
  { id: 'semantic', entry: { id: 'semantic', text: '语义近似', kind: 'memory' }, sources: { semantic: { score: 0.95 } }, base: 0.9, finalScore: 0.9 },
], { query: '改写问题', reranker: 'tei' });
assert.equal(rerankAccepted.results.length, 1);
console.log('✓ temporal-only/弱关键词拒识与 reranker 最终门槛');
const longQuery = '请介绍火星上烹饪意大利面的方法';
const weakLong = selectInjectionResults([
  { id: 'generic', entry: { id: 'generic', text: '通用方法记录', kind: 'memory' }, sources: { keyword: { score: 5, coverage: 1, matchedTerms: 1 } }, finalScore: 1 },
], { query: longQuery, reranker: 'rrf' });
assert.equal(weakLong.results.length, 0, '长查询不能只靠一个通用词注入');
const multiTermLong = selectInjectionResults([
  { id: 'specific', entry: { id: 'specific', text: '火星烹饪记录', kind: 'memory' }, sources: { keyword: { score: 5, coverage: 1, matchedTerms: 2 } }, finalScore: 1 },
], { query: longQuery, reranker: 'rrf' });
assert.equal(multiTermLong.results.length, 1);
const exactLong = selectInjectionResults([
  { id: 'exact', entry: { id: 'exact', text: longQuery, kind: 'memory' }, sources: { keyword: { score: 5, coverage: 1, matchedTerms: 1 } }, finalScore: 1 },
], { query: longQuery, reranker: 'rrf' });
assert.equal(exactLong.results.length, 1, '完整精确短语仍可召回');
const quoted = longQuery + '以及所需的厨具';
const exactLookup = selectInjectionResults([
  ...multiTermLong.results,
  { ...exactLong.results[0], entry: { id: 'exact', text: quoted, kind: 'memory' } },
], { query: quoted, explain: true });
assert.deepEqual(exactLookup.results.map(item => item.entry.id), ['exact']);
assert.equal(exactLookup.stats.excluded[0].reason, 'partial');
console.log('✓ 长查询单词条拒识/多词条与完整精确短语放行');

const rawA = { id: 'a', entry: { id: 'a', text: '事实 A', kind: 'memory' }, finalScore: 0.8, sources: {} };
const rawB = { id: 'b', entry: { id: 'b', text: '事实 B', kind: 'memory' }, finalScore: 0.7, sources: {} };
const bridge = { id: 'obs', entry: { id: 'obs', text: '跨 A/B 的观察', kind: 'observation', sourceMemoryIds: ['a', 'b'] }, finalScore: 0.75, sources: {} };
const deduped = dedupeEvidenceResults([rawA, bridge, rawB]);
assert.deepEqual(deduped.results.map(item => item.entry.id), ['a']);
assert.equal(deduped.duplicates, 2, '桥接 observation 被跳过后仍须登记全部证据');
assert.deepEqual([rawA, rawB, bridge].map(item => item.entry.text), ['事实 A', '事实 B', '跨 A/B 的观察']);
console.log('✓ sourceMemoryIds 桥接去重且不修改原始事实');
