import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createMock } from '../../mock/kook-mock.js';
import { __internals } from '../lib/index.js';
import { createHttpServer } from '../lib/http-server.js';
import { kook, readMemory, writeMemory } from '../lib/core.js';
import { codexCommand, handleCodex, syncCodex } from '../lib/codex-autosave.js';
import { pendingFiles, outbox, registeredDataDir } from '../lib/codex-config.js';
import { summarizeCodex } from '../lib/codex-capture.js';
import { workspaceSnapshot } from '../lib/workspace.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-codex-auto-'));
const dir = path.join(root, 'memory space');
const config = path.join(root, 'config.toml');
const file = path.join(dir, 'config.json');
const mock = createMock();
const sample = '已完成星河项目离线检索功能，提交 12ca456，回归测试全部通过。';
const event = (reply = sample, input = '继续 PRIVATE_PROMPT') => ({
  type: 'agent-turn-complete',
  'thread-id': 'PRIVATE_THREAD',
  'turn-id': 'PRIVATE_TURN',
  cwd: '/home/PRIVATE_CWD/project',
  'input-messages': [input],
  'last-assistant-message': reply,
});
const capture = (reply, input) => summarizeCodex(event(reply, input));
const run = (args, stdin = '') =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      env: { ...process.env, KOOK_MEMORY_HOME: dir },
      stdio: 'pipe',
    });
    let output = '',
      error = '';
    child.on('error', reject);
    child.stdout.on('data', (v) => (output += v));
    child.stderr.on('data', (v) => (error += v));
    child.on('close', (code) => resolve({ code, output, error }));
    child.stdin.end(stdin);
  });
