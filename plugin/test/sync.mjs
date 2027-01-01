import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { __internals } from '../lib/index.js';
import { createMcpHandler } from '../lib/mcp.js';
import { createHttpServer } from '../lib/http-server.js';
import { createMock } from '../../mock/kook-mock.js';
import {
  kook,
  readMemory,
  writeMemory,
  formatUnitMessage,
  resolveKey,
  rebuildCache,
  readState,
  writeState,
} from '../lib/core.js';
import { manageRecovery } from '../../standalone/recovery.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-rebuild-'));
const mock = createMock();
const list = kook.list;
const dir = path.join(root, 'host');
fs.mkdirSync(dir);
const snapshot = () => fs.readFileSync(path.join(dir, 'index.jsonl'));
const cli = (...args) =>
  promisify(execFile)(process.execPath, [fileURLToPath(new URL('../../cli.js', import.meta.url)), ...args], {
    env: { ...process.env, KOOK_MEMORY_HOME: dir },
    timeout: 20000,
  });
try {
  const cfg = {
    dataDir: dir,
    apiBase: 'http://127.0.0.1:' + (await mock.listen()) + '/api/v3',
    botToken: 'demo',
    channelId: 'test',
    key: '14'.repeat(32),
    queryPlanner: 'off',
    embeddingProvider: 'none',
  };
  const content = (text) => formatUnitMessage({ text }, resolveKey(cfg));
  const send = (text) => kook.send(cfg, 'test', content(text));
  const sync = (args = {}) => rebuildCache(cfg, dir, { pageSize: 3, ...args });
  for (let i = 0; i < 8; i++) await send('旧记录' + i);
  const first = await sync({ incremental: true });
  assert.equal(first.syncMode, 'full');
  assert.equal(first.backup, undefined);
  const original = snapshot();
  const preview = await sync({ dryRun: true });
  let once = true;
  kook.list = async (...args) => {
    const page = await list(...args);
    if (once && page.items.length < 3) {
      once = false;
      await send('末页新增');
    }
    return page;
  };
  await assert.rejects(sync({ expectedPreview: preview.previewId }), /重新预检/);
  assert.deepEqual(snapshot(), original);
  kook.list = list;
  const delta = await sync({ incremental: true });
  assert.equal(delta.syncMode, 'incremental');
  assert.equal(delta.lastFullRebuildAt, first.lastFullRebuildAt);
  assert.equal(delta.scanned, 3);
  assert.equal(readMemory(dir).length, 9);
  assert.equal((await sync({ dryRun: true })).diff.unchanged, 9);
  const recent = snapshot();
  let checks = 0;
  kook.list = async (...args) => {
    const page = await list(...args);
    if (!args[2].msgId) {
      checks++;
      await send('持续追加 ' + checks);
    }
    return page;
  };
  await assert.rejects(sync(), /仍需同步/);
  assert.equal(checks, 4);
  assert.deepEqual(snapshot(), recent);
  kook.list = list;
  await kook.edit(cfg, 'mock-001', content('更正后的旧记录'));
  await kook.del(cfg, 'mock-002');
  const full = await sync({ dryRun: true });
  assert.deepEqual([full.diff.added.count, full.diff.localOnly.count, full.diff.updated.count], [4, 1, 1]);
  const result = await sync({ expectedPreview: full.previewId });
  assert.equal(result.syncMode, 'full');
  await kook.del(cfg, readState(dir).syncHeads[0].id);
  assert.equal((await sync({ incremental: true })).syncMode, 'full');
  writeState(dir, { ...readState(dir), lastFullRebuildAt: '2000-01-01T00:00:00Z' });
  assert.equal((await sync({ incremental: true })).syncMode, 'full');
  console.log('✓ 末页新增拒绝过期确认，持续写入限重试，近期合并、锚点丢失、满期全扫与同 ID 更正、删除');
  const config = path.join(dir, 'config.json');
  fs.writeFileSync(config, JSON.stringify(cfg));
  const target = path.join(root, 'restored');
  await cli('recovery-verify', result.backup);
  await cli('recovery-restore', result.backup, target);
  await assert.rejects(cli('recovery-restore', result.backup, target));
  assert.deepEqual(fs.readFileSync(path.join(target, 'index.jsonl')), recent);
  const listBackups = () => manageRecovery(dir, 'recovery-list', []).records;
  const count = listBackups().length;
  const folder = path.join(dir, 'recovery');
  const old = path.join(folder, 'index-1000000000000-000000000000.kmb');
  fs.writeFileSync(old, 'test');
  fs.utimesSync(old, 1000000000, 1000000000);
  assert.equal(manageRecovery(dir, 'recovery-prune', ['--days', '30']).records.length, 1);
  assert.equal(listBackups().length, count + 1);
  assert.equal(manageRecovery(dir, 'recovery-prune', ['--days', '30', '--apply']).deleted, 1);
  assert.equal(listBackups().length, count);
  console.log('✓ 回读验证、恢复到新目录逐字节一致、过期备份默认只预览');

  writeMemory(dir, [{ id: 'only-local', text: '保留旧索引' }]);
  const before = snapshot();
  const { previewId } = await sync({ dryRun: true });
  let interrupt = false;
  mock.server.prependListener('request', (req) => {
    if (interrupt && req.url.includes('message/list')) req.socket.destroy();
  });
  for (const fault of ['key', 'backup', 'interrupted']) {
    const settings = { ...cfg };
    if (fault === 'key') settings.key = '99'.repeat(32);
    fs.writeFileSync(config, JSON.stringify(settings));
    if (fault === 'backup') {
      fs.renameSync(folder, folder + '-saved');
      fs.writeFileSync(folder, 'blocked');
    }
    interrupt = fault === 'interrupted';
    const tools = __internals.buildTools(settings);
    const rpc = createMcpHandler(tools);
    const server = createHttpServer({ tools, workspace: { cfg: settings, dir }, authToken: 'test', port: 0 });
    const { url } = await server.start();
    try {
      await assert.rejects(cli('rebuild'));
      assert.deepEqual(snapshot(), before);
      const answer = await rpc({ method: 'tools/call', params: { name: 'kook_rebuild', arguments: {} } });
      assert.equal(answer.result.isError, true);
      assert.deepEqual(snapshot(), before);
      const res = await fetch(url + '/v1/rebuild', {
        method: 'POST',
        headers: { authorization: 'Bearer test' },
        body: JSON.stringify({ expectedPreview: previewId }),
      });
      assert.ok(!res.ok);
      assert.equal((await res.json()).ok, false);
      assert.deepEqual(snapshot(), before);
    } finally {
      await server.stop();
    }
    if (fault === 'backup') {
      fs.unlinkSync(folder);
      fs.renameSync(folder + '-saved', folder);
    }
  }
  console.log('✓ CLI、MCP、HTTP 各自遇到错误密钥、备份路径异常、连接中断均保留旧索引');
  interrupt = false;
  const rename = fs.renameSync;
  try {
    fs.renameSync = (from, to) => {
      if (to === path.join(dir, 'state.json')) throw new Error('state-write-failure');
      return rename(from, to);
    };
    await assert.rejects(sync(), /state-write-failure/);
    assert.deepEqual(snapshot(), before);
  } finally {
    fs.renameSync = rename;
  }
  mock.state.messages.clear();
  await assert.rejects(rebuildCache({ ...cfg, key: '98'.repeat(32) }, dir, { allowEmpty: true }), /原索引密钥/);
  assert.deepEqual(snapshot(), before);
  console.log('✓ 状态保存失败时回滚，空频道也检查旧索引密钥');
} finally {
  kook.list = list;
  await mock.close();
  fs.rmSync(root, { recursive: true, force: true });
}
