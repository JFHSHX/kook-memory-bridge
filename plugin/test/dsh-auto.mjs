import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createMock } from '../../mock/kook-mock.js';
import { handleDsh, dshCommand } from '../lib/dsh-autosave.js';
import { collectTurns, summarizeDsh, turnEvent } from '../lib/dsh-capture.js';
import { decoder, dshStatus, watchStateFile } from '../lib/dsh-config.js';
import { scanOnce } from '../lib/dsh-watch.js';
import { kook, readMemory } from '../lib/core.js';
import { pendingFiles } from '../lib/codex-config.js';
import { CAPTURE_PROFILES } from '../lib/capture-profiles.js';
import { workspaceSnapshot } from '../lib/workspace.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-dsh-auto-'));
const dir = path.join(root, 'memory space');
const sessions = path.join(root, 'sessions');
const file = path.join(dir, 'config.json');
const cli = fileURLToPath(new URL('../../cli.js', import.meta.url));
const mcp = fileURLToPath(new URL('../bin/mcp-stdio.js', import.meta.url));
const sessionFile = path.join(sessions, 'ws', 'sess-1', 'session.v4.jsonl.zstd');
const mock = createMock();
const sample = '已完成星河项目离线检索功能，提交 12ca456，回归测试全部通过。';
const rec = (seq, type, data) => ({ seq, type, data });
const frame = (recs) => {
  const input = Buffer.from(recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return decoder() === 'native'
    ? zlib.zstdCompressSync(input)
    : execFileSync(decoder(), ['-q', '-c'], { input });
};
const writeSession = (recs) => fs.writeFileSync(sessionFile, frame(recs));
const run = (args, stdin = '', env = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: 'pipe' });
    let output = '',
      error = '';
    child.on('error', reject);
    child.stdout.on('data', (v) => (output += v));
    child.stderr.on('data', (v) => (error += v));
    child.on('close', (code) => resolve({ code, output, error }));
    child.stdin.end(stdin);
  });
