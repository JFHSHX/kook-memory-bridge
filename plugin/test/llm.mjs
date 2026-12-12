import assert from 'node:assert/strict';
import { extractJson, createLLMClient, buildFactExtractionPrompt, parseExtractedFacts, buildObservationReconcilePrompt, parseObservationDecisions, completeObservationDecisions, buildMentalModelDeltaPrompt, buildReflectPrompt, validateCitations, reflect, normalizeRetrievalTags } from '../lib/llm.js';

assert.deepEqual(extractJson('前言```json\n{"facts":[]}\n```后缀'), { facts: [] });
assert.deepEqual(extractJson('{"x":[1,2,],}'), { x: [1, 2] });
assert.throws(() => extractJson('没有 JSON'), /没有可解析/);
console.log('✓ JSON 提取/代码围栏/尾逗号/错误');

const calls = [];
const client = createLLMClient({ llmBaseURL: 'https://mock.llm/v1', llmModel: 'mock-model', llmApiKey: 'test-key' }, {
  env: {},
  fetch: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{"facts":[]}' } }] }) };
  },
});
assert.equal(client.enabled, true);
assert.deepEqual(await client.completeJson([{ role: 'user', content: 'x' }]), { facts: [] });
assert.equal(calls[0].url, 'https://mock.llm/v1/chat/completions');
assert.equal(JSON.parse(calls[0].options.body).response_format.type, 'json_object');
const noKey = createLLMClient({}, { env: {} });
assert.equal(noKey.enabled, false);
await assert.rejects(() => noKey.complete([]), /LLM 未配置/);
console.log('✓ OpenAI 客户端/JSON mode/未配置可行动错误');

let emptyContentCalls = 0;
const retryClient = createLLMClient({ llmBaseURL: 'https://mock.llm/v1', llmModel: 'mock-model', llmApiKey: 'test-key' }, {
  env: {},
  fetch: async () => {
    emptyContentCalls++;
    const content = emptyContentCalls === 1 ? null : 'retry-ok';
    return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) };
  },
});
assert.equal(await retryClient.complete([]), 'retry-ok');
assert.equal(emptyContentCalls, 2);
console.log('✓ LLM 空 content 有界重试');

const noThinking = createLLMClient({ llmBaseURL: 'https://mock.llm/v1', llmModel: 'mock-model', llmApiKey: 'test-key', llmDisableThinking: true }, {
  env: {},
  fetch: async (url, options) => {
    assert.equal(JSON.parse(options.body).chat_template_kwargs.enable_thinking, false);
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) };
  },
});
assert.equal(await noThinking.complete([]), 'ok');
console.log('✓ 可配置关闭 chat_template enable_thinking');

const facts = parseExtractedFacts({ facts: [{
  text: '用户上周从 React 迁到 Vue', factType: 'world', occurredStart: '2026-11-01', occurredEnd: '2026-11-08',
  entities: [{ name: 'Vue', type: 'PRODUCT' }], links: [],
}] }, { documentId: 'doc-1', bank: 'default', tags: ['#project'] });
assert.equal(facts.length, 1);
assert.equal(facts[0].documentId, 'doc-1');
assert.equal(facts[0].entities[0].canonical, 'vue');
assert.ok(facts[0].tags.includes('#fact'));
const prompt = buildFactExtractionPrompt({ content: '我上周迁移', mode: 'verbose', mission: '保留技术选择', now: '2026-11-15' });
assert.ok(prompt[0].content.includes('2–5'));
assert.ok(prompt[0].content.includes('verbose'));
assert.equal(parseExtractedFacts({ facts: [{ text: '' }, { fact: '有效事实' }] }, { documentId: 'doc-filter' }).length, 1);
assert.equal(parseExtractedFacts({ facts: [{ text: '' }] }, { documentId: 'doc-empty' }).length, 0);
const documentLink = parseExtractedFacts({ facts: [{ text: '文档内事实', links: [{ target: 'doc-1:0', type: 'documentId:0' }] }] }, { documentId: 'doc-1' });
assert.equal(documentLink[0].links[0].type, 'caused_by');
assert.equal(documentLink[0].links[0].target, 'doc-1:0');
const urlLink = parseExtractedFacts({ facts: [{ text: '参考链接', links: [{ target: 'https://example.com', type: 'URL' }] }] }, { documentId: 'doc-url' });
assert.equal(urlLink[0].links[0].type, 'semantic');
assert.equal(urlLink[0].links[0].target, 'https://example.com');
console.log('✓ 叙事事实抽取保留时间/实体/文档/factType，空事实项与文档/URL 链接兼容');

