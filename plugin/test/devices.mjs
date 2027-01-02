import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { __internals } from '../lib/index.js';
import { createHttpServer } from '../lib/http-server.js';
import { createMock } from '../../mock/kook-mock.js';
import { readMemory, writeMemory, rebuildCache } from '../lib/core.js';
import { deviceRows, deviceIdentity, localContext } from '../lib/devices.js';
import { factStates } from '../lib/fact-state.js';
import { modelPlan } from '../lib/model-plan.js';
import { createMentalModel, isMentalModelStale } from '../lib/mental-models.js';
import { normalizeUnit } from '../lib/units.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-device-'));
const previous = process.env.XDG_STATE_HOME;
const oldAlias = process.env.KOOK_DEVICE_NAME;
delete process.env.KOOK_DEVICE_NAME;
const mock = createMock();
const dir = path.join(root, 'writer');
const choose = (id) => {
  process.env.XDG_STATE_HOME = path.join(root, id);
};
const row = (id, text, extras = {}) => ({ ...normalizeUnit({ text, ...extras }), id, msgId: id, ts: 10 });
let service;
try {
  choose('device-a');
  const cfg = {
    dataDir: dir,
    deviceName: 'writer',
    botToken: 'fake',
    channelId: 'test',
    key: randomBytes(32).toString('hex'),
    apiBase: 'http://127.0.0.1:' + (await mock.listen()) + '/api/v3',
    queryPlanner: 'off',
    embeddingProvider: 'none',
    retainDedup: 'block',
  };
  const tools = __internals.buildTools(cfg);
  writeMemory(dir, []);
  const token = randomBytes(32).toString('hex');
  service = createHttpServer({ tools, workspace: { dir, cfg }, authToken: token, port: 0 });
  const { url } = await service.start();
  const client = (name) => {
    const defs = __internals.buildClientTools({
      dataDir: path.join(root, 'clients', name),
      deviceName: name,
      bridgeURL: url,
      bridgeToken: token,
    });
    return (kind, args = {}) => defs.find((t) => t.name === 'kook_' + kind).execute(args);
  };
  const a = client('图形工作站'),
    b = client('笔记本');
  assert.equal((await a('status', { localOnly: true })).device.initialized, false);
  const task = {
    mode: 'verbatim',
    text: '北极星源码工作目录为 /home/dev/atlas ，在本机开发。',
    tags: ['#atlas'],
  };
  const x = await a('retain', { ...task, metadata: { sourceDeviceName: 'forged', deviceScope: 'shared' } });
  const architecture = await a('retain', {
    mode: 'verbatim',
    text: '团队统一使用简体中文撰写北极星文档。',
    tags: ['#atlas'],
  });
  const local = readMemory(dir).find((r) => r.id === x.id);
  assert.equal(local.metadata.sourceDeviceName, '图形工作站');
  assert.equal(local.metadata.deviceScope, 'device');
  assert.equal(local.text, task.text);
  assert.ok(!mock.state.messages.get(x.id).content.includes('图形工作站'));
  assert.ok(!mock.state.messages.get(x.id).content.includes(local.metadata.sourceDevice));
  if (process.platform !== 'win32')
    assert.equal(
      fs.statSync(path.join(process.env.XDG_STATE_HOME, 'kook-memory-bridge', 'device.id')).mode & 0o777,
      0o600,
    );
  const query = '北极星源码工作目录';
  const preview = await a('recall', { query, relevantOnly: true, explain: true });
  assert.equal(preview.hits[0].id, x.id);
  assert.match(preview.preview, /图形工作站/);
  assert.match(preview.preview, /不能证明文件被删除/);
  choose('device-b');
  const remote = await b('recall', { query, relevantOnly: true, explain: true });
  assert.ok(!remote.hits.some((h) => h.id === x.id));
  assert.ok(!remote.preview.includes('/home/dev/atlas'));
  assert.equal(remote.deviceOmitted, 1);
  const shared = (await b('recall')).hits;
  assert.deepEqual(
    shared.map((h) => h.id),
    [architecture.id],
  );
  assert.deepEqual(shared[0].device, { source: '图形工作站', scope: 'shared', relation: 'other' });
  const history = await b('recall', { query, deviceView: 'all' });
  assert.equal(history.hits[0].device.relation, 'other');
  await assert.rejects(b('recall', { query, deviceView: 'all', relevantOnly: true }), /手动/);
  const reflect = await b('reflect', { question: query });
  assert.ok(!reflect.evidence.memories.some((r) => r.id === x.id));
  // Both clients can save the same path independently. Portable facts deduplicate.
  assert.equal((await b('retain', task)).count, 1);
  assert.equal(
    (await b('retain', { mode: 'verbatim', text: '团队统一使用简体中文撰写北极星文档。', tags: ['#atlas'] }))
      .count,
    0,
  );
  const before = readMemory(dir);
  assert.notEqual(before.at(-1).metadata.sourceDevice, local.metadata.sourceDevice);
  await rebuildCache(cfg, dir);
  assert.equal(readMemory(dir).find((r) => r.id === x.id).metadata.sourceDevice, local.metadata.sourceDevice);
  assert.deepEqual(
    (await b('recall', { query })).hits.filter((h) => h.device.scope === 'device').map((h) => h.device.source),
    ['笔记本'],
  );
  assert.equal((await b('consolidate', { factIds: [x.id] })).created, 0);
  const old = row('old', '北极星配置路径是 C:\\work\\atlas。');
  const activeDevice = deviceIdentity({}, dir);
  const visible = await __internals.buildInjectionDetails(dir, '北极星配置路径', cfg, { entries: [old] });
  assert.equal(visible.text, '');
  assert.equal(localContext('缓存后端是本地文件。'), false);
  assert.equal(localContext('源码位于 ~/projects/alpha'), true);
  const related = row('obs', '本周已开始开发。', { kind: 'observation', sourceMemoryIds: [x.id] });
  const summary = row('model', '工作进展。', { kind: 'mental_model', payload: { basedOn: ['obs'] } });
  assert.deepEqual(deviceRows([local, related, summary], activeDevice), []);
  const value = (id, sourceDevice, n) =>
    row(id, id, {
      metadata: { deviceScope: 'device', sourceDevice },
      retrieval: { stateKey: 'atlas/path', validFrom: '2026-05-0' + n + 'T00:00:00Z' },
    });
  const states = factStates(
    [
      value('old', local.metadata.sourceDevice, 1),
      value('new', local.metadata.sourceDevice, 2),
      value('other', activeDevice.id, 3),
    ],
    Date.parse('2026-05-05'),
  );
  assert.equal(states.get('old'), 'superseded');
  assert.equal(states.has('other'), false);
  assert.equal(states.has('new'), false);
  console.log('✓ 双设备经同一个 HTTP 服务写入，不同路径范围、跨设备手动回看、共享去重、重建和派生证据隔离');

  const input = Array.from({ length: 5 }, (_, i) =>
    row('ref-' + i, '雨燕项目规定第' + i + '条', {
      documentId: 'doc-' + i,
      tags: ['#fact', '#雨燕', '#雨燕别名', '#exp', '#auto-capture'],
      privateTags: ['#project/私有主题'],
    }),
  );
  const singleDoc = input.map((r, i) => ({ ...r, id: 'extra' + i, documentId: 'same', tags: ['#单份材料'] }));
  const foreign = input.map((r, i) => ({ ...r, id: 'foreign' + i, bank: 'secret', tags: ['#外部主题'] }));
  const bad = row('bad', '缺少证据的观察', { kind: 'observation' });
  const draft = { ...createMentalModel({ modelId: 'draft', sourceQuery: '近期决定', scope: [] }), id: 'draft' };
  assert.equal(isMentalModelStale(draft, []), true);
  const model = {
    ...draft,
    text: '摘要',
    payload: { ...draft.payload, basedOn: ['bad', 'absent'], lastMemorySeenAt: 100 },
  };
  const many = [...input, ...singleDoc, ...foreign, bad, model, local];
  const plan = modelPlan(many);
  assert.deepEqual(plan.existing[0].reasons, { unverified: 1, missing: 1 });
  assert.equal(plan.summary.ready, 0);
  assert.equal(plan.proposals.length, 1);
  assert.deepEqual(plan.proposals[0].scope, [plan.proposals[0].tag]);
  assert.equal(plan.proposals[0].documents, 5);
  assert.deepEqual(
    modelPlan([...many, { ...draft, id: 'scoped', modelId: 'scoped', scope: ['#雨燕'] }]).proposals,
    [],
  );
  assert.doesNotMatch(JSON.stringify(plan), /单份材料|私有主题|外部主题|缺少证据的观察|工作目录|absent/);
  assert.equal(
    isMentalModelStale({ ...model, payload: { ...model.payload, basedOn: ['ref-0'] } }, [
      { ...input[0], metadata: { editedAt: 101 } },
    ]),
    true,
  );
  const planTool = tools.find((t) => t.name === 'kook_mental_model');
  writeMemory(dir, many);
  const beforePlan = fs.readFileSync(path.join(dir, 'index.jsonl'));
  const calls = mock.state.calls.length;
  assert.deepEqual(await planTool.execute({ action: 'plan' }), plan);
  assert.equal(mock.state.calls.length, calls);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'index.jsonl')), beforePlan);
  const empty = __internals
    .buildTools({ ...cfg, dataDir: path.join(root, 'empty') })
    .find((t) => t.name === 'kook_mental_model');
  await assert.rejects(empty.execute({ action: 'plan' }), /本地索引/);
  assert.equal(mock.state.calls.length, calls);
  console.log('✓ 心智模型离线预览按库隔离，去除重复标签和分块，标出未核实来源，无索引不发起重建');
  const originalFetch = globalThis.fetch;
  const proposal = plan.proposals[0];
  const generated = await planTool.execute({ action: 'create', ...proposal });
  assert.ok(generated.msgId);
  const scoped = readMemory(dir);
  // A machine-specific note with the right tag must not enter the shared summary.
  writeMemory(dir, [...scoped, row('excluded', '本机开发目录在 /home/example。', { tags: proposal.scope })]);
  let prompt;
  try {
    globalThis.fetch = async (url, body) => {
      if (String(url) === 'https://mock.invalid/v1/chat/completions') {
        prompt = JSON.parse(JSON.parse(body.body).messages[1].content);
        return {
          ok: true,
          json: async () => ({ choices: [{ message: { content: '<!-- mm:summary -->\n共享规定 [ref-0]' } }] }),
        };
      }
      return originalFetch(url, body);
    };
    const refresh = __internals
      .buildTools({ ...cfg, llmModel: 'test', llmApiKey: 'fake', llmBaseURL: 'https://mock.invalid/v1' })
      .find((t) => t.name === 'kook_mental_model');
    const updated = await refresh.execute({ action: 'refresh', modelId: proposal.modelId, full: true });
    assert.equal(updated.refreshed, true);
    assert.deepEqual(
      prompt.memories.map((r) => r.id).sort(),
      input.map((r) => r.id),
    );
    assert.deepEqual(
      updated.basedOn.sort(),
      input.map((r) => r.id),
    );
    assert.equal((await planTool.execute({ action: 'get', modelId: proposal.modelId })).stale, false);
    console.log('✓ 采纳候选并模拟刷新，模型只接收同库同标签的共享证据');
  } finally {
    globalThis.fetch = originalFetch;
  }
} finally {
  if (service?.server.listening) await service.stop();
  await mock.close();
  if (previous === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = previous;
  if (oldAlias !== undefined) process.env.KOOK_DEVICE_NAME = oldAlias;
  fs.rmSync(root, { recursive: true, force: true });
}
