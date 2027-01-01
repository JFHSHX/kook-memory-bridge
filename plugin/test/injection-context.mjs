import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { __internals } from '../lib/index.js';
import { writeMemory, writeState } from '../lib/core.js';
import { normalizeUnit } from '../lib/units.js';
import { estimateTokens } from '../lib/retrieval.js';
import { selectInjectionResults } from '../lib/injection-quality.js';
import { searchKookMemory } from '../lib/search.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-context-'));
const now = Date.now();
function fact(id, text, overrides = {}) {
  return { id, msgId: id, ts: now, ...normalizeUnit({ text, ...overrides }) };
}
const rows = [
  fact('prefs', '用户偏好简体中文回复，技术术语保留英文。'),
  fact('build', 'Atlas 项目的构建工具是 Vite，部署前需要运行单元测试。', { tags: ['#topic/testing'] }),
  fact('build-obs', 'Atlas 项目使用 Vite 构建，部署前运行单元测试。', {
    factType: 'observation', sourceMemoryIds: ['build'], tags: ['#topic/testing'],
  }),
  fact('cache', 'Redis 缓存的默认过期时间是 30 分钟。'),
  fact('digest', '上周完成了庭院灌溉系统验收。', { tags: ['#digest'] }),
  fact('foreign', '其他库的会议纪要，Atlas 采用旧系统。', { tags: ['#digest'], bank: 'other' }),
  fact('forgotten', '水族箱需要每天换水。', { factType: 'observation', sourceMemoryIds: ['gone'] }),
  fact('transient', '已重启', { tags: ['#auto-capture'] }),
  fact('unparsed', '请问怎样清洗沙发？', { metadata: { extractionFallback: 'extraction-error' }, tags: ['#auto-capture'] }),
  fact('old-model', '初版配置采用 SQLite。', { kind: 'mental_model', scope: [], payload: { lastMemorySeenAt: 1 } }),
];
const cases = [
  ['继续', []],
  ['好的。', []],
  ['如何检查卫星轨道偏差？', []],
  ['用户登录失败怎么排查？', []],
  ['测试火星探测器的温度传感器', []],
  ['上周欧洲杯的冠军是谁？', []],
  ['水族箱需要每天换水吗？', []],
  ['怎样清洗沙发？', []],
  ['初版配置采用 SQLite 吗？', []],
  ['#topic/testing 天气预报', []],
  ['Atlas 项目使用什么构建工具？', ['build-obs']],
  ['#topic/testing', ['build-obs']],
  ['Redis 缓存过期时间', ['cache']],
  ['简体中文回复', ['prefs']],
  ['庭院灌溉系统验收', ['digest']],
];

