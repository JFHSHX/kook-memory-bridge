import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { __internals } from '../lib/index.js';
import { readMemory } from '../lib/core.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-auto-wiring-'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const realFetch = globalThis.fetch;
let sequence = 0;
globalThis.fetch = async input => {
  const url = new URL(String(input));
  if (url.pathname.endsWith('/message/list')) return { ok: true, json: async () => ({ code: 0, data: { items: [] } }) };
  if (url.pathname.endsWith('/message/create')) {
    sequence++;
    return { ok: true, json: async () => ({ code: 0, data: { msg_id: 'auto-' + sequence, msg_timestamp: Date.now() } }) };
  }
  throw new Error('unexpected ' + url.href);
};
let auto;
try {
  const config = {
    dataDir: dir, botToken: 'mock', channelId: 'channel-1', key: randomBytes(32).toString('hex'),
    autoConsolidate: true, autoConsolidateThreshold: 2, autoConsolidateIntervalMs: 0,
  };
  auto = __internals.getAutoConsolidation(config);
  auto.start();
  const retain = __internals.buildTools(config).find(tool => tool.name === 'kook_retain');
  assert.equal((await retain.execute({ text: '第一条自动整合事实', mode: 'chunks' })).count, 1);
  await delay(20);
  assert.equal(auto.status().pending, 1);
  assert.equal((await retain.execute({ text: '第二条自动整合事实', mode: 'chunks' })).count, 1);
  const deadline = Date.now() + 3000;
  while (!auto.status().lastSuccessAt && !auto.status().lastError && Date.now() < deadline) await delay(10);
  assert.ok(auto.status().lastSuccessAt, '生产回调状态: ' + JSON.stringify(auto.status()));
  assert.equal(auto.status().pending, 0);
  assert.equal(auto.status().totalRuns, 1);
  const rows = readMemory(dir);
  assert.equal(rows.filter(row => row.kind === 'memory').length, 2, 'raw facts 不得被自动整合修改');
  assert.ok(rows.filter(row => row.kind === 'observation').length >= 2);
  await retain.execute({ bank: 'project-a', text: '甲项目每周一开会', mode: 'chunks' });
  await retain.execute({ bank: 'project-b', text: '乙项目每周二开会', mode: 'chunks' });
  const until = Date.now() + 3000;
  while (auto.status().pending && Date.now() < until) await delay(10);
  assert.deepEqual(auto.status().pendingByBank, {});
  for (const bank of ['project-a', 'project-b']) {
    assert.equal(readMemory(dir).filter(r => r.bank === bank && r.kind === 'observation').length, 1);
  }
  console.log('✓ 两条 retain 触发一次生产 kook_consolidate，raw facts 保持不变');
} finally {
  auto?.stop();
  globalThis.fetch = realFetch;
  fs.rmSync(dir, { recursive: true, force: true });
}
