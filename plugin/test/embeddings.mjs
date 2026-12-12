import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  localEmbed, cosineSimilarity, embeddingInput, serializeVector, deserializeVector,
  createEmbeddingProvider, embedWithCache, createReranker, readVectorCache,
} from '../lib/embeddings.js';

const a = localEmbed('用户偏好 Vue');
assert.deepEqual(a, localEmbed('用户偏好 Vue'));
assert.notDeepEqual(a, localEmbed('完全不同的内容'));
assert.ok(Math.abs(cosineSimilarity(a, a) - 1) < 1e-12);
assert.ok(Math.abs(serializeVector(a).length > 0));
const restored = deserializeVector(serializeVector(a));
assert.equal(restored.length, a.length);
assert.ok(Math.abs(cosineSimilarity(a, restored) - 1) < 1e-5);
assert.ok(embeddingInput({ text: '迁移', occurredStart: '2026-11-01' }).startsWith('时间：2026-11-01'));
console.log('✓ lexical-hash 确定性/归一化/时间增强/序列化');

const calls = [];
const fetchMock = async (url, options) => {
  calls.push({ url, options });
  const input = JSON.parse(options.body).input;
  return {
    ok: true,
    json: async () => ({ data: input.map((text, index) => ({ index, embedding: [text.length, 1, 0] })) }),
  };
};
const provider = createEmbeddingProvider({
  embeddingProvider: 'openai-compatible', embeddingBaseURL: 'https://mock.test/v1',
  embeddingModel: 'mock-embed', embeddingApiKey: 'test-only',
}, { fetch: fetchMock, env: {} });
const vector = await provider.encodeQuery('abc');
assert.deepEqual(vector, [3, 1, 0]);
assert.equal(calls[0].url, 'https://mock.test/v1/embeddings');
assert.equal(JSON.parse(calls[0].options.body).input_type, undefined);
assert.throws(() => createEmbeddingProvider({ embeddingProvider: 'openai', embeddingBaseURL: 'https://x' }, { env: {} }), /缺少 API key/);
console.log('✓ OpenAI embeddings 请求/维度/缺 key 可行动错误');

let noRetryAttempts = 0;
const noRetry = createEmbeddingProvider({
  embeddingProvider: 'openai', embeddingBaseURL: 'https://mock.test/v1', embeddingApiKey: 'test-only', embeddingRetries: 0,
}, { env: {}, fetch: async () => { noRetryAttempts++; return { ok: false, status: 500, text: async () => 'mock down' }; } });
await assert.rejects(noRetry.encodeQuery('single attempt'));
assert.equal(noRetryAttempts, 1, '自动注入的单次请求配置不得重试');
console.log('✓ embeddingRetries=0 禁止额外远程请求');

const asymmetric = createEmbeddingProvider({
  embeddingProvider: 'openai-compatible', embeddingBaseURL: 'https://mock.test/v1',
  embeddingModel: 'nvidia/nemotron-3.5-embed-8b', embeddingApiKey: 'test-only',
  embeddingQueryInputType: 'query', embeddingDocumentInputType: 'passage',
}, { fetch: fetchMock, env: {} });
await asymmetric.encodeQuery('query');
assert.equal(JSON.parse(calls.at(-1).options.body).input_type, 'query');
await asymmetric.encodeDocuments([{ text: 'document' }]);
assert.equal(JSON.parse(calls.at(-1).options.body).input_type, 'passage');
console.log('✓ NVIDIA 非对称 embeddings：query/passage input_type，默认请求保持兼容');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-vector-cache-'));
const file = path.join(dir, 'vectors.json');
const entries = [{ text: '缓存向量' }, { text: '缓存向量' }];
const first = await embedWithCache(entries, provider, file);
const before = calls.length;
const second = await embedWithCache(entries, provider, file);
assert.equal(calls.length, before, '第二次全部命中缓存');
assert.deepEqual(first, second);
assert.ok(fs.existsSync(file));
console.log('✓ 向量缓存按内容哈希命中，可删除重算');

const concurrentFile = path.join(dir, 'concurrent.json');
await Promise.all([
  embedWithCache([{ text: 'bank A 记忆' }], provider, concurrentFile),
  embedWithCache([{ text: 'bank B 记忆' }], provider, concurrentFile),
]);
assert.equal(Object.keys(readVectorCache(concurrentFile).entries).length, 2, '并发写入必须合并而非后写覆盖');
assert.ok(!fs.existsSync(`${concurrentFile}.lock`), '写锁必须释放');
console.log('✓ 并发 bank 向量缓存原子合并与写锁释放');

const moderated = createEmbeddingProvider({
  embeddingProvider: 'openai-compatible', embeddingBaseURL: 'https://mock.test/v1',
  embeddingModel: 'moderated-embed', embeddingApiKey: 'test-only',
}, {
  env: {},
  fetch: async (_url, options) => {
    const input = JSON.parse(options.body).input;
    if (input.some(text => text.includes('blocked'))) return {
      ok: false, status: 502,
      text: async () => 'upstream_422: {"error":{"message":"input rejected by content safety screening"}}',
    };
    return { ok: true, json: async () => ({ data: input.map((text, index) => ({ index, embedding: [text.length, 1, 0] })) }) };
  },
});
const skipped = [];
const salvaged = await embedWithCache([{ text: 'safe one' }, { text: 'blocked' }, { text: 'safe two' }], moderated, path.join(dir, 'moderated.json'), {
  skipContentSafety: true, onSkip: item => skipped.push(item),
});
assert.equal(salvaged[0][0], 'safe one'.length);
assert.equal(salvaged[1], undefined);
assert.equal(salvaged[2][0], 'safe two'.length);
assert.deepEqual(skipped.map(item => item.i), [1]);
await assert.rejects(
  embedWithCache([{ text: 'blocked' }], moderated, path.join(dir, 'strict.json')),
  /content safety/,
);
console.log('✓ 批量 embedding 隔离审核拒绝条目，默认严格模式不变');

const reranker = createReranker({ rerankerProvider: 'tei', rerankerBaseURL: 'https://rerank.test' }, {
  env: {},
  fetch: async () => ({ ok: true, json: async () => [{ index: 1, score: 0.9 }, { index: 0, score: 0.2 }] }),
});
assert.deepEqual(await reranker.predict([['q', 'a'], ['q', 'b']]), [0.2, 0.9]);
assert.equal(createReranker({ rerankerProvider: 'none' }), null);
console.log('✓ TEI rerank 与未配置回退');