try {
  writeMemory(dir, rows);
  writeState(dir, { cardText: '画像卡：用户喜欢骑自行车', pinnedMessageId: 'profile' });
  const failures = [];
  let falseAccepts = 0;
  let correctHits = 0;
  for (const [query, expected] of cases) {
    const { text, meta } = await __internals.buildInjectionDetails(dir, query);
    const hits = meta.resultIds;
    if (!expected.length && text) falseAccepts++;
    if (expected.length && expected.every(id => hits.includes(id))) correctHits++;
    if (JSON.stringify(hits) !== JSON.stringify(expected) || (!expected.length && text)
      || text.includes('其他库') || text.includes('骑自行车')
      || (text.includes('庭院灌溉') && !expected.includes('digest'))) {
      failures.push({ query, expected, hits, injectedChars: text.length });
    }
  }
  console.log({ cases: cases.length, falseAccepts, correctHits });
  assert.deepEqual(failures, []);
  const recall = __internals.buildTools({ dataDir: dir }).find(t => t.name === 'kook_recall');
  for (const [query, expected] of cases) {
    const result = await recall.execute({ query, relevantOnly: true });
    assert.deepEqual(result.hits.map(x => x.id), expected, query);
    assert.equal(result.count, result.diagnostics.returned);
    assert.equal(result.entries, rows.length);
    assert.ok(!('excluded' in result.diagnostics) && !('preview' in result));
    const trace = await recall.execute({ query, relevantOnly: true, explain: true });
    assert.deepEqual(trace.hits, result.hits);
    assert.equal(Boolean(trace.preview), Boolean(result.count));
    for (const item of trace.diagnostics.excluded) {
      assert.deepEqual(Object.keys(item), ['id', 'reason']);
      assert.ok(!expected.includes(item.id) && item.id !== 'foreign' && !trace.preview.includes(item.id + ' ['));
    }
  }
  const tagged = await recall.execute({ query: '#topic/testing', relevantOnly: true, explain: true });
  assert.ok(tagged.diagnostics.excluded.some(item => item.id === 'build' && item.reason === 'duplicate'));
  assert.match(tagged.preview, /<kook_memory>[\s\S]*build-obs/);
  const limited = await recall.execute({ query: '简体中文回复', relevantOnly: true, explain: true, maxTokens: 5 });
  assert.equal(limited.preview, '');
  assert.ok(limited.diagnostics.excluded.some(item => item.id === 'prefs' && item.reason === 'budget'));
  assert.equal((await recall.execute({ relevantOnly: true })).count, 0);
  assert.ok((await recall.execute({ limit: 1 })).count === 1);
  assert.deepEqual((await recall.execute({ tag: 'topic/testing', relevantOnly: true })).hits.map(h => h.id), ['build-obs']);
  const tiny = await __internals.buildInjectionDetails(dir, '简体中文回复', { injectionMaxTokens: 5 });
  assert.equal(tiny.text, '');
  assert.equal(tiny.meta.returned, 0);
  const bounded = await __internals.buildInjectionDetails(dir, '简体中文回复', { injectionMaxTokens: 150 });
  assert.ok(bounded.text && estimateTokens(bounded.text) <= 150);
  console.log('✓ 全量上下文：画像、摘要、失效证据、无答案、观察优先和最终预算');

  const disabled = await __internals.buildInjectionDetails(dir, '简体中文回复', { autoInject: false, injectionIncludeProfile: true });
  assert.equal(disabled.text, '');
  const simulate = (cfg, args = {}) => __internals.buildTools({ dataDir: dir, injectionIncludeProfile: true, ...cfg })
    .find(t => t.name === 'kook_recall').execute({ query: '骑自行车', relevantOnly: true, explain: true, simulateAuto: true, ...args });
  assert.equal((await simulate({})).diagnostics.cardIncluded, true);
  assert.equal((await simulate({}, { view: 'history' })).diagnostics.cardIncluded, false);
  assert.equal((await simulate({ autoInject: false })).preview, '');
  assert.equal((await simulate({ autoInject: false }, { query: 'KOOK 版本号' })).preview, '');
  assert.equal((await simulate({}, { simulateAuto: false })).diagnostics.cardIncluded, false);
  const report = fact('report', '无关的开场白。'.repeat(90) + '巡检机器人每周三在北门充电。');
  writeMemory(dir, [...rows, report]);
  const clipped = await __internals.buildInjectionDetails(dir, '巡检机器人每周三在北门充电');
  assert.match(clipped.text, /巡检机器人每周三在北门充电/);
  assert.equal(clipped.meta.returned, 1);
  const dataset = [
    ...rows, fact('meeting', 'Orion 项目每周二开会。'), fact('db', 'MySQL 主从复制保留七天日志。'),
    ...Array.from({ length: 200 }, (_, i) => fact('archive-' + i, '归档服务第' + i + '次运行检查')),
  ];
  for (const query of ['Orion 项目的构建工具是什么？', 'Apollo 项目的构建工具是什么？', 'PostgreSQL 保留几天日志', '帮我修复 MongoDB 缓存过期时间', '测试项目']) {
    assert.equal((await __internals.searchInjection(dataset, query)).results.length, 0, query);
  }
  for (const [query, expected] of [['Atlas 项目的构建工具是什么？', 'build-obs'], ['Redis 缓存过期时间', 'cache']]) {
    assert.deepEqual((await __internals.searchInjection(dataset, query)).meta.resultIds, [expected]);
  }
  const history = [
    fact('old', '橙色起重机的负责人是王工。'),
    fact('new', '起重机负责人已更换为张工。'),
    fact('new-obs', '负责人现为张工。', {
      factType: 'observation', sourceMemoryIds: ['old', 'new'],
      payload: { history: [{ sourceMemoryIds: ['old'], effect: 'changes' }] },
    }),
    fact('auto-obs', '清洗沙发需要先吸尘。', { factType: 'observation', sourceMemoryIds: ['unparsed'] }),
  ];
  assert.deepEqual((await __internals.searchInjection([...dataset, ...history], '橙色起重机')).meta.resultIds, ['new']);
  assert.equal((await __internals.searchInjection([...dataset, ...history], '王工')).results.length, 0);
  assert.equal((await __internals.searchInjection([...dataset, ...history], '清洗沙发')).results.length, 0);
  const manual = await searchKookMemory({}, dir, { entries: history, query: '橙色起重机' });
  assert.ok(manual.results.some(r => r.entry.id === 'old'));
  console.log('✓ 200 条干扰记录下的跨项目误报、纠正历史与手动回查');

  const scores = [0.80, 0.79, 0.78].map((score, i) => ({
    entry: rows[i], finalScore: score, sources: { semantic: { score } },
  }));
  const semantic = (embedding, candidates = scores) => selectInjectionResults(candidates, {
    query: '如何搭建脚手架', embedding, reranker: 'rrf',
  }).results.length;
  assert.equal(semantic('openai-compatible'), 0, '相似度一片高分时不按排名硬选');
  scores[0].sources.semantic.score = 0.96;
  assert.equal(semantic('openai-compatible'), 1);
  assert.equal(semantic('lexical-hash'), 0);
  const sent = [];
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      sent.push(...(body.input || body.documents || []));
      const value = body.input
        ? { data: body.input.map((_, index) => ({ index, embedding: [1, 0] })) }
        : { results: [] };
      return { ok: true, json: async () => value };
    };
    const scoped = await searchKookMemory({
      embeddingProvider: 'openai', embeddingBaseURL: 'https://mock.invalid', embeddingApiKey: 'test',
      rerankerProvider: 'remote', rerankerBaseURL: 'https://mock.invalid',
    }, dir, {
      entries: [
        ...rows, fact('rule', '内部规则', { kind: 'directive', tags: ['#topic/testing'] }),
        fact('past', '过去的技术选择', { tags: ['#topic/testing'], occurredStart: '2000-01-01' }),
      ],
      window: { start: '2020-01-01', end: '2100-01-01' },
      query: 'Atlas', tag: '#topic/testing', factTypes: ['world'], kinds: ['memory'],
    });
    assert.equal(scoped.reranker, 'rrf');
    assert.match(scoped.note, /重排结果不完整/);
    assert.deepEqual([...new Set(sent)].sort(), ['Atlas', rows[1].text].sort());
  } finally { globalThis.fetch = originalFetch; }
  console.log('✓ 平坦语义分拒识、模拟外部服务只收到范围内的候选、重排失败降级');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
