import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appendMemory, channelList, formatUnitMessage, kook, loadConfig, parseMemoryMessage, readMemory,
  rebuildCache, resolveKey, writeMemory, writeState, KOOK_UNIT_MESSAGE_LIMIT,
} from '../lib/core.js';
import { __internals } from '../lib/index.js';
import { createMcpHandler } from '../lib/mcp.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-integrity-'));
const index = path.join(dir, 'index.jsonl');
const config = path.join(dir, 'config.json');
const snapshot = () => fs.readFileSync(index, 'utf8');
const original = { ...kook };
const oldChannel = process.env.KOOK_CHANNEL_ID;
const cfg = { dataDir: dir, key: '22'.repeat(32) };
const messages = new Map();
const calls = [];
let seq = 0;
const save = (content, id = String(++seq)) => {
  messages.set(id, { id, content, create_at: Date.now(), target_id: 'main' });
  return { msg_id: id, msg_timestamp: Date.now() };
};
const list = async (_cfg, channel) => {
  calls.push(channel);
  return { items: [...messages.values()] };
};
Object.assign(kook, {
  list, view: async (_cfg, id) => messages.get(id),
  me: async () => ({ username: 'mock' }),
  send: async (_cfg, _ch, content) => save(content),
  edit: async (_cfg, id, content) => save(content, id),
  del: async (_cfg, id) => messages.delete(id),
  pin: async () => { throw new Error('不应置顶'); },
});

