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
  const body = '中文'.repeat(1000) + '可检索的末尾';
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
  const compact = await snapshot('?projection=graph');
  assert.equal(compact.headers.get('content-encoding'), 'gzip');
  const graph = await compact.json();
  assert.equal(graph.memories.length, 56);
  assert.doesNotMatch(JSON.stringify(graph), /可检索的末尾|other-bank-content/);
  const page = async body => (await fetch(url + '/v1/workspace/page', {
    headers, method: 'POST', body: JSON.stringify(body),
  })).json();
  assert.deepEqual(await page({ query: '可检索的末尾', offset: 53, limit: 5 }),
    { ok: true, total: 55, ids: ['1','0'], offset: 53, limit: 5 });
  assert.equal((await page({ limit: 101 })).ok, false);
  assert.equal((await page({ query: 'other-bank-content' })).total, 0);
  assert.equal((await (await snapshot('?projection=detail&id=0')).json()).memory.text, body);
  assert.equal((await snapshot('?projection=detail&id=other')).status, 422);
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

const real = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-auth-'));
const workspace = { dir: real, cfg };
const secure = createHttpServer({ workspace, tools: [...tools, { name: 'kook_rebuild', execute: () => ({ ok: true }) }],
  readToken: 'read-test', port: 0 });
try {
  await assert.rejects(secure.start({ host: '0.0.0.0' }), /httpToken/);
  await assert.rejects(createHttpServer({ workspace, tools, authToken: 'same', readToken: 'same' }).start(), /不同/);
  const { url } = await secure.start();
  const file = path.join(real, 'studio-admin.token');
  const admin = fs.readFileSync(file, 'utf8').trim();
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const request = (route, role = 'read-test', body) => fetch(url + route, {
    headers: { authorization: 'Bearer ' + role },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  });
  assert.equal((await fetch(url + '/v1/workspace')).status, 401);
  assert.equal((await (await request('/v1/workspace')).json()).readOnly, true);
  assert.equal((await (await request('/v1/workspace', admin)).json()).readOnly, false);
  assert.equal((await request('/healthz')).status, 200);
  assert.equal((await request('/v1/workspace/page', 'read-test', { query:'hello' })).status, 200);
  assert.equal((await request('/v1/status')).status, 403);
  for (const endpoint of ['/v1/retain', '/v1/tools/kook_retain', '/v1/tools/kook_forget', '/v1/recall']) {
    assert.equal((await request(endpoint, 'read-test', {})).status, 403);
  }
  for (const endpoint of ['/v1/rebuild', '/v1/tools/kook_rebuild']) {
    assert.equal((await request(endpoint, admin, {})).status, 422);
    assert.equal((await request(endpoint, admin, { dryRun: true })).status, 200);
  }
  assert.equal((await request('/v1/retain', admin, { text: 'sample-body' })).status, 200);
  const log = fs.readFileSync(path.join(real, 'diag.jsonl'), 'utf8');
  assert.match(log, /http_operation.*kook_retain/);
  assert.doesNotMatch(log, /read-test|sample-body/);
  assert.equal(log.includes(admin), false);
} finally {
  await secure.stop();
  fs.rmSync(real, { recursive: true, force: true });
}
console.log('✓ 本机默认登录、只读令牌、管理权限、预检门槛和审计脱敏');
