import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadConfig, readMemory, appendMemory } from '../lib/core.js';
import {
  RETAIN_DEDUP_MODES, resolveRetainDedupMode, resolveRetainDedupNearThreshold, createRetainDedupChecker,
} from '../lib/retain-dedup.js';
import { retainDocument, persistNewUnit } from '../lib/retain.js';
import { reconcileObservation } from '../lib/consolidation.js';
import { createAdvancedTools } from '../lib/advanced-tools.js';
import { apply, __internals } from '../lib/index.js';

const KEY = '33'.repeat(32);
const baseCfg = { botToken: 'mock', channelId: 'channel-1', key: KEY };
const embedCfg = {
  embeddingProvider: 'remote',
  embeddingBaseURL: 'https://mock.embed/v1',
  embeddingModel: 'mock-embed',
  embeddingApiKey: 'test-embed-key',
};
const llmCfg = { llmBaseURL: 'https://mock.llm/v1', llmModel: 'mock-model', llmApiKey: 'test-llm-key' };

const realFetch = globalThis.fetch;
const dirs = [];
const tmp = prefix => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); dirs.push(d); return d; };

const pickVector = text => {
  const s = String(text);
  if (s.includes('里程碑甲')) return [1, 0, 0];
  if (s.includes('里程碑乙')) return [0.99, 0.141, 0];
  if (s.includes('里程碑丙')) return [0.8, 0.6, 0];
  if (s.includes('天气')) return [0, 1, 0];
  return [0, 0, 1];
};

function installMock({ failEmbeddings = false, llmFacts = null } = {}) {
  const state = { created: [], embedCalls: 0 };
  let seq = 0;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/message/list')) return { ok: true, json: async () => ({ code: 0, data: { items: [] } }) };
    if (url.pathname.endsWith('/message/update')) return { ok: true, json: async () => ({ code: 0, data: {} }) };
    if (url.pathname.endsWith('/message/view')) return { ok: true, json: async () => ({ code: 0, data: null }) };
    if (url.pathname.endsWith('/message/create')) {
      state.created.push(JSON.parse(String(options.body)));
      seq += 1;
      return { ok: true, json: async () => ({ code: 0, data: { msg_id: `cap-${seq}`, msg_timestamp: Date.now() } }) };
    }
    if (url.href === 'https://mock.llm/v1/chat/completions') {
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ facts: llmFacts }) } }] }) };
    }
    if (url.href === 'https://mock.embed/v1/embeddings') {
      state.embedCalls += 1;
      if (failEmbeddings) throw new Error('embedding 服务不可用');
      const body = JSON.parse(String(options.body));
      const data = (body.input || []).map((text, i) => ({ index: i, embedding: pickVector(text) }));
      return { ok: true, json: async () => ({ data }) };
    }
    throw new Error(`unexpected fetch: ${url.href}`);
  };
  return state;
}

