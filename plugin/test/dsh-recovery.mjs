import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createMock } from '../../mock/kook-mock.js';
import { __internals } from '../lib/index.js';
import { createHttpServer } from '../lib/http-server.js';
import { kook, readMemory, writeMemory, resolveKey, encryptBody, decryptBody } from '../lib/core.js';
import { codexCommand, handleCodex, syncCodex } from '../lib/codex-autosave.js';
import { outbox, pendingFiles } from '../lib/codex-config.js';
import { handleDsh, dshCommand } from '../lib/dsh-autosave.js';
import { decoder, watchStateFile } from '../lib/dsh-config.js';
import { scanOnce } from '../lib/dsh-watch.js';
import { turnEvent } from '../lib/dsh-capture.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-dsh-check-'));
const dir = path.join(root, 'client');
const file = path.join(dir, 'config.json');
const sessions = path.join(root, 'sessions');
process.env.CODEX_HOME = path.join(root, 'codex');
process.env.XDG_STATE_HOME = path.join(root, 'state');
process.env.KOOK_DSH_SESSIONS_HOME = sessions;
for (const key of [
  'KOOK_DEVICE_NAME',
  'KOOK_BRIDGE_URL',
  'KOOK_BRIDGE_TOKEN',
  'KOOK_CODEX_AUTOSAVE',
  'KOOK_DSH_AUTOSAVE',
])
  delete process.env[key];
