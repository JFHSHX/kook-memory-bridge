import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { __internals } from '../lib/index.js';
import { normalizeUnit } from '../lib/units.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-injection-search-'));
const now = Date.now();
const rows = [
  { ...normalizeUnit({ text: 'KOOK 自动注入采用混合检索', tags: ['#fact', '#topic/retrieval'] }), id: 'raw', msgId: 'raw', ts: now },
  { ...normalizeUnit({ text: '混合检索提升记忆相关性', tags: ['#observation', '#topic/retrieval'], sourceMemoryIds: ['raw'] }), id: 'obs', msgId: 'obs', kind: 'observation', ts: now + 1 },
  { ...normalizeUnit({ text: '番茄炒蛋需要先炒蛋', tags: ['#fact', '#topic/cooking'] }), id: 'cook', msgId: 'cook', ts: now + 2 },
];
fs.writeFileSync(path.join(dir, 'index.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');

const cold = await __internals.searchInjection(rows, '混合检索', {
  cfg: { embeddingProvider: 'local', embeddingDimensions: 64 }, dir,
});
assert.equal(cold.meta.embedding, 'lexical-hash');
assert.equal(cold.meta.embeddingMissing, rows.length, '冷缓存不得在当前轮同步补全所有文档');
assert.ok(cold.results.length > 0, '冷缓存仍须保留关键词结果');
let warmAttempts = 0;
while (!fs.existsSync(path.join(dir, 'vectors.json')) && warmAttempts++ < 100) {
  await new Promise(resolve => setTimeout(resolve, 5));
}
assert.ok(fs.existsSync(path.join(dir, 'vectors.json')), '后台单飞应补全向量缓存');
const warm = await __internals.searchInjection(rows, '混合检索', {
  cfg: { embeddingProvider: 'local', embeddingDimensions: 64 }, dir,
});
assert.equal(warm.meta.embeddingMissing, 0);
assert.ok(warm.meta.acceptedBy.semantic > 0, '暖缓存后应使用语义证据');
assert.ok(!rows.some(row => row.embedding), '检索不得把向量写回 raw entries');
console.log('✓ 自动注入冷缓存回退、后台预热与暖缓存语义臂');

const explicit = await __internals.searchInjection(rows, '#topic/retrieval', { cfg: {} });
assert.ok(explicit.results.length > 0);
assert.ok(explicit.results.every(item => item.entry.tags.includes('#topic/retrieval')));
assert.equal(explicit.meta.duplicates, 1, '显式标签召回也必须同源去重');
const cooking = await __internals.searchInjection(rows, '#topic/cooking', { cfg: {} });
assert.deepEqual(cooking.results.map(item => item.entry.id), ['cook']);
const noAnswer = await __internals.searchInjection(rows, '量子引力与弦理论', { cfg: {} });
assert.equal(noAnswer.results.length, 0);
const unrelatedLong = await __internals.searchInjection(rows, '请介绍火星上烹饪意大利面的方法', { cfg: {} });
assert.equal(unrelatedLong.results.length, 0, '真实中文长句不得靠通用词误注入');
const continuation = await __internals.searchInjection(rows, '继续', { cfg: {} });
assert.equal(continuation.results.length, 0);
assert.equal(continuation.meta.fallback, 'low-value-prompt');
assert.equal(continuation.meta.candidates, 0);
console.log('✓ 显式标签严格过滤、标签辅助召回与无答案空注入');

const realFetch = globalThis.fetch;
let requestSignal;
globalThis.fetch = async (_url, options) => {
  requestSignal = options.signal;
  return new Promise(() => {});
};
const timedOut = await __internals.searchInjection(rows, '混合检索', {
  cfg: {
    embeddingProvider: 'openai', embeddingBaseURL: 'https://mock.embedding', embeddingApiKey: 'test',
    injectionTimeoutMs: 100,
  },
  dir,
});
assert.equal(timedOut.meta.fallback, 'timeout');
assert.equal(requestSignal.aborted, true, '超时应主动终止请求');
assert.ok(timedOut.results.length > 0, '超时必须回退关键词而非丢空相关结果');
globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => 'mock down' });
const degraded = await __internals.searchInjection(rows, '混合检索', {
  cfg: {
    embeddingProvider: 'openai', embeddingBaseURL: 'https://mock.embedding', embeddingApiKey: 'test',
    injectionTimeoutMs: 1000,
  },
  dir,
});
assert.equal(degraded.meta.fallback, 'embedding');
assert.ok(degraded.results.length > 0);
globalThis.fetch = realFetch;
console.log('✓ 远程 embedding 超时/故障均降级关键词且保留相关结果');

const built = await __internals.buildInjectionDetails(dir, '混合检索', { embeddingProvider: 'local' });
assert.ok(built.text.includes('<kook_memory>'));
assert.ok(!JSON.stringify(built.meta).includes('混合检索'), '诊断元数据不得包含原始问题');
assert.ok(!JSON.stringify(built.meta).includes('KOOK 自动注入采用'), '诊断元数据不得包含记忆正文');
console.log('✓ 注入诊断只含 ID、数值和降级状态，不含查询/正文');