try {
  fs.writeFileSync(config, '{"broken":');
  assert.throws(() => loadConfig({}, dir), /config.json/);
  assert.equal(fs.readFileSync(config, 'utf8'), '{"broken":');
  fs.unlinkSync(config);
  writeMemory(dir, [{ text: '旧索引', id: 'cached' }]);
  assert.equal(loadConfig({}, dir).key, undefined);
  assert.equal(fs.existsSync(config), false);
  assert.throws(() => resolveKey({ key: cfg.key + 'ZZ' }), /64/);
  assert.throws(() => resolveKey(loadConfig({ passphrase: 'demo' }, dir)), /kdfSalt/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(index).mode & 0o777, 0o600);
  const key = resolveKey(cfg);
  const header = formatUnitMessage({ text: '验证主库历史', tags: ['#verified'] }, key);
  assert.deepEqual(parseMemoryMessage(header.replace('#verified', '#other'), key).tags, ['#verified']);
  assert.throws(() => formatUnitMessage({ text: '记录', tags: ['sk-' + 'a'.repeat(30)] }, key), /拦截/);
  console.log('✓ 配置损坏与缺钥保护，索引权限和结构化标签');

  process.env.KOOK_CHANNEL_ID = 'main';
  const old = snapshot();
  save(header);
  const preview = await rebuildCache(cfg, dir, { dryRun: true });
  assert.equal(preview.committed, false);
  assert.equal(preview.imported, 1);
  assert.deepEqual(calls, ['main', 'main']);
  assert.equal(snapshot(), old);
  assert.equal(fs.existsSync(path.join(dir, 'state.json')), false);
  delete process.env.KOOK_CHANNEL_ID;
  writeState(dir, { channelId: 'main' });
  assert.deepEqual(channelList({ channels: { memory: 'main', exp: 'exp' } }), ['main', 'exp']);
  assert.throws(() => channelList({ channelId: 'main', channels: { memory: 'other' } }), /统一配置/);
  const bad = { ...cfg, key: '55'.repeat(32) };
  assert.equal((await rebuildCache(bad, dir, { dryRun: true })).failed, 1);
  await assert.rejects(rebuildCache(bad, dir), /解密/);
  save('kmb1:invalid', 'bad');
  await assert.rejects(rebuildCache(cfg, dir), /解密/);
  messages.delete('bad');
  for (const response of [{}, { items: [] }, { items: [{}] }]) {
    kook.list = async () => response;
    await assert.rejects(rebuildCache(cfg, dir), /旧缓存未改动/);
    assert.equal(snapshot(), old);
  }
  kook.list = async () => {
    appendMemory(dir, { text: '并发追加', id: 'concurrent' });
    return list(cfg, 'main');
  };
  await assert.rejects(rebuildCache(cfg, dir), /缓存已改变/);
  assert.equal(readMemory(dir).length, 2);
  kook.list = list;
  assert.equal((await rebuildCache(cfg, dir)).committed, true);
  assert.equal(calls.at(-1), 'main');
  console.log('✓ 环境变量及自动发现频道，预检无写入，错误密钥、部分成功、意外空库、异常分页与并发追加保护');

  const defs = Object.fromEntries(__internals.buildTools(cfg).map(t => [t.name, t]));
  const run = (name, args) => defs['kook_' + name].execute(args);
  fs.unlinkSync(index);
  const retained = await run('retain', { text: '验证追加内容', mode: 'chunks' });
  const result = await run('recall', { limit: 1 });
  assert.equal(result.count, 1);
  assert.equal(result.entries, 2);
  assert.equal((await run('status')).counts.memory, 2);
  await assert.rejects(run('forget', { query: '验证' }), /多条/);
  const foreign = await run('retain', { bank: 'project', text: '其他项目', mode: 'chunks' });
  await assert.rejects(run('forget', { query: '其他项目' }), /没有命中/);
  await assert.rejects(run('edit', { msgId: foreign.id, text: '改动' }), /bank/);
  await assert.rejects(run('pin', { msgId: foreign.id }), /bank/);
  await assert.rejects(run('forget', { id: foreign.id }), /找不到/);
  assert.ok(messages.has(foreign.id));
  await run('forget', { bank: 'project', id: foreign.id });
  assert.ok(!messages.has(foreign.id));
  const duplicate = await run('retain', { text: '验证追加内容', mode: 'chunks' });
  const stats = await run('consolidate', { factIds: [retained.id, duplicate.id] });
  assert.equal(stats.created, 1);
  assert.equal(stats.updated, 1);
  const obs = () => run('recall', { factTypes: ['observation'] });
  assert.equal((await obs()).hits[0].proofCount, 2);
  await run('edit', { id: retained.id, text: '更正后的内容' });
  await run('rebuild');
  assert.equal((await obs()).count, 0);
  await run('consolidate');
  assert.ok((await obs()).hits.some(h => h.text === '更正后的内容'));
  await run('forget', { id: retained.id });
  assert.ok(!(await obs()).hits.some(h => h.text === '更正后的内容'));
  for (const bank of ['team', 'default']) await run('mental_model', { action: 'create', modelId: 'same', sourceQuery: '项目', bank });
  await run('mental_model', { action: 'delete', bank: 'team', modelId: 'same' });
  assert.equal((await run('mental_model', { action: 'list' })).models.length, 1);
  const model = { action: 'create', modelId: 'schedule', sourceQuery: '项目' };
  await assert.rejects(run('mental_model', { ...model, schedule: { refresh_cron: '80 * * * *' } }), /cron/);
  const schedule = { refresh_cron: '0 */2 * * *', min_refresh_interval_seconds: 120 };
  await run('mental_model', { ...model, schedule });
  await run('rebuild');
  assert.deepEqual((await run('mental_model', { action: 'list' })).models.find(m => m.modelId === 'schedule').schedule, schedule);
  console.log('✓ 首写补索引、数量口径、跨库保护、同批证据合并和编辑/遗忘后的失效');

  const long = '中文长段落🌱'.repeat(220);
  const split = await run('retain', { text: long, mode: 'chunks', overlap: 0 });
  assert.ok(split.count > 1);
  assert.equal(split.facts.map(f => f.text).join(''), long);
  assert.ok(split.ids.every(id => messages.get(id).content.length <= KOOK_UNIT_MESSAGE_LIMIT));
  const job = { text: '甲'.repeat(230) + '乙'.repeat(80), mode: 'chunks', chunkSize: 200, documentId: 'retry' };
  const send = kook.send;
  let attempt = 0;
  kook.send = async (...args) => {
    if (++attempt === 2) throw new Error('模拟中断');
    return send(...args);
  };
  await assert.rejects(run('retain', job), /模拟中断/);
  kook.send = send;
  await run('rebuild');
  const resumed = await run('retain', job);
  assert.equal(resumed.reusedIds.length, 1);
  assert.equal(resumed.count, 1);
  assert.equal((await run('retain', job)).count, 0);
  assert.equal(readMemory(dir).filter(row => row.documentId === 'retry').length, 2);
  await run('bank', { action: 'set', bank: 'default', config: { enableObservations: false } });
  assert.equal((await run('consolidate')).mode, 'disabled');
  assert.equal((await obs()).count, 0);
  const rpc = createMcpHandler([{ name: 'failed', execute: async () => ({ ok: false }) }]);
  assert.equal((await rpc({ method: 'tools/call', params: { name: 'failed' } })).result.isError, true);
  assert.equal((await rpc({ method: 'initialize' })).result.serverInfo.version,
    JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url))).version);
  console.log('✓ 中文分块预检、MCP 失败语义和版本');
} finally {
  Object.assign(kook, original);
  if (oldChannel === undefined) delete process.env.KOOK_CHANNEL_ID;
  else process.env.KOOK_CHANNEL_ID = oldChannel;
  fs.rmSync(dir, { recursive: true, force: true });
}
