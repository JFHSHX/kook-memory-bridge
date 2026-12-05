import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConsolidationRunner } from '../lib/consolidation-state.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-consolidation-lock-'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
try {
  const runner = new ConsolidationRunner(dir, { lockMs: 40 });
  const active = runner.run('default', () => delay(80));
  await delay(20);
  await assert.rejects(
    new ConsolidationRunner(dir, { lockMs: 1 }).run('other', async () => ({})),
    /consolidation busy: other/,
    '活 PID 的长任务不得被跨 bank 破锁',
  );
  await active;
  assert.equal(fs.existsSync(path.join(dir, 'consolidation.lock')), false);

  await assert.rejects(runner.run('default', async () => { throw new Error('预期失败'); }), /预期失败/);
  await assert.rejects(runner.run('default', async () => ({}), { autoResume: false }), /已暂停/);
  const resumed = await runner.run('default', async () => ({ ok: true }));
  assert.equal(resumed.consolidation.state, 'committed', 'early throw 后也必须释放锁');

  fs.writeFileSync(path.join(dir, 'consolidation.lock'), JSON.stringify({ pid: 99999999, token: 'dead' }));
  const recovered = await new ConsolidationRunner(dir).run('default', async () => ({ ok: true }));
  assert.equal(recovered.consolidation.state, 'committed', '死 PID 锁应原子接管');

  fs.writeFileSync(path.join(dir, 'consolidation-state.json'), '{broken');
  const corrupt = new ConsolidationRunner(dir);
  assert.equal(corrupt.status().state, 'failed');
  const measured = await corrupt.run('default', async () => ({ ok: true }), {
    facts: [{ text: 'Foo Bar' }, { text: 'foo bar' }],
  });
  assert.equal(measured.consolidation.duplicates, 1, 'dedup 指标必须来自真实 facts');
  console.log('✓ 跨 bank 单飞、活锁保护、失败释放、死锁接管、损坏状态恢复和真实 dedup 指标');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
