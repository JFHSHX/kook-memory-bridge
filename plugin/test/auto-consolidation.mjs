import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AutoConsolidation } from '../lib/auto-consolidation.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-auto-consolidation-'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(check, label, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await sleep(5);
  }
  assert.ok(check(), `等待超时: ${label}`);
}

async function withAuto(name, options, test) {
  const auto = new AutoConsolidation({
    stateFile: path.join(dir, `${name}.json`),
    ...options,
  });
  try {
    await test(auto);
  } finally {
    auto.stop();
  }
}

try {
  const events = [];
  await withAuto('threshold', {
    threshold: 2,
    intervalMs: 0,
    run: async () => ({ created: 1 }),
    onEvent: (event, payload) => events.push({ event, payload }),
  }, async auto => {
    auto.start();
    auto.notify(1);
    assert.equal(auto.status().pending, 1);
    assert.equal(auto.status().totalRuns, 0);
    assert.equal(auto.status().scheduled, false);

    auto.notify(1);
    await waitFor(
      () => auto.status().totalRuns === 1 && !auto.status().running,
      '达到 threshold 后完成一次运行',
    );
    assert.equal(auto.status().pending, 0);
    assert.equal(auto.status().totalFailures, 0);
    assert.ok(auto.status().lastSuccessAt);
    assert.equal(events.filter(item => item.event === 'auto_consolidation_success').length, 1);
  });
  console.log('✓ threshold=2：未达阈值不运行，达到后成功清空 pending');

  let attempts = 0;
  await withAuto('retry', {
    threshold: 2,
    intervalMs: 0,
    backoffMs: 60000,
    maxBackoffMs: 60000,
    run: async () => {
      attempts++;
      if (attempts === 1) throw new Error('模拟整合失败');
      return { created: 1 };
    },
  }, async auto => {
    auto.start();
    auto.notify(2);
    await waitFor(
      () => auto.status().totalFailures === 1 && !auto.status().running,
      '首次运行失败并记录状态',
    );
    const failed = auto.status();
    assert.equal(failed.pending, 2);
    assert.equal(failed.lastError, '模拟整合失败');
    assert.equal(failed.consecutiveFailures, 1);
    assert.ok(Number.isFinite(Date.parse(failed.nextRetryAt)));
    assert.ok(Date.parse(failed.nextRetryAt) > Date.now());

    const result = await auto.run();
    assert.deepEqual(result, { created: 1 });
    assert.equal(attempts, 2);
    assert.equal(auto.status().pending, 0);
    assert.equal(auto.status().lastError, null);
    assert.equal(auto.status().nextRetryAt, null);
    assert.equal(auto.status().consecutiveFailures, 0);
    assert.equal(auto.status().totalRuns, 2);
    assert.equal(auto.status().totalFailures, 1);
  });
  console.log('✓ 失败保留 pending 并记录重试状态，随后可再次成功');

  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let runs = 0;
  const successes = [];
  await withAuto('in-flight', {
    threshold: 2,
    intervalMs: 60000,
    run: async () => {
      runs++;
      await gate;
      return { created: 1 };
    },
    onEvent: (event, payload) => {
      if (event === 'auto_consolidation_success') successes.push(payload);
    },
  }, async auto => {
    auto.start();
    auto.notify(2);
    const completion = auto.run();
    assert.equal(auto.status().running, true);
    assert.equal(auto.status().pending, 2);

    auto.notify(3);
    assert.equal(auto.status().pending, 5);
    assert.equal(runs, 1);
    release();
    await completion;

    assert.equal(auto.status().pending, 3, '只能扣除本次 batch 的 2 条');
    assert.equal(auto.status().totalRuns, 1);
    assert.equal(runs, 1);
    assert.deepEqual(successes.map(({ pending, processed }) => ({ pending, processed })), [
      { pending: 3, processed: 2 },
    ]);
  });
  console.log('✓ 运行期间新增 pending 不会被旧 batch 误减');

  let stoppedRuns = 0;
  await withAuto('stopped', {
    threshold: 1,
    intervalMs: 0,
    run: async () => { stoppedRuns++; },
  }, async auto => {
    auto.start();
    auto.stop();
    const status = auto.notify(3);
    assert.equal(status.pending, 3);
    assert.equal(status.scheduled, false);
    await sleep(30);
    assert.equal(stoppedRuns, 0);
    assert.equal(auto.status().totalRuns, 0);
    assert.equal(auto.status().scheduled, false);
  });
  console.log('✓ stop 后 notify 只累计 pending，不调度运行');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
