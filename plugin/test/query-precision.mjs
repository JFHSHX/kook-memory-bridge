// Synthetic fixtures only. Exercise the local path with no model configuration.
import assert from 'node:assert/strict';
import { __internals } from '../lib/index.js';
import { normalizeUnit } from '../lib/units.js';
import { runtimeQuestion } from '../lib/identity.js';
import { selectView } from '../lib/fact-state.js';
import { selectInjectionResults } from '../lib/injection-quality.js';
import { versionTokens } from '../lib/retrieval-hints.js';

const now = Date.parse('2026-05-03T12:00:00Z');
const row = (id, text, fields = {}) => ({
  ...normalizeUnit({ text, mentionedAt: '2026-04-30', ...fields }),
  id,
  msgId: id,
  ts: now,
});
const ids = async (rows, query) => {
  const { meta } = await __internals.searchInjection(rows, query, { now, explain: true });
  return meta.resultIds.sort();
};
const releases = [
  row('stable', 'Orion 2.1.0 发布，修复缓存错误。'),
  row('longer', 'Orion v2.1.00 发布，修复缓存错误。'),
  row('rc', 'Orion v2.1.0-rc.1 发布，修复缓存错误。'),
  row('next', 'Orion v2.2.0 发布，支持拆分文件。'),
  row('other', 'Apollo v2.1.0 发布，修复缓存错误。'),
  row('build', 'Orion 2.1.0+blue 发布。'),
];
assert.deepEqual([...versionTokens('127.0.0.1 sdk1.2.3 1.2 3.4.5x')], []);
assert.deepEqual(
  [...versionTokens('Ｖ１.２.３ 和 1.2.3，V1.2.3-dev.2+linux.1.')],
  ['1.2.3', '1.2.3-dev.2+linux.1'],
);
assert.equal(runtimeQuestion('KOOK 现在是 v2.1.0 吗？'), true);
assert.equal(runtimeQuestion('KOOK 当前版本已经更新到 v2.1.0 了吗？'), true);
assert.equal(runtimeQuestion('KOOK 版本 v2.1.0 修复的是什么？'), false);
assert.deepEqual(selectView(releases, { query: 'Orion 当前版本是 v2.1.0 吗？', injection: true }), []);
assert.deepEqual(await ids(releases, 'Orion v2.1.0 版本修复了什么？'), ['stable']);
assert.deepEqual(await ids(releases, 'Orion 2.1.0-rc.1'), ['rc']);
assert.deepEqual(await ids(releases, 'Orion v2.1.0+blue'), ['build']);
assert.deepEqual(await ids(releases, 'Orion 2.1.1 版本修复了什么？'), []);
assert.deepEqual(await ids(releases, 'Orion v2.1.0 和 v2.2.0 有什么区别？'), ['next', 'stable']);
assert.deepEqual(await ids(releases, 'Orion v2.1.0 的保修期是多久？'), []);

const fact = (entry, conceptMask, score = 5) => ({
  id: entry.id,
  entry,
  sources: { keyword: { score, coverage: 1, lexical: { qualified: true, coverage: 1, conceptMask } } },
});
const correct = fact(releases[0], 3);
const wrong = fact(releases[2], 7, 100);
wrong.sources.semantic = { score: 0.99 };
const filtered = selectInjectionResults([wrong, correct], {
  query: 'Orion v2.1.0',
  explain: true,
  causes: new Map([['stable', wrong]]),
});
assert.deepEqual(
  filtered.results.map((r) => r.id),
  ['stable'],
);
assert.deepEqual(filtered.stats.excluded, [{ id: 'rc', reason: 'version' }]);
const reranked = selectInjectionResults(
  [
    { ...wrong, base: 1 },
    { ...correct, base: 0.6 },
  ],
  {
    query: 'Orion v2.1.0',
    reranker: 'external',
  },
);
assert.deepEqual(
  reranked.results.map((r) => r.id),
  ['stable'],
);
console.log('✓ 指定版本、跨版本对比、运行版本与发布记录分开，拒绝错误版本的重排及关联证据');

const examples = [
  row('count', '北极星有 12 个探头。'),
  row('number', '北极星探头的 v1.2.3 发布于 2022 年。'),
  row('battery', '门锁的电池已经耗尽。'),
  row('brand', '门锁电池使用蓝莓品牌。'),
  row('moved', '以前把二十个展板搬到了青岛。'),
  row('retry', '归档失败，启用指数退避重试。'),
  row('year', '蓝星缓存于 2025 年开启。'),
  row('ttl', '蓝星缓存有效期为30秒。'),
];
for (const [question, target] of [
  ['北极星的探头数量是多少？', 'count'],
  ['北极星探头有多少个？', 'count'],
  ['门锁的电池品牌是什么？', 'brand'],
  ['以前把多少个展板搬到了青岛？', 'moved'],
  ['失败后隔多久重试归档？', 'retry'],
  ['蓝星缓存有效多久？', 'ttl'],
  ['蓝星 cache 有效多久？', 'ttl'],
])
  assert.deepEqual(await ids(examples, question), [target], question);
assert.deepEqual(await ids(examples, '门锁的电池保修期是多少？'), []);
assert.deepEqual(await ids(examples.slice(1), '北极星的探头数量？'), []);
const policy = row('policy', '库存的数量变化需要额外审批，操作必须记录审批备注。');
assert.deepEqual(await ids([policy, ...examples], '库存的数量变化需要额外审批'), ['policy']);
assert.deepEqual(await ids(examples.slice(0, -1), '蓝星缓存有效多久？'), []);
console.log('✓ 数量、时长与所问属性有对应证据，日期和版本号不充当数量');

const general = fact(row('general', '松树网络'), 1);
const detail = fact(row('detail', '松树网络拥堵'), 3);
const second = fact(row('second', '松树切换备用链路'), 5);
const options = { query: '松树网络拥堵切换', explain: true };
const pick = (items, extra) => selectInjectionResults(items, { ...options, ...extra });
const many = pick([general, detail, second]);
assert.deepEqual(
  many.results.map((r) => r.id),
  ['detail', 'second'],
);
assert.deepEqual(many.stats.excluded, [{ id: 'general', reason: 'less-specific' }]);
assert.equal(many.stats.lessSpecific, 1);
assert.equal(many.stats.overBudget, 0);
assert.deepEqual(
  pick([general, detail], { maxTokens: 3 }).results.map((r) => r.id),
  ['general'],
);
const observation = {
  ...general,
  entry: { ...general.entry, kind: 'observation', sourceMemoryIds: ['detail'] },
};
assert.deepEqual(
  pick([observation, detail]).results.map((r) => r.id),
  ['general'],
);
const semantic = { ...general, sources: { ...general.sources, semantic: { score: 0.95 } } };
assert.equal(pick([semantic, detail]).results.length, 2);
assert.equal(
  pick(
    [general, detail].map((item) => ({ ...item, base: 0.9 })),
    { reranker: 'external' },
  ).results.length,
  2,
);
const tagged = [general, detail].map((item) => ({ ...item, sources: { ...item.sources, tag: { score: 1 } } }));
assert.equal(pick(tagged, { query: '#project/pine' }).results.length, 2);
console.log('✓ 过滤被更完整证据覆盖的泛匹配，保留并列答案、同源观察、显式标签、独立语义和外部重排');