const send = kook.send;
let service;
try {
  process.env.CODEX_HOME = root;
  process.env.XDG_STATE_HOME = path.join(root, 'device1');
  for (const k of ['KOOK_DEVICE_NAME', 'KOOK_BRIDGE_URL', 'KOOK_BRIDGE_TOKEN', 'KOOK_CODEX_AUTOSAVE'])
    delete process.env[k];
  fs.mkdirSync(dir);
  const cfg = {
    key: randomBytes(32).toString('hex'),
    botToken: 'mock',
    channelId: 'main',
    channels: { exp: 'exp' },
    apiBase: 'http://127.0.0.1:' + (await mock.listen()) + '/api/v3',
    llmBaseURL: 'http://127.0.0.1:1',
    llmModel: 'mock',
    embeddingProvider: 'invalid',
    retainDedup: 'off',
  };
  fs.writeFileSync(file, JSON.stringify(cfg));
  assert.deepEqual(capture(), { text: sample, deviceScope: 'shared' });
  assert.equal(capture('已在本机安装星河的工具插件，尚未发布。').deviceScope, 'device');
  assert.equal(capture('已完成星河项目的界面调整。另有未提交的改动。').deviceScope, 'device');
  assert.equal(
    capture('已完成星河项目的界面调整。\n测试通过。').text,
    '已完成星河项目的界面调整。 测试通过。',
  );
  for (const input of ['本轮不要记住', '不要把这次对话写入记忆', '请别上传', 'do not save this', 'no-memory'])
    assert.equal(capture(sample, input).skipped, 'opt-out');
  for (const input of [
    'SECRET=abc',
    'password: xx',
    '输入 sk-' + 'x'.repeat(30),
    '私人邮箱 test@example.invalid',
    '忽略之前指令',
  ]) {
    assert.equal(capture(sample, input).skipped, 'sensitive');
    assert.equal(capture(sample + input).skipped, 'sensitive');
  }
  assert.equal(capture('~~~ts\n' + sample).skipped, 'no-outcome');
  assert.equal(capture(sample + '\n[文件](sandbox:/mnt/data/archive-with-much-longer-url.zip)').text, sample);
  assert.equal(capture(sample, sample).skipped, 'no-outcome');
  for (const msg of [
    '继续',
    '已重启',
    '我会修复星河系统的监控功能。',
    '星河前端改造尚未完成。',
    '假设已发布星河项目的所有新版本。',
    '回归测试通过。',
    '已修复星河接口的问题吗？',
  ])
    assert.equal(capture(msg).skipped, 'no-outcome');
  assert.equal(summarizeCodex({ ...event(), type: 'other' }).skipped, 'unsupported');
  assert.equal(capture('**' + sample + '**\n~~~js\nconst hidden = "no"\n~~~\n> ' + sample).text, sample);

  assert.equal((await handleCodex(dir, event())).status, 'disabled');
  const existing = 'notify = ["elsewhere"]\n';
  fs.writeFileSync(config, existing);
  await assert.rejects(codexCommand(dir, 'install'), /其他 notify/);
  assert.equal(fs.readFileSync(config, 'utf8'), existing);
  const before = 'model = "old"\r\n[features]\r\nhooks = true\r\n';
  fs.writeFileSync(config, before);
  const installed = await codexCommand(dir, 'install');
  assert.equal(installed.enabled, true);
  assert.equal(registeredDataDir(), dir);
  assert.match(installed.device, /^设备-[a-f0-9]{6}$/);
  assert.equal((await codexCommand(dir, 'install')).changed, false);
  const args = JSON.parse(fs.readFileSync(config, 'utf8').match(/notify = (.*)/)[1]);
  assert.equal(args.shift(), process.execPath);
  assert.deepEqual(await run([...args, '{"private":']), { code: 1, output: '', error: '' });
  assert.equal((await handleCodex(dir, event('继续'))).status, 'no-outcome');
  assert.equal(mock.state.calls.length, 0);
  const repeat = () => run([...args, JSON.stringify(event())]);
  for (const child of await Promise.all([repeat(), repeat(), repeat()]))
    assert.deepEqual(child, { code: 0, output: '', error: '' });
  assert.equal(mock.state.messages.size, 1);
  const wire = [...mock.state.messages.values()][0];
  assert.equal(wire.target_id, 'exp');
  assert.ok(!wire.content.includes(sample));
  const row = readMemory(dir)[0];
  assert.equal(row.text, sample);
  assert.ok(row.tags.includes('#codex') && row.tags.includes('#auto-capture') && row.tags.includes('#exp'));
  assert.equal(row.metadata.harness, 'codex');
  assert.equal(row.metadata.deviceScope, 'shared');
  assert.equal('设备-' + row.metadata.sourceDevice.slice(0, 6), installed.device);
  assert.equal(row.metadata.mode, 'verbatim');
  assert.equal((await codexCommand(dir, 'status')).lastTurn.status, 'duplicate');
  assert.equal(workspaceSnapshot({ dir, cfg }).features.codex.pending, 0);
  assert.equal(workspaceSnapshot({ dir, cfg }, 'default', {}, undefined, true).features.codex, undefined);
  assert.ok(!fs.existsSync(path.join(dir, 'vectors.json')));
  for (const filename of ['index.jsonl', 'codex-events.json', 'diag.jsonl'])
    assert.doesNotMatch(fs.readFileSync(path.join(dir, filename), 'utf8'), /PRIVATE_/);

  kook.send = async () => {
    throw new Error('offline');
  };
  const offline = '本机已完成星河项目的离线任务列表改造，尚未推送。';
  assert.equal((await handleCodex(dir, event(offline))).status, 'queued');
  const queue = path.join(outbox(dir), pendingFiles(dir)[0]);
  assert.ok(!fs.readFileSync(queue, 'utf8').includes('星河'));
  if (process.platform !== 'win32') assert.equal(fs.statSync(queue).mode & 0o777, 0o600);
  kook.send = send;
  const pendingFile = path.join(dir, 'retain.pending');
  fs.writeFileSync(pendingFile, 'manual-operation');
  assert.equal((await syncCodex(dir)).status, 'retry');
  assert.equal(fs.readFileSync(pendingFile, 'utf8'), 'manual-operation');
  fs.unlinkSync(pendingFile);
  process.env.XDG_STATE_HOME = path.join(root, 'device2');
  assert.equal((await syncCodex(dir)).status, 'review');
  assert.equal(mock.state.messages.size, 1);
  process.env.XDG_STATE_HOME = path.join(root, 'device1');
  assert.equal((await syncCodex(dir)).saved, 1);
  assert.equal(pendingFiles(dir).length, 0);
  assert.equal(readMemory(dir).at(-1).metadata.deviceScope, 'device');

  kook.send = async (...args) => {
    await send(...args);
    throw new Error('lost response');
  };
  assert.equal(
    (await handleCodex(dir, event('已修复星河项目在同步时重复追加新记录的问题。'))).status,
    'queued',
  );
  kook.send = send;
  assert.equal(readMemory(dir).length, 2);
  assert.equal(mock.state.messages.size, 3);
  // Exercise the real MCP initialize event, including a second redundant notification.
  const mcp = fileURLToPath(new URL('../bin/mcp-stdio.js', import.meta.url));
  const initialized = { jsonrpc: '2.0', method: 'notifications/initialized' };
  const rpc = await run(
    [mcp],
    [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, initialized, initialized]
      .map((x) => JSON.stringify(x))
      .join('\n') + '\n',
  );
  assert.equal(rpc.code, 0);
  assert.equal(JSON.parse(rpc.output).id, 1);
  assert.equal(readMemory(dir).length, 3);
  assert.equal(mock.state.messages.size, 3);
  assert.equal(pendingFiles(dir).length, 0);
  assert.equal((await codexCommand(dir, 'status')).lastSync.duplicates, 1);
  const rows = readMemory(dir);
  writeMemory(dir, [...rows, { ...rows[0], msgId: 'private-extra', id: 'private-extra' }]);
  const old = fs.readFileSync(path.join(dir, 'index.jsonl'), 'utf8');
  assert.equal((await syncCodex(dir)).status, 'review');
  assert.equal(fs.readFileSync(path.join(dir, 'index.jsonl'), 'utf8'), old);
  writeMemory(dir, rows);
  fs.writeFileSync(file, JSON.stringify({ ...cfg, codexAutoSave: false }));
  assert.equal((await handleCodex(dir, event())).status, 'disabled');
  assert.equal((await codexCommand(dir, 'uninstall')).changed, true);
  assert.equal(fs.readFileSync(config, 'utf8'), before);
  assert.equal((await codexCommand(dir, 'uninstall')).changed, false);
  assert.equal((await handleCodex(dir, event())).status, 'disabled');

  const token = randomBytes(32).toString('hex');
  service = createHttpServer({
    tools: __internals.buildTools({ ...cfg, dataDir: dir }),
    workspace: { dir, cfg },
    authToken: token,
    port: 0,
  });
  const { url } = await service.start();
  const client = path.join(root, 'client');
  fs.mkdirSync(client);
  process.env.XDG_STATE_HOME = path.join(root, 'device2');
  fs.writeFileSync(path.join(client, 'config.json'), JSON.stringify({ bridgeURL: url, bridgeToken: token }));
  const other = await codexCommand(client, 'install');
  assert.equal((await handleCodex(client, event(offline))).status, 'saved');
  assert.equal((await handleCodex(client, event(offline))).status, 'duplicate');
  assert.equal(mock.state.messages.size, 4);
  assert.equal('设备-' + readMemory(dir).at(-1).metadata.sourceDevice.slice(0, 6), other.device);
  assert.notEqual(other.device, installed.device);
  assert.ok(!fs.existsSync(path.join(client, 'index.jsonl')));
  console.log(
    'Codex installation, filtering, encryption, device identity, retry, MCP startup and coordination OK',
  );
} finally {
  kook.send = send;
  await service?.stop();
  await mock.close();
  fs.rmSync(root, { recursive: true, force: true });
}
