import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { __internals } from '../lib/index.js';
import { createMock } from '../../mock/kook-mock.js';
import { kook, formatUnitMessage, resolveKey, rebuildCache, readMemory } from '../lib/core.js';
import { workspaceSnapshot } from '../lib/workspace.js';
import { selectView } from '../lib/fact-state.js';
import { enrichHints } from '../lib/hint-cache.js';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-evidence-'));
const mock = createMock();
try {
  const cfg = {
    dataDir: dir,
    apiBase: 'http://127.0.0.1:' + (await mock.listen()) + '/api/v3',
    botToken: 'demo',
    key: '63'.repeat(32),
    channelId: 'test',
    queryPlanner: 'off',
    embeddingProvider: 'none',
  };
  const tools = __internals.buildTools(cfg);
  const run = (name, args) => tools.find((def) => def.name === 'kook_' + name).execute(args);
  const send = async (unit) => (await kook.send(cfg, 'test', formatUnitMessage(unit, resolveKey(cfg)))).msg_id;
  const pair = [];
  for (let i = 0; i < 30; i++) {
    const row = {
      text: '北极星 Atlas 导出批次 ' + i + ' 使用蓝色面板',
      documentId: 'demo-' + i,
      privateTags: ['#project/atlas' + i],
    };
    const id = await send(row);
    const obs = await send({ ...row, text: '结论 ' + row.text, factType: 'observation' });
    pair.push({ id, obs });
  }
  const foreign = await send({ bank: 'other', text: 'Atlas 导出批次 0 使用蓝色面板' });
  const ended = await send({ text: 'Atlas 导出批次 0 使用蓝色面板', retrieval: { status: 'ended' } });
  await rebuildCache(cfg, dir);
  const workspace = { cfg, dir };
  const detail = (id, bank = 'default') =>
    workspaceSnapshot(workspace, bank, { projection: 'detail', id }).memory;
  const visible = () =>
    selectView(readMemory(dir), { injection: true }).filter((r) => r.kind === 'observation');
  assert.equal(visible().length, 0);
  for (const { id, obs } of pair) {
    const record = detail(obs);
    assert.equal(record.state, 'unverified');
    assert.deepEqual(
      record.evidenceCandidates.map((r) => r.id),
      [id],
    );
    assert.equal(
      workspaceSnapshot(workspace, 'default', { projection: 'detail', id: obs }, undefined, true).memory
        .evidenceCandidates,
      undefined,
    );
  }
  assert.equal(visible().length, 0);
  const { obs, id } = pair[0];
  const proof = (id, bank) => ({ id, revision: detail(id, bank).revision });
  const act = (action, sources) =>
    run('edit', { id: obs, expectedRevision: detail(obs).revision, evidence: { action, sources } });
  for (const source of [proof(foreign, 'other'), proof(ended), proof(obs)])
    await assert.rejects(act('link', [source]), /来源无效/);
  const first = proof(id);
  await act('dismiss', [first]);
  assert.equal(detail(obs).evidenceCandidates.length, 0);
  await act('reset');
  assert.equal(detail(obs).evidenceCandidates.length, 1);
  await act('link', [first]);
  assert.equal(visible().length, 1);
  assert.equal(detail(obs).origin, 'linked');
  await rebuildCache(cfg, dir);
  await enrichHints(cfg, dir, readMemory(dir), { apply: true, local: true, limit: 1 });
  assert.equal(detail(obs).state, undefined);
  await act('undo');
  assert.equal(detail(obs).state, 'unverified');
  await act('link', [first]);
  await run('edit', { id: obs, text: '更新后的结论' });
  assert.equal(detail(obs).state, 'unverified');
  await act('link', [first]);
  await run('edit', { id, text: '事实已经更正' });
  assert.equal(detail(obs).state, 'stale');
  assert.equal(visible().length, 0);
  await act('undo');
  await assert.rejects(act('link', [first]), /已变更/);
  await act('link', [proof(id), proof(pair[1].id)]);
  assert.equal(visible().length, 1);
  await run('forget', { id: pair[1].id });
  assert.equal(detail(obs).state, 'stale');
  assert.equal(visible().length, 0);
  await act('undo');
  const stale = proof(id);
  await kook.edit(cfg, id, formatUnitMessage({ text: '其他终端已更正' }, resolveKey(cfg)));
  await assert.rejects(act('link', [stale]), /已变化/);
  console.log('✓ 30 组观察候选不自动采信，驳回、撤销、同库多证据、修订变化、远端变化、删除和重建均受保护');
} finally {
  await mock.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