const readDiag = dir => fs.readFileSync(path.join(dir, 'diag.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));

try {
  // ── 1. 配置解析：三态 + 阈值校验 ──────────────────────────────
  assert.deepEqual(RETAIN_DEDUP_MODES, ['off', 'block', 'reinforce']);
  assert.equal(resolveRetainDedupMode({}), 'off');
  assert.equal(resolveRetainDedupMode({ retainDedup: '' }), 'off');
  assert.equal(resolveRetainDedupMode({ retainDedup: null }), 'off');
  assert.equal(resolveRetainDedupMode({ retainDedup: 'BLOCK' }), 'block');
  assert.equal(resolveRetainDedupMode({ retainDedup: ' reinforce ' }), 'reinforce');
  assert.throws(() => resolveRetainDedupMode({ retainDedup: 'bogus' }), /未知 retainDedup/);
  assert.equal(resolveRetainDedupNearThreshold({}), 0.93);
  assert.equal(resolveRetainDedupNearThreshold({ retainDedupNearThreshold: 0.8 }), 0.8);
  assert.equal(resolveRetainDedupNearThreshold({ retainDedupNearThreshold: '0.5' }), 0.5);
  assert.throws(() => resolveRetainDedupNearThreshold({ retainDedupNearThreshold: 0.2 }), /retainDedupNearThreshold/);
  assert.throws(() => resolveRetainDedupNearThreshold({ retainDedupNearThreshold: 1.5 }), /retainDedupNearThreshold/);
  assert.throws(() => resolveRetainDedupNearThreshold({ retainDedupNearThreshold: 'abc' }), /retainDedupNearThreshold/);

  // ── 2. 精确匹配语义（无 embedding）──────────────────────────────
  {
    const dir = tmp('kook-retain-dedup-exact-');
    installMock();
    const cfg = loadConfig({ ...baseCfg, retainDedup: 'block' }, dir);
    const seed = await persistNewUnit(cfg, dir, { text: '用户偏好 Vue 框架', factType: 'world', tags: ['#fact'] }, { enrich: false });
    assert.equal(seed.entry.id, 'cap-1');
    // observation 行即使同文也永不去重（raw facts 不可变 + 观察是派生物）
    appendMemory(dir, { id: 'obs-1', msgId: 'obs-1', ts: Date.now(), text: '用户偏好 Vue 框架', kind: 'observation', bank: 'default', factType: 'world', tags: ['#observation'] });
    const checker = createRetainDedupChecker(cfg, dir);
    assert.equal(checker.enabled, true);
    const m1 = await checker.check({ text: '用户偏好 vue 框架', bank: 'default', factType: 'world' });
    assert.equal(m1?.kind, 'exact');
    assert.equal(m1?.entry.id, 'cap-1');
    const m2 = await checker.check({ text: '用户偏好 Vue 框架!', bank: 'default', factType: 'world' });
    assert.equal(m2?.kind, 'exact');
    const m3 = await checker.check({ text: '用户偏好 Vue 框架', bank: 'other', factType: 'world' });
    assert.equal(m3, null);
    const m4 = await checker.check({ text: '用户偏好 Vue 框架', bank: 'default', factType: 'experience' });
    assert.equal(m4, null);
    // 时间守卫：同文不同时间不算重复；一侧缺时间也不算
    const t1 = await persistNewUnit(cfg, dir, { text: '会议定在周三下午三点', factType: 'world', occurredStart: '2026-01-01T00:00:00.000Z', tags: ['#fact'] }, { enrich: false });
    assert.equal(t1.entry.id, 'cap-2');
    checker.adopt(t1.entry);
    const mt1 = await checker.check({ text: '会议定在周三下午三点', bank: 'default', factType: 'world', occurredStart: '2026-01-01T00:00:00.000Z' });
    assert.equal(mt1?.kind, 'exact');
    assert.equal(mt1?.entry.id, 'cap-2');
    const mt2 = await checker.check({ text: '会议定在周三下午三点', bank: 'default', factType: 'world', occurredStart: '2026-06-01T00:00:00.000Z' });
    assert.equal(mt2, null);
    const mt3 = await checker.check({ text: '会议定在周三下午三点', bank: 'default', factType: 'world' });
    assert.equal(mt3, null);
    // adopt：批内已写入的单元立即可被后续单元匹配到
    const fresh = { text: '批内新写入的事实内容', bank: 'default', factType: 'world' };
    assert.equal(await checker.check(fresh), null);
    checker.adopt({ id: 'cap-3', msgId: 'cap-3', text: '批内新写入的事实内容', bank: 'default', factType: 'world', kind: 'memory' });
    const ma = await checker.check(fresh);
    assert.equal(ma?.entry.id, 'cap-3');
  }

  // ── 3. 近似匹配（mock embedding，手工向量）─────────────────────
  {
    const dir = tmp('kook-retain-dedup-near-');
    const mock = installMock();
    const cfg = loadConfig({ ...baseCfg, ...embedCfg, retainDedup: 'block', retainDedupNearThreshold: 0.9 }, dir);
    const seed = await persistNewUnit(cfg, dir, { text: '项目里程碑甲已经在上周确认完成', factType: 'world', tags: ['#fact'] }, { enrich: false });
    assert.equal(seed.entry.id, 'cap-1');
    const checker = createRetainDedupChecker(cfg, dir);
    const near = await checker.check({ text: '项目里程碑乙已经在上周确认完成', bank: 'default', factType: 'world' });
    assert.equal(near?.kind, 'near');
    assert.ok(near.score > 0.98 && near.score <= 1, `near score 应≈0.99，实际 ${near?.score}`);
    const unrelated = await checker.check({ text: '今天的天气很好适合出门散步', bank: 'default', factType: 'world' });
    assert.equal(unrelated, null);
    // 边界：cos=0.8 低于阈值 0.9 → 不拦
    const boundary = await checker.check({ text: '项目里程碑丙已经在上周确认完成', bank: 'default', factType: 'world' });
    assert.equal(boundary, null);
    // 阈值降到 0.5 → 同一条命中
    const checkerLow = createRetainDedupChecker(loadConfig({ ...baseCfg, ...embedCfg, retainDedup: 'block', retainDedupNearThreshold: 0.5 }, dir), dir);
    const boundaryLow = await checkerLow.check({ text: '项目里程碑丙已经在上周确认完成', bank: 'default', factType: 'world' });
    assert.equal(boundaryLow?.kind, 'near');
    assert.ok(boundaryLow.score > 0.75 && boundaryLow.score < 0.85, `boundary score 应≈0.8，实际 ${boundaryLow?.score}`);
    // 精确优先于近似
    const exactFirst = await checker.check({ text: '项目里程碑甲已经在上周确认完成', bank: 'default', factType: 'world' });
    assert.equal(exactFirst?.kind, 'exact');
    assert.equal(exactFirst?.score, null);
    assert.ok(mock.embedCalls > 0);
  }

  // ── 4. embedding 故障 fail-open：近似放弃、精确保留、diag 记录 ──
  {
    const dir = tmp('kook-retain-dedup-failopen-');
    installMock({ failEmbeddings: true });
    const cfg = loadConfig({ ...baseCfg, ...embedCfg, retainDedup: 'block' }, dir);
    await persistNewUnit(cfg, dir, { text: '项目里程碑甲已经在上周确认完成', factType: 'world', tags: ['#fact'] }, { enrich: false });
    const checker = createRetainDedupChecker(cfg, dir);
    const near = await checker.check({ text: '项目里程碑乙已经在上周确认完成', bank: 'default', factType: 'world' });
    assert.equal(near, null);
    const exact = await checker.check({ text: '项目里程碑甲已经在上周确认完成', bank: 'default', factType: 'world' });
    assert.equal(exact?.kind, 'exact');
    const diagLines = readDiag(dir);
    assert.ok(diagLines.some(l => l.event === 'retain_dedup_near_error'), '近似匹配失败必须写 diag');
  }

  // ── 5. 未配置 embedding：跳过近似、不发请求 ─────────────────────
  {
    const dir = tmp('kook-retain-dedup-noembed-');
    const mock = installMock();
    const cfg = loadConfig({ ...baseCfg, retainDedup: 'block' }, dir);
    await persistNewUnit(cfg, dir, { text: '项目里程碑甲已经在上周确认完成', factType: 'world', tags: ['#fact'] }, { enrich: false });
    const checker = createRetainDedupChecker(cfg, dir);
    const near = await checker.check({ text: '项目里程碑乙已经在上周确认完成', bank: 'default', factType: 'world' });
    assert.equal(near, null);
    assert.equal(mock.embedCalls, 0);
  }

  // ── 6. retainDocument 集成：off 默认 / block / reinforce / 不相关 / 时间守卫 ──
  {
    const dirOff = tmp('kook-retain-dedup-off-');
    const mockOff = installMock();
    const cfgOff = loadConfig({ ...baseCfg }, dirOff);
    const r1 = await retainDocument(cfgOff, dirOff, { text: '用户偏好 Vue 框架', documentId: 'doc-a' });
    assert.equal(r1.count, 1);
    assert.deepEqual(r1.duplicates, []);
    const r2 = await retainDocument(cfgOff, dirOff, { text: '用户偏好 vue 框架', documentId: 'doc-b' });
    assert.equal(r2.count, 1);
    assert.deepEqual(r2.duplicates, []);
    assert.equal(mockOff.created.length, 2);
  }
  {
    const dirB = tmp('kook-retain-dedup-block-');
    const mockB = installMock();
    const cfgB = loadConfig({ ...baseCfg, retainDedup: 'block' }, dirB);
    const b1 = await retainDocument(cfgB, dirB, { text: '用户偏好 Vue 框架', documentId: 'doc-a' });
    assert.equal(b1.count, 1);
    const b2 = await retainDocument(cfgB, dirB, { text: '用户偏好 vue 框架', documentId: 'doc-b' });
    assert.equal(b2.ok, true);
    assert.equal(b2.count, 0);
    assert.deepEqual(b2.ids, []);
    assert.equal(b2.duplicates.length, 1);
    assert.equal(b2.duplicates[0].action, 'skipped');
    assert.equal(b2.duplicates[0].match, 'exact');
    assert.equal(b2.duplicates[0].matchedId, b1.ids[0]);
    assert.equal(mockB.created.length, 1);
    assert.ok(b2.notes.join('\n').includes('retainDedup=block'));
    assert.ok(b2.notes.join('\n').includes('kook_edit'));
    const dedupDiag = readDiag(dirB).find(l => l.event === 'retain_dedup');
    assert.equal(dedupDiag.mode, 'block');
    assert.equal(dedupDiag.skipped, 1);
    assert.equal(dedupDiag.marked, 0);
    // 不相关事实不受影响
    const b3 = await retainDocument(cfgB, dirB, { text: '今天讨论了季度预算分配方案', documentId: 'doc-c' });
    assert.equal(b3.count, 1);
    assert.deepEqual(b3.duplicates, []);
    assert.equal(mockB.created.length, 2);
  }
  {
    const dirR = tmp('kook-retain-dedup-reinforce-');
    installMock();
    const cfgR = loadConfig({ ...baseCfg, retainDedup: 'reinforce' }, dirR);
    const rA = await retainDocument(cfgR, dirR, { text: '用户偏好 Vue 框架', documentId: 'doc-a' });
    const rB = await retainDocument(cfgR, dirR, { text: '用户偏好 Vue 框架', documentId: 'doc-b' });
    assert.equal(rB.count, 1);
    assert.equal(rB.duplicates[0].action, 'marked');
    assert.equal(rB.duplicates[0].match, 'exact');
    assert.equal(rB.duplicates[0].matchedId, rA.ids[0]);
    const rows = readMemory(dirR);
    const first = rows.find(e => e.msgId === rA.ids[0]);
    const second = rows.find(e => e.msgId === rB.ids[0]);
    assert.equal(first.metadata?.duplicateOf, undefined);
    assert.equal(second.metadata.duplicateOf, rA.ids[0]);
    assert.equal(second.metadata.duplicateMatch, 'exact');
  }
  {
    const dirT = tmp('kook-retain-dedup-timeguard-');
    installMock();
    const cfgT = loadConfig({ ...baseCfg, retainDedup: 'block' }, dirT);
    const t1 = await retainDocument(cfgT, dirT, { text: '会议定在周三下午三点', documentId: 'doc-a', occurredStart: '2026-01-01T00:00:00.000Z' });
    assert.equal(t1.count, 1);
    const t2 = await retainDocument(cfgT, dirT, { text: '会议定在周三下午三点', documentId: 'doc-b', occurredStart: '2026-06-01T00:00:00.000Z' });
    assert.equal(t2.count, 1);
    assert.equal(t2.duplicates.length, 0);
  }

  // ── 7. 批内重复（LLM 一次返回两条相同事实；手动路径不跑 filterAutoCaptureUnits）──
  {
    const dirBatch = tmp('kook-retain-dedup-batch-');
    const mockBatch = installMock({ llmFacts: [
      { text: '同一批次抽取出的重复事实内容', factType: 'world' },
      { text: '同一批次抽取出的重复事实内容', factType: 'world' },
    ] });
    const cfgBatch = loadConfig({ ...baseCfg, ...llmCfg, retainDedup: 'block' }, dirBatch);
    const r = await retainDocument(cfgBatch, dirBatch, { text: '今天讨论了项目排期问题', documentId: 'doc-batch' });
    assert.equal(r.count, 1);
    assert.equal(r.duplicates.length, 1);
    assert.equal(r.duplicates[0].matchedId, r.ids[0]);
    assert.equal(mockBatch.created.length, 1);
  }
  {
    const dirBatchR = tmp('kook-retain-dedup-batch-reinforce-');
    installMock({ llmFacts: [
      { text: '同一批次抽取出的重复事实内容', factType: 'world' },
      { text: '同一批次抽取出的重复事实内容', factType: 'world' },
    ] });
    const cfgBatchR = loadConfig({ ...baseCfg, ...llmCfg, retainDedup: 'reinforce' }, dirBatchR);
    const r = await retainDocument(cfgBatchR, dirBatchR, { text: '今天讨论了项目排期问题', documentId: 'doc-batch' });
    assert.equal(r.count, 2);
    assert.equal(r.duplicates[0].action, 'marked');
    const rows = readMemory(dirBatchR).filter(e => e.kind === 'memory');
    const second = rows.find(e => e.msgId === r.ids[1]);
    assert.equal(second.metadata.duplicateOf, r.ids[0]);
  }

  // ── 8. 自动抓取路径：跨文档重复被 block，quality 计数 ────────────
  {
    const dirAuto = tmp('kook-retain-dedup-auto-');
    const mockAuto = installMock({ llmFacts: [{ text: '自动抓取的重复事实内容', factType: 'world' }] });
    const cfgAuto = loadConfig({ ...baseCfg, ...llmCfg, retainDedup: 'block' }, dirAuto);
    const a1 = await retainDocument(cfgAuto, dirAuto, { text: '第一轮对话内容甲', documentId: 'doc-a1', autoCaptureFallback: true });
    assert.equal(a1.count, 1);
    assert.equal(a1.quality.crossDocumentDuplicates, undefined);
    const a2 = await retainDocument(cfgAuto, dirAuto, { text: '第二轮对话内容乙', documentId: 'doc-a2', autoCaptureFallback: true });
    assert.equal(a2.count, 0);
    assert.equal(a2.duplicates[0].match, 'exact');
    assert.equal(a2.quality.crossDocumentDuplicates, 1);
    assert.equal(mockAuto.created.length, 1);
  }

  // ── 9. 无效配置 fail-fast：在任何 KOOK 写入之前报错 ──────────────
  {
    const dirBad = tmp('kook-retain-dedup-badcfg-');
    const mockBad = installMock();
    const cfgBad = loadConfig({ ...baseCfg, retainDedup: 'bogus' }, dirBad);
    await assert.rejects(() => retainDocument(cfgBad, dirBad, { text: '任意内容', documentId: 'doc-x' }), /未知 retainDedup/);
    assert.equal(mockBad.created.length, 0);
    const cfgBadT = loadConfig({ ...baseCfg, retainDedup: 'block', retainDedupNearThreshold: 0.2 }, dirBad);
    await assert.rejects(() => retainDocument(cfgBadT, dirBad, { text: '任意内容', documentId: 'doc-y' }), /retainDedupNearThreshold/);
    assert.equal(mockBad.created.length, 0);
  }

  // ── 10. 工具边界：description、execute、系统策略文本 ─────────────
  {
    const dirTool = tmp('kook-retain-dedup-tool-');
    installMock();
    const config = { ...baseCfg, dataDir: dirTool, retainDedup: 'block' };
    const tools = __internals.buildTools(config);
    const retainTool = tools.find(t => t.name === 'kook_retain');
    assert.ok(retainTool.description.includes('retainDedup'));
    await retainDocument(loadConfig(config, dirTool), dirTool, { text: '工具边界测试事实', documentId: 'doc-tool' });
    const r = await retainTool.execute({ text: '工具边界测试事实', documentId: 'doc-tool2' });
    assert.equal(r.count, 0);
    assert.equal(r.duplicates[0].action, 'skipped');
    let policySection = null;
    const ctx = {
      inject: (names, cb) => {
        if (names.join() === 'tools') cb({ tools: { register: () => {} } });
        else if (names.join() === 'systemPrompt') cb({ systemPrompt: { section: s => { policySection = s; return () => {}; } } });
      },
      on: () => {},
      logger: { info() {}, warn() {} },
    };
    apply(ctx, config);
    assert.ok(policySection?.text?.includes('retainDedup=block'));
    let policyOff = null;
    const ctxOff = {
      inject: (names, cb) => {
        if (names.join() === 'tools') cb({ tools: { register: () => {} } });
        else if (names.join() === 'systemPrompt') cb({ systemPrompt: { section: s => { policyOff = s; return () => {}; } } });
      },
      on: () => {},
      logger: { info() {}, warn() {} },
    };
    apply(ctxOff, { ...baseCfg, dataDir: dirTool });
    assert.ok(policyOff?.text && !policyOff.text.includes('retainDedup'));
  }

  // ── 11. 与整合证据链的交互 ──────────────────────────────────────
  {
    // block 之后：observation 只引用存活的 raw fact，proofCount=1
    const dirC = tmp('kook-retain-dedup-consol-');
    installMock();
    const cfgC = loadConfig({ ...baseCfg, retainDedup: 'block' }, dirC);
    const c1 = await retainDocument(cfgC, dirC, { text: '用户偏好 Vue 框架', documentId: 'doc-a' });
    await retainDocument(cfgC, dirC, { text: '用户偏好 vue 框架', documentId: 'doc-b' });
    const toolsC = createAdvancedTools(cfgC, dirC);
    await toolsC.find(t => t.name === 'kook_consolidate').execute({ bank: 'default' });
    const obsRows = readMemory(dirC).filter(e => e.kind === 'observation');
    assert.equal(obsRows.length, 1);
    assert.deepEqual(obsRows[0].sourceMemoryIds, [c1.ids[0]]);
    assert.equal(obsRows[0].proofCount, 1);
  }
  {
    // reinforce 之后：证据链并集包含两条 raw fact，raw 本身不被整合改写
    const dirCR = tmp('kook-retain-dedup-consol-reinforce-');
    installMock();
    const cfgCR = loadConfig({ ...baseCfg, retainDedup: 'reinforce' }, dirCR);
    const f1 = await retainDocument(cfgCR, dirCR, { text: '用户偏好 Vue 框架', documentId: 'doc-a' });
    const f2 = await retainDocument(cfgCR, dirCR, { text: '用户偏好 Vue 框架', documentId: 'doc-b' });
    const toolsR = createAdvancedTools(cfgCR, dirCR);
    await toolsR.find(t => t.name === 'kook_consolidate').execute({ bank: 'default' });
    const rowsR = readMemory(dirCR);
    const memRows = rowsR.filter(e => e.kind === 'memory');
    const obsR = rowsR.filter(e => e.kind === 'observation');
    assert.equal(memRows.length, 2);
    assert.ok(obsR.length >= 1);
    const union = new Set(obsR.flatMap(o => o.sourceMemoryIds || []));
    assert.ok(union.has(f1.ids[0]), 'observation 证据链必须包含首条 raw fact');
    assert.ok(union.has(f2.ids[0]), 'observation 证据链必须包含被标记的重复 fact');
    const raw1 = memRows.find(e => e.msgId === f1.ids[0]);
    const raw2 = memRows.find(e => e.msgId === f2.ids[0]);
    assert.equal(raw1.metadata?.duplicateOf, undefined);
    assert.equal(raw2.metadata.duplicateOf, f1.ids[0]);
  }
  {
    // reconcileObservation 直测：多证据合并 proofCount；引用未知 id 必须拒绝
    const facts = [
      { id: 'f1', msgId: 'f1', text: '事实一', kind: 'memory', ts: 1 },
      { id: 'f2', msgId: 'f2', text: '事实二', kind: 'memory', ts: 2 },
    ];
    const merged = reconcileObservation({
      observation: null, facts,
      decision: { action: 'create', text: '两条事实的共同观察', sourceMemoryIds: ['f1', 'f2'] },
      now: Date.now(),
    });
    assert.equal(merged.observation.proofCount, 2);
    assert.deepEqual(merged.observation.sourceMemoryIds, ['f1', 'f2']);
    assert.throws(() => reconcileObservation({
      observation: null, facts,
      decision: { action: 'create', text: 'x', sourceMemoryIds: ['f1', 'f9'] },
      now: Date.now(),
    }), /观察引用了未输入的 fact id/);
  }

  console.log('✓ retain-dedup: 配置三态、精确/近似匹配、fail-open、批内与跨文档拦截、工具边界、整合证据链交互');
} finally {
  globalThis.fetch = realFetch;
  for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 已清理 */ } }
}
