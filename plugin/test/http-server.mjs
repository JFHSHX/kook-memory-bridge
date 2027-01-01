import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeMemory } from '../lib/core.js';
import { createHttpServer } from '../lib/http-server.js';

const tools = [{ name: 'kook_status', description: 'status', parameters: {}, execute: async () => ({ ok: true, entries: 1 }) }, { name: 'kook_retain', description: 'retain', parameters: {}, execute: async args => ({ ok: true, text: args.text }) }];
const http = createHttpServer({ tools, authToken: 'secret', port: 0 });
await assert.rejects(createHttpServer({ tools, port: 0 }).start({ host: '0.0.0.0' }), /httpToken/);
const address = await http.start({ port: 0 });
const url = path => fetch(address.url + path, { headers: { Authorization: 'Bearer secret' } });
const health = await (await url('/healthz')).json();
assert.equal(health.tools, 2);
await new Promise(resolve => setTimeout(resolve, 20));
assert.ok((await (await url('/healthz')).json()).uptimeMs > health.uptimeMs);
tools.push({ name: 'bad', execute: async () => ({ ok: false }) });
assert.equal((await fetch(address.url + '/v1/tools/bad', { method: 'POST', headers: { Authorization: 'Bearer secret' } })).status, 422);
tools.pop();
const listed = await (await url('/v1/tools')).json();
assert.equal(listed.tools.length, 2);
const retained = await (await url('/v1/retain')).json();
assert.equal(retained.text, undefined);
const result = await (await fetch(address.url + '/v1/retain', { method: 'POST', headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'hello' }) })).json();
assert.equal(result.text, 'hello');
const denied = await fetch(address.url + '/v1/tools');
assert.equal(denied.status, 401);
const missing = await (await url('/v1/nope')).status;
assert.equal(missing, 405);
await http.stop();
console.log('✓ HTTP 健康检查、工具发现、通用执行、鉴权与 404');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
const cfg = { key: 'private-key', botToken: 'private-bot', channelId: 'private-channel' };
const studio = createHttpServer({ tools: [], workspace: { dir, cfg }, authToken: 'test-token', port: 0 });
try {
  const { url } = await studio.start();
  const headers = { authorization: 'Bearer test-token' };
  const snapshot = (suffix = '') => fetch(url + '/v1/workspace' + suffix, { headers });
  const shell = await fetch(url);
  assert.match(shell.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(await shell.text(), /src="studio\.js"/);
  assert.match((await fetch(url + '/studio.js')).headers.get('content-type'), /javascript/);
  assert.equal((await fetch(url + '/v1/workspace')).status, 401);
  assert.equal((await fetch(url + '/config.json', { headers })).status, 405);
  assert.equal((await fetch(url + '/v1/workspace', { headers: { ...headers, origin: 'https://example.org' } })).status, 403);
  const empty = await (await snapshot()).json();
  assert.equal(empty.index.present, false);
  assert.deepEqual(empty.memories, []);
  assert.deepEqual(fs.readdirSync(dir), []);
  const body = '中文'.repeat(1000);
  writeMemory(dir, [
    ...Array.from({ length: 55 }, (_, i) => ({ id: String(i), ts: i + 1, text: body })),
    { id: 'other', text: 'other-bank-content', bank: 'b' },
    { id: 'obs', kind: 'observation', ts: 99, sourceMemoryIds: ['50'] },
    { id: 'system', kind: 'directive', text: 'system-content' },
  ]);
  const response = await snapshot();
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const data = await response.json();
  assert.doesNotMatch(JSON.stringify(data), /private-(key|bot|channel)|other-bank-content|system-content/);
  assert.equal(data.index.total, 58);
  assert.equal(data.memories.length, 56);
  assert.deepEqual(data.memories[0].sourceMemoryIds, ['50']);
  assert.equal(data.memories[1].text, body);
  const other = await (await snapshot('?bank=b')).json();
  assert.deepEqual(other.memories.map(m => m.id), ['other']);
  fs.writeFileSync(path.join(dir, 'index.jsonl'), 'broken-index\n');
  const broken = await (await snapshot()).json();
  assert.equal(broken.index.total, null);
  assert.match(broken.index.error, /预检/);
} finally {
  await studio.stop();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('✓ 控制台静态入口、同源与鉴权、空库、跨库过滤、长文及损坏索引');
