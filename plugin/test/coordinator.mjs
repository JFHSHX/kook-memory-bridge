import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { version } from '../lib/identity.js';
import { __internals } from '../lib/index.js';
import { createHttpServer } from '../lib/http-server.js';
import { createMock } from '../../mock/kook-mock.js';
import { readMemory, writeMemory, rebuildCache } from '../lib/core.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-writer-'));
const mock = createMock();
const token = randomBytes(32).toString('hex');
let service;
try {
  const dir = path.join(root, 'host');
  const cfg = {
    dataDir: dir,
    apiBase: 'http://127.0.0.1:' + (await mock.listen()) + '/api/v3',
    botToken: 'demo',
    channelId: 'test',
    key: randomBytes(32).toString('hex'),
    embeddingProvider: 'none',
    queryPlanner: 'off',
  };
  const tools = __internals.buildTools(cfg);
  writeMemory(dir, []);
  service = createHttpServer({ tools, workspace: { dir, cfg }, authToken: token, port: 0 });
  const { url } = await service.start();
  const client = (name, bridgeURL = url, bridgeToken = token) => {
    const defs = __internals.buildClientTools({ dataDir: path.join(root, name), bridgeURL, bridgeToken });
    return (tool, args) => defs.find((def) => def.name === 'kook_' + tool).execute(args);
  };
  const a = client('a'),
    b = client('b');
  assert.throws(() => client('bad', url, ''), /同时配置/);
  assert.throws(() => client('bad', 'http://example.org'), /HTTPS/);
  await assert.rejects(client('bad', url, 'wrong')('recall', {}), /拒绝/);
  await assert.rejects(a('forget', { id: 'unknown' }), /expectedRevision/);
  assert.equal((await a('status', { localOnly: true })).remoteChecked, false);
  assert.equal((await a('status', {})).connection, 'writer');
  const env = {
    ...process.env,
    KOOK_BRIDGE_URL: url,
    KOOK_BRIDGE_TOKEN: token,
    KOOK_MEMORY_HOME: path.join(root, 'stdio'),
  };
  const example = await a('retain', { text: '独立进程接入测试', mode: 'verbatim' });
  const cli = (...args) =>
    promisify(execFile)(process.execPath, [fileURLToPath(new URL('../../cli.js', import.meta.url)), ...args], {
      env,
      timeout: 15000,
    });
  const response = await cli('recall', '独立进程接入');
  const revision = response.stdout.match(/revision=([a-f0-9]{32})/)[1];
  await cli('edit', example.id, '更新后的独立进程记录', '--if-revision', revision);
  await assert.rejects(cli('forget', example.id, '--if-revision', revision), /已变化/);
  const input = [
    { id: 1, method: 'initialize' },
    {
      id: 2,
      method: 'tools/call',
      params: { name: 'kook_recall', arguments: { query: 'KOOK 记忆库加载的是哪个版本？' } },
    },
    { id: 3, method: 'tools/call', params: { name: 'kook_recall', arguments: { limit: 1 } } },
  ];
  const rpc = promisify(execFile)(
    process.execPath,
    [fileURLToPath(new URL('../bin/mcp-stdio.js', import.meta.url))],
    { env, timeout: 15000 },
  );
  rpc.child.stdin.end(input.map((x) => JSON.stringify(x)).join('\n') + '\n');
  const output = (await rpc).stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).result);
  assert.equal(output[0].serverInfo.version, version);
  assert.equal(output[1].structuredContent.runtime.version, version);
  assert.equal(output[2].structuredContent.hits[0].text, '更新后的独立进程记录');
  assert.deepEqual(fs.readdirSync(env.KOOK_MEMORY_HOME), []);
  const rounds = Number(process.env.KOOK_TEST_ROUNDS || 5);
  let collisions = 0;
  for (const second of ['edit', 'forget']) {
    for (let i = 0; i < rounds; i++) {
      const { id } = await a('retain', { mode: 'verbatim', text: '银杉 ' + second + ' ' + i });
      const record = (await b('recall', { limit: 1 })).hits[0];
      assert.equal(record.id, id);
      const args = { id, expectedRevision: record.revision };
      const results = await Promise.allSettled([
        a('edit', { ...args, text: '更正 ' + i }),
        b(second, second === 'edit' ? { ...args, tags: ['#updated'] } : args),
      ]);
      assert.equal(results.filter((r) => r.value?.ok && r.value.index_updated).length, 1);
      const failure = results.find((r) => r.status === 'rejected');
      assert.match(failure.reason.message, /变化|不存在|找不到/);
      collisions++;
      const row = readMemory(dir).find((r) => r.id === id);
      if (row) {
        assert.equal(mock.state.messages.has(id), true);
        assert.ok(row.text === '更正 ' + i || row.tags.includes('#updated'));
      } else assert.equal(mock.state.messages.has(id), false);
    }
  }
  const diff = (await rebuildCache(cfg, dir, { dryRun: true })).diff;
  assert.deepEqual([diff.added.count, diff.updated.count, diff.localOnly.count], [0, 0, 0]);
  await service.stop();
  await assert.rejects(a('retain', { text: '不要在本地补写' }), /未回退/);
  for (const name of ['a', 'b']) assert.deepEqual(fs.readdirSync(path.join(root, name)), []);
  console.log('✓ 通过同一写入服务的并发场景', collisions, '轮，每轮仅一方成功，无静默覆盖，断线不降级写入');
} finally {
  if (service?.server.listening) await service.stop();
  await mock.close();
  fs.rmSync(root, { recursive: true, force: true });
}
