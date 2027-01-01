import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { writeMemory, writeState, readMemory } from '../lib/core.js';
import { createHttpServer } from '../lib/http-server.js';
import { workspaceSnapshot } from '../lib/workspace.js';
import { enrichHints } from '../lib/hint-cache.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-scopes-'));
const cfg = {
  bank: 'hidden',
  httpReadToken: 'legacy',
  httpReadBanks: ['a'],
  httpReaders: [
    { token: 'review', banks: ['a'] },
    { token: 'other', banks: ['hidden'] },
  ],
};
const workspace = { dir, cfg };
const service = createHttpServer({ workspace, tools: [], port: 0, authToken: 'admin' });
const now = Date.now;
try {
  assert.throws(
    () => createHttpServer({ workspace: { dir, cfg: { httpReaders: [{ token: 'oops' }] } } }),
    /非空/,
  );
  assert.throws(() => createHttpServer({ workspace: { dir, cfg: { ...cfg, httpReadBanks: null } } }), /非空/);
  assert.throws(
    () => createHttpServer({ workspace: { dir, cfg: { ...cfg, httpReadToken: 'review' } } }),
    /重复/,
  );
  const rows = [
    {
      id: 'a1',
      bank: 'a',
      text: 'Atlas 检索',
      ts: 1,
      metadata: { duplicateOf: 'hidden-row' },
      links: [{ target: 'hidden-row' }],
    },
    { id: 'a2', bank: 'a', kind: 'observation', text: '未授权来源', sourceMemoryIds: ['hidden-row'], ts: 2 },
    {
      id: 'a3',
      bank: 'a',
      kind: 'mental_model',
      modelId: 'demo',
      text: '允许查看',
      payload: { basedOn: ['hidden-row'] },
    },
    { id: 'hidden-row', bank: 'hidden', text: '绝密正文' },
    { id: 'hidden-model', bank: 'hidden', kind: 'mental_model', modelId: 'hidden-model', text: '绝密模型' },
  ];
  writeMemory(dir, rows);
  writeState(dir, { cacheCount: 5 });
  const { url } = await service.start();
  const request = (name, token, body) =>
    fetch(url + '/v1/workspace' + name, {
      headers: { authorization: 'Bearer ' + token },
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
    });
  assert.equal((await (await request('', 'admin')).json()).index.total, 5);
  for (const token of ['review', 'legacy']) {
    for (const q of [
      '',
      '?projection=graph',
      '?projection=detail&id=a1',
      '?projection=detail&id=a2',
      '?projection=detail&modelId=demo',
      '?projection=detail&id=hidden-row',
      '?projection=detail&modelId=hidden-model',
    ]) {
      const response = await request(q, token);
      const data = await response.json();
      assert.doesNotMatch(JSON.stringify(data), /hidden|绝密/);
      if (!q) {
        assert.equal(data.bank, 'a');
        assert.deepEqual(data.banks, [{ id: 'a', count: 2 }]);
        assert.equal(data.index.total, 3);
        assert.equal(data.index.lastRebuildEntries, null);
      }
    }
    assert.equal((await request('?bank=hidden', token)).status, 403);
    assert.equal((await request('/page', token, { bank: 'hidden', allowed: ['hidden'] })).status, 403);
    assert.equal((await (await request('/page', token, { query: '绝密' })).json()).total, 0);
  }
  assert.equal((await (await request('', 'other')).json()).bank, 'hidden');
  console.log('✓ 授权库隔离覆盖列表、统计、详情、关系、模型、搜索、越权参数和多会话缓存');
  const detail = () => workspaceSnapshot(workspace, 'a', { projection: 'detail', id: 'a1' }).memory;
  assert.equal(detail().retrieval, undefined);
  await enrichHints({}, dir, readMemory(dir), { local: true, bank: 'a', apply: true, limit: 1 });
  assert.ok(detail().retrieval?.keywords?.length);
  rows[0].text = '最新正文';
  const start = Date.now();
  rows[0].retrieval = {
    validFrom: new Date(start + 2000).toISOString(),
    validUntil: new Date(start + 3000).toISOString(),
  };
  writeMemory(dir, rows);
  Date.now = () => start;
  assert.equal(detail().text, '最新正文');
  assert.equal(detail().state, 'future');
  Date.now = () => start + 2000;
  assert.equal(detail().state, undefined);
  Date.now = () => start + 3000;
  assert.equal(detail().state, 'inactive');
  Date.now = () => start;
  assert.equal(detail().state, 'future');
  console.log('✓ 索引、派生提示、事实生效与过期、时钟回拨均触发快照失效');
} finally {
  Date.now = now;
  if (service.server.listening) await service.stop();
  fs.rmSync(dir, { recursive: true, force: true });
}