const mock = createMock();
const send = kook.send;
const request = globalThis.fetch;
const lost = async (...args) => {
  await send(...args);
  throw new Error('lost acknowledgement');
};
const offline = async () => {
  throw new Error('offline');
};
const outcome = (n) => '已完成星河项目第' + n + '阶段的离线检索回归验证。';
const event = (n) => turnEvent({ inputMessages: ['继续'], answer: outcome(n) });
const copies = (n, where = dir) => readMemory(where).filter((r) => r.text === outcome(n)).length;
const pending = (source = 'dsh') => pendingFiles(dir, source).length;
const sync = () => dshCommand(dir, 'sync');
let service;
try {
  fs.mkdirSync(dir);
  fs.mkdirSync(sessions);
  const base = 'http://127.0.0.1:' + (await mock.listen());
  const cfg = {
    key: randomBytes(32).toString('hex'),
    botToken: 'mock',
    channelId: 'main',
    channels: { exp: 'exp' },
    dshAutoSave: true,
    apiBase: base + '/api/v3',
    embeddingProvider: 'openai-compatible',
    embeddingBaseURL: base + '/fixture',
    embeddingApiKey: 'fake',
    retainDedup: 'off',
  };
  const configure = (values) => fs.writeFileSync(file, JSON.stringify({ ...cfg, ...values }));
  let modelCalls = 0;
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('/fixture/')) {
      modelCalls++;
      throw new Error('unexpected embedding request');
    }
    assert.equal(new URL(url).hostname, '127.0.0.1');
    return request(url, options);
  };
  configure();
  writeMemory(dir, []);

  // DSH must recover independently, before any Codex registration exists.
  kook.send = offline;
  assert.equal((await handleDsh(dir, event(1))).status, 'queued');
  assert.equal(pending(), 1);
  assert.equal(pending('codex'), 0);
  assert.ok(
    !fs.readFileSync(path.join(outbox(dir, 'dsh'), pendingFiles(dir, 'dsh')[0]), 'utf8').includes('星河'),
  );
  kook.send = send;
  assert.equal((await sync()).saved, 1);
  assert.equal(pending(), 0);
  kook.send = lost;
  assert.equal((await handleDsh(dir, event(2))).status, 'queued');
  kook.send = send;
  assert.equal((await sync()).duplicates, 1);
  assert.equal(copies(2), 1);
  assert.equal(mock.state.messages.size, 2);

  await codexCommand(dir, 'install');
  kook.send = offline;
  await handleDsh(dir, event(3));
  await handleCodex(dir, event(3));
  assert.deepEqual([pending(), pending('codex')], [1, 1]);
  kook.send = send;
  configure({ dshAutoSave: false });
  assert.equal((await sync()).status, 'disabled');
  assert.equal((await syncCodex(dir, { startup: true })).saved, 1);
  assert.equal(pending(), 1);
  assert.equal(readMemory(dir).at(-1).metadata.harness, 'codex');
  configure();
  assert.equal((await sync()).saved, 1);
  assert.equal(readMemory(dir).at(-1).metadata.harness, 'dsh');
  kook.send = offline;
  await handleCodex(dir, event(4));
  kook.send = send;
  configure({ codexAutoSave: false });
  await handleDsh(dir, event(5));
  assert.equal(copies(4), 0);
  assert.equal(pending('codex'), 1);

  // Recreate the experimental shared-queue format (DSH profile + legacy filename).
  const old = path.join(outbox(dir), pendingFiles(dir)[0]);
  const key = resolveKey(cfg);
  const item = JSON.parse(decryptBody(fs.readFileSync(old, 'utf8'), key));
  fs.writeFileSync(old, encryptBody(JSON.stringify({ ...item, profile: 'dsh' }), key));
  configure({ dshAutoSave: false });
  await syncCodex(dir);
  assert.equal(copies(4), 0);
  assert.deepEqual([pending(), pending('codex')], [1, 0]);
  configure();
  await sync();
  assert.equal(copies(4), 1);
  assert.equal(readMemory(dir).at(-1).metadata.harness, 'dsh');

  if (decoder()) {
    const session = path.join(sessions, 'ws', 'session.v4.jsonl.zstd');
    fs.mkdirSync(path.dirname(session));
    const record = (seq, type, data) => ({ seq, type, data });
    function append(rows, replace = false) {
      const input = Buffer.from(rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
      const frame =
        decoder() === 'native'
          ? zlib.zstdCompressSync(input)
          : execFileSync(decoder(), ['-q', '-c'], { input });
      fs.writeFileSync(session, frame, { flag: replace ? 'w' : 'a' });
    }
    function turn(n) {
      return [
        record(n * 4, 'turn/start', { turn: n }),
        record(n * 4 + 1, 'user/message', {
          source: { kind: 'user' },
          content: [{ type: 'text', text: '继续' }],
        }),
        record(n * 4 + 2, 'assistant/message', {
          turn: n,
          message: { content: [{ type: 'text', text: outcome(n) }] },
        }),
        record(n * 4 + 3, 'turn/end', { turn: n, reason: { kind: 'completed' } }),
      ];
    }
    const scan = () => scanOnce(dir);
    await scan(); // empty root, before the first short conversation
    append([record(1, 'session', { id: 'not-in-state' }), ...turn(6)]);
    const pair = await Promise.all([scan(), scan()]);
    assert.equal(pair[0].captured + pair[1].captured, 1);
    assert.equal(copies(6), 1);
    assert.equal((await scan()).scanned, 0);
    assert.doesNotMatch(fs.readFileSync(watchStateFile(dir), 'utf8'), /not-in-state|星河|继续/);

    await dshCommand(dir, 'pause');
    append([...turn(7), ...turn(8).slice(0, 2)]);
    assert.equal((await dshCommand(dir, 'resume')).status, 'resumed');
    append([...turn(8).slice(2), ...turn(9)]);
    assert.equal((await scan()).captured, 1);
    assert.deepEqual([copies(7), copies(8), copies(9)], [0, 0, 1]);
    configure({ dshAutoSave: false });
    append(turn(10));
    assert.equal((await scan()).status, 'disabled');
    configure();
    await scan();
    assert.equal(copies(10), 0);

    configure({ key: 'bad' });
    append(turn(11));
    assert.equal((await scan()).error, 'configuration-error');
    configure();
    assert.equal((await scan()).captured, 1);
    const box = outbox(dir, 'dsh');
    for (let i = 0; i < 100; i++)
      fs.writeFileSync(path.join(box, i.toString(16).padStart(64, '0') + '.kmb'), 'dummy');
    append(turn(12));
    assert.equal((await scan()).error, 'queue-full');
    fs.renameSync(box, box + '-parked');
    assert.equal((await scan()).captured, 1);

    kook.send = offline;
    append(turn(13));
    assert.equal((await scan()).queued, 1);
    kook.send = send;
    assert.equal((await scan()).scanned, 0);
    assert.equal(copies(13), 1);
    assert.equal(pending(), 0);
    const original = fs.readFileSync(session);
    fs.appendFileSync(session, 'partial frame');
    assert.equal((await scan()).error, 'session-unreadable');
    fs.writeFileSync(session, original);
    append(turn(14));
    assert.equal((await scan()).captured, 1);
    append([record(1, 'session', { id: 'replacement' }), ...turn(15)], true);
    assert.equal((await scan()).captured, 0);
    assert.equal(copies(15), 0);
    const newRoot = path.join(root, 'new-root');
    fs.mkdirSync(path.join(newRoot, 'ws'), { recursive: true });
    append(turn(16));
    fs.copyFileSync(session, path.join(newRoot, 'ws', path.basename(session)));
    process.env.KOOK_DSH_SESSIONS_HOME = newRoot;
    assert.equal((await scan()).captured, 0);
    assert.equal(copies(16), 0);
    process.env.KOOK_DSH_SESSIONS_HOME = sessions;
  }

  const token = randomBytes(32).toString('hex');
  service = createHttpServer({
    tools: __internals.buildTools({ ...cfg, dataDir: dir }),
    workspace: { dir, cfg },
    authToken: token,
    port: 0,
  });
  const { url } = await service.start();
  const client = path.join(root, 'coordinated');
  fs.mkdirSync(client);
  fs.writeFileSync(
    path.join(client, 'config.json'),
    JSON.stringify({ bridgeURL: url, bridgeToken: token, dshAutoSave: true }),
  );
  process.env.XDG_STATE_HOME = path.join(root, 'another-device');
  kook.send = lost;
  assert.equal((await handleDsh(client, event(17))).status, 'queued');
  kook.send = send;
  assert.equal((await dshCommand(client, 'sync')).duplicates, 1);
  assert.equal(copies(17), 1);
  assert.equal(mock.state.messages.size, readMemory(dir).length);
  assert.equal(modelCalls, 0);
  console.log(
    'DSH queue isolation, retries, writer receipts, opt-in boundaries and no external embeddings OK',
  );
} finally {
  globalThis.fetch = request;
  kook.send = send;
  await service?.stop();
  await mock.close();
  fs.rmSync(root, { recursive: true, force: true });
}
