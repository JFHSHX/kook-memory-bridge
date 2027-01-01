import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { __internals } from '../lib/index.js';
import { createMcpHandler } from '../lib/mcp.js';
import { normalizeUnit } from '../lib/units.js';
import { runtimeQuestion, version } from '../lib/identity.js';
import { searchableEntries } from '../lib/search.js';
import { factStates } from '../lib/fact-state.js';
import { recordRevision } from '../lib/reconcile.js';
import {
  readRecovery,
  readMemory,
  writeMemory,
  parseMemoryMessage,
  cacheExists,
  resolveKey,
  kook,
  rebuildCache,
  appendMemory,
} from '../lib/core.js';
import { createRequire } from 'node:module';
const { createMock } = createRequire(import.meta.url)('../../mock/kook-mock.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-trust-'));
const mock = createMock();
const send = kook.send;
const date = (n) => `2026-02-0${n}T00:00:00Z`;
const fact = (id, text, fields = {}) => ({
  ...normalizeUnit({ text, mentionedAt: date(1), ...fields }),
  id,
  msgId: id,
  ts: Date.parse(date(1)),
});
try {
  const cfg = {
    dataDir: dir,
    key: '45'.repeat(32),
    botToken: 'fake',
    channelId: 'test',
    apiBase: 'http://127.0.0.1:' + (await mock.listen()) + '/api/v3',
    embeddingProvider: 'none',
    queryPlanner: 'off',
  };
  const tools = __internals.buildTools(cfg);
  const rpc = createMcpHandler(tools);
  const run = (name, args) => tools.find((tool) => tool.name === 'kook_' + name).execute(args);
  const status = await run('status', { localOnly: true });
  assert.equal(status.version, (await rpc({ method: 'initialize' })).result.serverInfo.version);
  assert.equal(status.version, version);
  assert.equal(cacheExists(dir), false);
  const ask = (query) => rpc({ method: 'tools/call', params: { name: 'kook_recall', arguments: { query } } });
  assert.equal((await ask('KOOK 版本号')).result.structuredContent.version, version);
  assert.equal(mock.state.calls.length, 0);
  const release = fact('old-release', 'KOOK 记忆库发布 v0.4.1，优化注入。');
  writeMemory(dir, [release]);
  for (const query of [
    'KOOK 版本号',
    '检查 KOOK 记忆库版本和召回能力',
    'kook-memory-bridge version',
    '当前记忆桥版本',
    'KOOK 记忆库现在是 0.4.1 吗？',
    'KOOK 现在是什么版本',
    'current version of kook memory bridge?',
    'KOOK 记忆库目前用的是什么版本？',
    '我刚重启，KOOK 记忆库加载的是哪个版本？',
    '重启之后 KOOK 记忆库是哪个版本？',
    'KOOK 的记忆桥目前使用的版本',
    'KOOK 记忆库重启后加载的版本',
    '本机 KOOK 插件正在跑什么版本？',
    'KOOK MCP 已安装的版本',
    'KOOK Memory Bridge installed version',
    '现在记忆库是哪一个版本？',
    'KOOK 记忆库当前版本和 GitHub 发布版一致吗？',
  ]) {
    const r = (await ask(query)).result;
    assert.equal(r.structuredContent.runtime.version, version, query);
    assert.ok(r.content[0].text.includes(version) && !r.content[0].text.includes('0.4.1'));
    assert.equal((await run('reflect', { question: query })).mode, 'runtime');
    assert.ok((await __internals.buildInjection(dir, query)).includes(version));
  }
  assert.equal(await __internals.buildInjection(dir, 'KOOK 版本号', { autoInject: false }), '');
  assert.equal((await run('recall', { query: 'KOOK 目前版本和发布版一样吗？' })).releaseVerified, false);
  for (const query of [
    'KOOK 客户端版本',
    'KOOK 记忆库 v0.4.1 发布记录',
    'GitHub KOOK 最新版本',
    '项目 Atlas 的版本号',
    'KOOK 记忆库之前的版本',
    'KOOK 记忆库里记录的 Node.js 版本',
    'KOOK 记忆库 v0.4.1 修了哪些问题？',
    '我的其他项目 Atlas 记忆库版本号是多少？',
    'Orion 记忆桥版本',
    '其他项目记忆库目前用的版本',
    'KOOK SDK 使用什么版本？',
    'KOOK 记忆库使用的 Node 版本',
    'KOOK 记忆库最新版本',
    'KOOK 机器人当前的版本？',
    '上次重启 KOOK 是哪个版本',
    'KOOK 版本发布历史',
    'KOOK 客户端版本和 GitHub 一致吗？',
    'KOOK 记忆库 api version',
    'KOOK 记忆桥版本兼容吗',
    '记忆库旧版发布记录',
    '青松记忆库版本号是多少？',
    '我的星辰记忆桥当前的版本',
  ]) {
    assert.equal(runtimeQuestion(query), false, query);
  }
  assert.equal((await run('recall', { query: 'KOOK 版本号', view: 'history' })).hits[0].id, release.id);
  assert.equal((await run('recall', { query: 'KOOK v0.4.1 发布记录' })).count, 1);
  console.log('✓ MCP 版本与运行进程一致，历史发布不冒充安装版本，断网及无缓存也可查');

  const value = (id, n, extra = {}) =>
    fact(id, '银杉使用 ' + id, {
      retrieval: { stateKey: 'Atlas/Database', validFrom: date(n), ...extra },
    });
  const old = value('old', 1),
    newer = value('new', 2, { validUntil: date(4) }),
    future = value('future', 6);
  const rows = [old, newer, future, { ...value('foreign', 3), bank: 'other' }];
  const ids = (list, args) => searchableEntries(list, args).map((item) => item.id);
  assert.deepEqual(ids(rows, { asOf: date(1) }), ['old']);
  assert.deepEqual(ids(rows, { asOf: date(2) }), ['new']);
  const ended = value('ended', 2, { status: 'ended', validUntil: date(4) });
  assert.deepEqual(ids([old, ended], { asOf: date(3) }), ['ended']);
  assert.deepEqual(ids([old, ended], { asOf: date(4) }), []);
  assert.deepEqual(ids(rows, { asOf: date(4) }), [], '过期不能复活旧值');
  assert.deepEqual(ids(rows, { asOf: date(6) }), ['future']);
  assert.deepEqual(ids(rows, { view: 'history' }), ['old', 'new', 'future']);
  const duplicate = value('other', 2);
  assert.deepEqual(ids([...rows, duplicate], { asOf: date(2) }), []);
  assert.equal(factStates([...rows, duplicate], Date.parse(date(2))).get('new'), 'conflict');
  assert.deepEqual(ids([old, { ...newer, tags: ['#new'] }], { query: '#fact', asOf: date(3) }), []);
  const obs = fact('obs', '银杉使用 old', { factType: 'observation', sourceMemoryIds: ['old'] });
  const orphan = fact('unknown', '银杉使用 deleted', { factType: 'observation' });
  const manual = fact('user', '观察到月亮', {
    factType: 'observation',
    metadata: { observationOrigin: 'manual' },
  });
  assert.deepEqual(ids([old, newer, obs, orphan, manual], { injection: true, now: Date.parse(date(3)) }), [
    'new',
    'user',
  ]);
  assert.ok(ids([old, newer, obs, orphan], { view: 'history' }).includes('unknown'));
  writeMemory(dir, rows);
  assert.deepEqual(
    (await run('recall', { asOf: date(2) })).hits.map((r) => r.id),
    ['new'],
  );
  await assert.rejects(run('recall', { asOf: '2026-02-02' }), /asOf/);
  await assert.rejects(
    run('retain', { text: 'UTC', retrieval: { validUntil: date(1), validFrom: date(3) } }),
    /validUntil/,
  );
  console.log('✓ 生效边界、跨库、互相矛盾的状态、过期不回退、失效观察与人工观察');

  // Reproduce the old race: pause bank.set during the remote request while retain commits.
  writeMemory(dir, []);
  let resume, signal;
  const pending = new Promise((r) => {
      resume = r;
    }),
    waiting = new Promise((r) => {
      signal = r;
    });
  kook.send = async (config, ch, wire) => {
    if (parseMemoryMessage(wire, resolveKey(cfg)).unit.kind === 'bank_config') {
      signal();
      await pending;
    }
    return send(config, ch, wire);
  };
  const set = run('bank', { action: 'set', config: { retainMission: 'require evidence' } });
  await waiting;
  const saved = await run('retain', {
    text: '银杉使用 SQLite',
    privateTags: ['#project/银杉'],
    retrieval: { stateKey: 'atlas/database', validFrom: date(1), keywords: ['sqlite'] },
  });
  resume();
  await set;
  kook.send = send;
  assert.deepEqual(
    readMemory(dir)
      .map((e) => e.kind)
      .sort(),
    ['bank_config', 'memory'],
  );
  assert.equal((await rebuildCache(cfg, dir, { dryRun: true })).diff.unchanged, 2);
  console.log('✓ 在途库设置保存与记忆写入交错后，两行都能立即读取');

  const original = await run('rebuild', { dryRun: true });
  const rev = recordRevision(readMemory(dir).find((r) => r.id === saved.id));
  // Both clients have the same snapshot. A second read must wait for the first
  // remote update and its local commit, even when it addresses the message by msgId.
  const otherTools = __internals.buildTools(cfg);
  const other = (name, args) => otherTools.find((t) => t.name === 'kook_' + name).execute(args);
  const attempts = await Promise.allSettled([
    run('edit', { id: saved.id, expectedRevision: rev, tags: ['#new'] }),
    other('edit', { msgId: saved.id, expectedRevision: rev, text: '覆盖更新' }),
    other('forget', { msgId: saved.id, expectedRevision: rev }),
  ]);
  assert.equal(attempts[0].value?.index_updated, true);
  for (const attempt of attempts.slice(1)) {
    assert.equal(attempt.status, 'rejected');
    assert.match(attempt.reason.message, /已变化/);
  }
  const retagged = readMemory(dir).find((r) => r.id === saved.id);
  assert.deepEqual(retagged.tags, ['#new']);
  assert.deepEqual(retagged.privateTags, ['#project/银杉']);
  assert.deepEqual(retagged.retrieval.keywords, ['sqlite']);
  await assert.rejects(run('forget', { id: saved.id, expectedRevision: rev }), /已变化/);
  await Promise.all([
    run('edit', { id: saved.id, text: '银杉使用 PostgreSQL' }),
    other('edit', { msgId: saved.id, tags: ['#merged'] }),
  ]);
  const merged = readMemory(dir).find((r) => r.id === saved.id);
  assert.equal(merged.text, '银杉使用 PostgreSQL');
  assert.deepEqual(merged.tags, ['#merged']);
  assert.equal((await run('rebuild', { dryRun: true })).diff.unchanged, 2);
  assert.equal(
    fs.readdirSync(dir).some((file) => file.startsWith('message-')),
    false,
  );
  console.log('✓ 同一记忆的并发编辑与删除拒绝过期版本，未指定版本时保留独立字段');
  assert.equal(readMemory(dir).find((r) => r.id === saved.id).retrieval.stateKey, 'atlas/database');
  await assert.rejects(run('rebuild', { expectedPreview: original.previewId }), /重新预检/);
  const edited = readMemory(dir);
  writeMemory(
    dir,
    edited.map((r) => (r.kind === 'memory' ? { ...r, text: 'outdated' } : r)),
  );
  const delta = await run('rebuild', { dryRun: true });
  assert.equal(delta.diff.updated.count, 1);
  assert.equal(delta.diff.local, delta.diff.remote);
  assert.equal(JSON.stringify(delta).includes('outdated'), false);
  await send(cfg, 'test', '非记忆消息');
  await assert.rejects(run('rebuild', { expectedPreview: delta.previewId }), /重新预检/);
  const plan = await run('rebuild', { dryRun: true });
  const result = await run('rebuild', { expectedPreview: plan.previewId });
  assert.ok(readRecovery(dir, resolveKey(cfg), result.backup).data.index.includes('outdated'));
  assert.equal((await run('rebuild', { dryRun: true })).diff.unchanged, 2);
  const deletion = await run('forget', { id: saved.id, backup: true });
  assert.equal(readRecovery(dir, resolveKey(cfg), deletion.backup).data.text, '银杉使用 PostgreSQL');
  assert.equal(readMemory(dir).length, 1);
  const observation = await run('retain', {
    text: '银杉记录可回查',
    mode: 'verbatim',
    factType: 'observation',
  });
  const observationRow = () => readMemory(dir).find((row) => row.id === observation.id);
  assert.equal(observationRow().metadata.observationOrigin, 'manual');
  await run('edit', { id: observation.id, reviewObservation: false });
  assert.equal(factStates([observationRow()]).get(observation.id), 'unverified');
  await run('edit', { id: observation.id, reviewObservation: true });
  assert.equal(observationRow().metadata.observationOrigin, 'reviewed');
  await run('edit', { id: observation.id, text: '银杉记录已更新' });
  assert.equal(factStates([observationRow()]).get(observation.id), 'unverified');
  assert.throws(() => readRecovery(dir, resolveKey(cfg), '../invalid'), /无效/);
  fs.chmodSync(path.join(dir, 'index.jsonl'), 0o644);
  appendMemory(dir, fact('demo', 'test'));
  if (process.platform !== 'win32')
    assert.equal(fs.statSync(path.join(dir, 'index.jsonl')).mode & 0o777, 0o600);
  console.log('✓ 等量更新、预检变化保护、加密备份和本地文件权限');
} finally {
  kook.send = send;
  await mock.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