const taggedFacts = parseExtractedFacts({ facts: [{
  text: '检索链路已优化',
  tags: ['#topic/retrieval', '#Topic/Relevance', '#topic/not-allowed', '#topic/张三', '#project/private'],
  entities: [{ name: '张三', type: 'PERSON' }],
}] }, { documentId: 'doc-tags', tags: ['#project/user-explicit'] });
assert.deepEqual(taggedFacts[0].tags.filter(tag => tag.startsWith('#topic/')), ['#topic/retrieval', '#topic/relevance']);
assert.ok(taggedFacts[0].tags.includes('#project/user-explicit'), '用户显式全局标签不经过模型允许列表');
assert.deepEqual(normalizeRetrievalTags(['#project/demo'], ['#project/demo']), ['#project/demo']);
assert.deepEqual(normalizeRetrievalTags(['#topic/retrieval'], []), []);
const tagPrompt = buildFactExtractionPrompt({ content: '优化检索', retrievalTagAllowlist: ['#project/demo'] });
assert.ok(tagPrompt[0].content.includes('#project/demo'));
assert.ok(tagPrompt[0].content.includes('tags 位于 KOOK 明文消息头'));
console.log('✓ 分事实标签允许列表/大小写归一/隐私提示/用户全局标签隔离');

const obsPrompt = buildObservationReconcilePrompt({ observations: [], facts });
assert.ok(obsPrompt[0].content.includes('raw facts 永不修改'));
assert.ok(obsPrompt[0].content.includes('每个输入 fact id 至少出现在一条 decision'));
assert.ok(obsPrompt[0].content.includes('只有 facts 为空才允许 decisions=[]'));
assert.throws(() => parseObservationDecisions({ decisions: [] }, [{ id: 'f1' }]), /缺少 decisions/);
assert.deepEqual(parseObservationDecisions({ decisions: [] }, []), []);
const decisions = parseObservationDecisions({ decisions: [{ action: 'update', effect: 'repeats', sourceMemoryIds: ['f1'] }] }, [{ id: 'f1' }]);
assert.equal(decisions[0].sourceMemoryIds[0], 'f1');
assert.throws(() => parseObservationDecisions({ decisions: [{ action: 'create', text: '伪造', sourceMemoryIds: ['x'] }] }, [{ id: 'f1' }]), /未输入/);
assert.throws(() => parseObservationDecisions({ decisions: [{ action: 'create', text: '遗漏', sourceMemoryIds: ['f1'] }] }, [{ id: 'f1' }, { id: 'f2' }]), /遗漏 fact id/);
assert.throws(() => parseObservationDecisions({ decisions: [{ action: 'update', observationId: 'fake', sourceMemoryIds: ['f1'] }] }, [{ id: 'f1' }], [{ id: 'observation-1' }]), /observation id/);
let reconcileCalls = 0;
const corrected = await completeObservationDecisions({ completeJson: async messages => {
  reconcileCalls++;
  if (reconcileCalls === 1) return { decisions: [{ action: 'create', text: '坏证据', sourceMemoryIds: ['fake'] }] };
  assert.ok(messages.at(-1).content.includes('未输入的 fact id'));
  return { decisions: [{ action: 'create', text: '有效观察', sourceMemoryIds: ['f1'] }] };
} }, { observations: [], facts: [{ id: 'f1' }] });
assert.equal(reconcileCalls, 2);
assert.equal(corrected[0].text, '有效观察');
console.log('✓ observation prompt、证据覆盖/id 校验与有界纠正重试');

const mmPrompt = buildMentalModelDeltaPrompt({ model: { text: '旧文', payload: { sourceQuery: '偏好' }, question: '偏好' }, newMemories: [] });
assert.ok(mmPrompt[0].content.includes('未触及块必须逐字保留'));
console.log('✓ mental model delta prompt');

const args = {
  question: '我喜欢什么？', bankConfig: { disposition: { skepticism: 4, literalism: 3, empathy: 2 } },
  mentalModels: [], observations: [], memories: [{ id: 'm1', text: '用户喜欢 Vue' }], directives: [{ text: '用中文' }], toolTrace: ['recall'],
};
const reflectPrompt = buildReflectPrompt(args);
assert.ok(reflectPrompt[0].content.includes('skepticism=4'));
assert.ok(reflectPrompt[0].content.includes('硬规则：用中文'));
assert.equal(validateCitations('因为 [m1]', ['m1']).ok, true);
assert.equal(validateCitations('伪造 [m2]', ['m1']).unknown[0], 'm2');
const answerClient = { complete: async () => '你喜欢 Vue [m1]' };
const reflected = await reflect(answerClient, args);
assert.deepEqual(reflected.basedOn, ['m1']);
await assert.rejects(() => reflect({ complete: async () => '假引用 [m2]' }, args), /未检索 id/);
console.log('✓ reflect disposition/directives/basedOn/非法引用拒绝');