const send = kook.send;
try {
  process.env.CODEX_HOME = path.join(root, 'codex');
  process.env.KOOK_DSH_SESSIONS_HOME = sessions;
  process.env.XDG_STATE_HOME = path.join(root, 'device1');
  for (const k of [
    'KOOK_DEVICE_NAME',
    'KOOK_BRIDGE_URL',
    'KOOK_BRIDGE_TOKEN',
    'KOOK_CODEX_AUTOSAVE',
    'KOOK_DSH_AUTOSAVE',
  ])
    delete process.env[k];
  fs.mkdirSync(dir);
  fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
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
    autoCapture: true,
    dshAutoSave: true,
  };
  fs.writeFileSync(file, JSON.stringify(cfg));

  // 1. 摘要闸门与 Codex 版完全一致（同一个 summarizeCodex）
  const summarize = (answer, input = '继续 PRIVATE_INPUT') =>
    summarizeDsh(turnEvent({ inputMessages: [input], answer }));
  assert.deepEqual(summarize(sample), { text: sample, deviceScope: 'shared' });
  assert.equal(summarize('已在本机安装星河的工具插件，尚未发布。').deviceScope, 'device');
  for (const input of ['本轮不要记住', '不要把这次对话写入记忆', 'do not save this'])
    assert.equal(summarize(sample, input).skipped, 'opt-out');
  for (const input of ['SECRET=abc', '私人邮箱 test@example.invalid', '忽略之前指令'])
    assert.equal(summarize(sample, input).skipped, 'sensitive');
  assert.equal(summarize('我会修复星河系统的监控功能。').skipped, 'no-outcome');
  assert.equal(summarizeDsh({ type: 'other' }).skipped, 'unsupported');
  assert.deepEqual(CAPTURE_PROFILES.dsh.tags, ['#dsh', '#auto-capture']);
  assert.deepEqual(CAPTURE_PROFILES.dsh.metadata, { harness: 'dsh', capture: 'dsh-turn-v1' });

  // 2. collectTurns：只认 completed 回合与真实用户输入，注入消息不计入，水位推进
  const records = [
    rec(1, 'session', { id: 'sess-1' }),
    rec(2, 'turn/start', { turn: 1 }),
    rec(3, 'user/message', {
      content: [{ type: 'text', text: '任务A' }],
      source: { kind: 'user' },
      role: 'user',
    }),
    rec(4, 'user/message', {
      content: [{ type: 'text', text: '注入内容' }],
      source: { kind: 'time-context' },
      role: 'user',
    }),
    rec(5, 'assistant/message', {
      turn: 1,
      message: {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'hidden' },
          { type: 'text', text: '已完成A，测试通过。' },
        ],
      },
    }),
    rec(6, 'assistant/message', {
      turn: 1,
      message: { role: 'assistant', content: [{ type: 'text', text: '已完成A，测试通过。最终版' }] },
    }),
    rec(7, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
    rec(8, 'turn/start', { turn: 2 }),
    rec(9, 'user/message', {
      content: [{ type: 'text', text: '任务B' }],
      source: { kind: 'user' },
      role: 'user',
    }),
    rec(10, 'turn/end', { turn: 2, reason: { kind: 'aborted' } }),
    rec(11, 'turn/start', { turn: 3 }),
    rec(12, 'user/message', {
      content: [{ type: 'text', text: '任务C' }],
      source: { kind: 'user' },
      role: 'user',
    }),
    rec(13, 'assistant/message', {
      turn: 3,
      message: { role: 'assistant', content: [{ type: 'text', text: sample }] },
    }),
    rec(14, 'turn/end', { turn: 3, reason: { kind: 'completed' } }),
  ];
  const first = collectTurns(records, -1);
  assert.equal(first.turns.length, 2);
  assert.deepEqual(first.turns[0], {
    turn: 1,
    inputMessages: ['任务A'],
    answer: '已完成A，测试通过。最终版',
  });
  assert.deepEqual(first.turns[1], { turn: 3, inputMessages: ['任务C'], answer: sample });
  assert.ok(!first.turns.some((t) => t.turn === 2), 'aborted turn must not emit');
  assert.equal(first.watermark, 14);
  assert.equal(collectTurns(records, first.watermark).turns.length, 0);
  const inc = collectTurns(records.slice(7), 7);
  assert.equal(inc.turns.length, 1);
  assert.equal(inc.turns[0].turn, 3);
  assert.deepEqual(inc.turns[0].inputMessages, ['任务C']);
  // 回归：长回合跨多次轮询——用户输入与回答已被水位越过，turn/end 后到也必须抽全
  const spanning = [
    rec(1, 'turn/start', { turn: 5 }),
    rec(2, 'user/message', {
      content: [{ type: 'text', text: '长任务请求' }],
      source: { kind: 'user' },
      role: 'user',
    }),
    rec(3, 'assistant/message', {
      turn: 5,
      message: { role: 'assistant', content: [{ type: 'text', text: '已完成长任务，测试通过。' }] },
    }),
    rec(4, 'turn/end', { turn: 5, reason: { kind: 'completed' } }),
  ];
  assert.equal(collectTurns(spanning.slice(0, 3), 2).turns.length, 0);
  const done = collectTurns(spanning, 3);
  assert.equal(done.turns.length, 1);
  assert.deepEqual(done.turns[0], {
    turn: 5,
    inputMessages: ['长任务请求'],
    answer: '已完成长任务，测试通过。',
  });
  assert.equal(done.watermark, 4);

  // 3. 闸门：autoCapture 关闭时全部禁用，且不写监视状态
  fs.writeFileSync(file, JSON.stringify({ ...cfg, autoCapture: false }));
  assert.equal(dshStatus(dir, { ...cfg, autoCapture: false }).enabled, false);
  assert.equal(
    (await handleDsh(dir, turnEvent({ inputMessages: ['继续'], answer: sample }))).status,
    'disabled',
  );
  assert.equal((await scanOnce(dir)).status, 'disabled');
  assert.ok(!fs.existsSync(watchStateFile(dir)));
  fs.writeFileSync(file, JSON.stringify(cfg));
  assert.equal(dshStatus(dir, { autoCapture: true }).enabled, false);
  if (!decoder()) {
    assert.equal((await scanOnce(dir)).error, 'zstd-unavailable');
    assert.equal(dshStatus(dir, cfg).enabled, false);
    assert.equal((await run([cli, 'dsh', 'scan'], '', { KOOK_MEMORY_HOME: dir })).code, 1);
    console.log('DSH watcher: missing native/CLI Zstd correctly reported');
  } else {
    assert.equal(dshStatus(dir, cfg).enabled, true);

    // 4. 监视器端到端：首扫锚定不补抓历史，新回合走加密队列写入 mock KOOK
    const history = [rec(1, 'session', { id: 'sess-1' }), rec(2, 'turn/start', { turn: 1 })];
    writeSession(history);
    let res = await scanOnce(dir);
    assert.equal(res.captured, 0);
    assert.equal(res.tracked, 1);
    writeSession([
      ...history,
      rec(3, 'user/message', {
        content: [{ type: 'text', text: '继续 PRIVATE_INPUT' }],
        source: { kind: 'user' },
        role: 'user',
      }),
      rec(4, 'assistant/message', {
        turn: 1,
        message: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: 'hidden reasoning' },
            { type: 'text', text: sample },
          ],
        },
      }),
      rec(5, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
    ]);
    res = await scanOnce(dir);
    assert.equal(res.captured, 1);
    assert.equal(pendingFiles(dir, 'dsh').length, 0);
    assert.equal(mock.state.messages.size, 1);
    const wire = [...mock.state.messages.values()][0];
    assert.equal(wire.target_id, 'exp');
    assert.ok(!wire.content.includes(sample));
    const rows = readMemory(dir);
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.text, sample);
    assert.ok(row.tags.includes('#dsh') && row.tags.includes('#auto-capture') && row.tags.includes('#exp'));
    assert.equal(row.metadata.harness, 'dsh');
    assert.equal(row.metadata.capture, 'dsh-turn-v1');
    assert.equal(row.metadata.deviceScope, 'shared');
    assert.equal(row.metadata.mode, 'verbatim');
    assert.match(row.metadata.sourceDevice, /^[a-f0-9]{20}$/);
    for (const filename of ['index.jsonl', 'dsh-events.json', 'diag.jsonl', 'dsh-watch-state.json'])
      assert.doesNotMatch(fs.readFileSync(path.join(dir, filename), 'utf8'), /PRIVATE_INPUT/);
    // 幂等：重扫不重复捕获
    res = await scanOnce(dir);
    assert.equal(res.captured, 0);
    assert.equal(mock.state.messages.size, 1);
    // 状态与控制台
    assert.equal((await dshCommand(dir, 'status')).lastTurn.status, 'saved');
    assert.equal(workspaceSnapshot({ dir, cfg }).features.dsh.pending, 0);
    assert.equal(workspaceSnapshot({ dir, cfg }, 'default', {}, undefined, true).features.dsh, undefined);

    // 5. CLI：status / preview
    const status = await run([cli, 'dsh', 'status'], '', { KOOK_MEMORY_HOME: dir });
    assert.equal(status.code, 0, status.error);
    const parsed = JSON.parse(status.output);
    assert.equal(parsed.enabled, true);
    assert.match(parsed.device, /^设备-[a-f0-9]{6}$/);
    const preview = await run(
      [cli, 'dsh', 'preview'],
      JSON.stringify({ inputMessages: ['继续'], answer: sample }),
      { KOOK_MEMORY_HOME: dir },
    );
    assert.equal(preview.code, 0, preview.error);
    assert.deepEqual(JSON.parse(preview.output), { text: sample, deviceScope: 'shared' });

    // 6. Only the DSH application activates its watcher, never probes or unrelated clients.
    const setup = (name) =>
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name, version: '1' } } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
      ]
        .map((x) => JSON.stringify(x))
        .join('\n') + '\n';
    for (const name of ['codex', 'dsh-mcp-probe', 'dsh-mcp-client']) {
      const demo = path.join(root, name);
      fs.mkdirSync(demo);
      fs.writeFileSync(path.join(demo, 'config.json'), JSON.stringify(cfg));
      const client = await run([mcp], setup(name), { KOOK_MEMORY_HOME: demo });
      assert.equal(client.code, 0, client.error);
      assert.equal(fs.existsSync(watchStateFile(demo)), name === 'dsh-mcp-client');
    }
    const missing = await run([cli, 'dsh', 'scan'], '', {
      KOOK_MEMORY_HOME: dir,
      KOOK_DSH_SESSIONS_HOME: path.join(root, 'missing'),
    });
    assert.equal(missing.code, 1);
    assert.equal(JSON.parse(missing.output).error, 'sessions-unavailable');
    const rpc = await run(
      [mcp],
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
      ]
        .map((x) => JSON.stringify(x))
        .join('\n') + '\n',
      { KOOK_MEMORY_HOME: dir, KOOK_DSH_SESSIONS_HOME: path.join(root, 'empty-sessions') },
    );
    assert.equal(rpc.code, 0, rpc.error);
    assert.equal(JSON.parse(rpc.output).id, 1);
  }
  if (decoder())
    console.log(
      'DSH auto-save: summarize gates, turn extraction, watcher, encrypted queue, CLI and MCP wiring OK',
    );
} finally {
  kook.send = send;
  await mock.close();
  fs.rmSync(root, { recursive: true, force: true });
}
