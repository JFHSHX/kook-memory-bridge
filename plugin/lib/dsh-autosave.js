import fs from 'node:fs';
import { load, note, processQueue, syncCodex } from './codex-autosave.js';
import { dshEnabled, dshStatus } from './dsh-config.js';
import { summarizeDsh, turnEvent } from './dsh-capture.js';
import { withCodexLock } from './retain-lock.js';

// 对应 handleCodex：同一把锁、同一条加密队列、同一投递管线，只换闸门与事件文件。
export async function handleDsh(dir, event) {
  const summary = summarizeDsh(event);
  return withCodexLock(dir, async () => {
    const cfg = load(dir);
    if (!dshEnabled(cfg)) return { status: 'disabled' };
    if (summary.skipped) return note(dir, 'lastTurn', summary.skipped, {}, 'dsh');
    try {
      return await processQueue(cfg, dir, summary, 'dsh');
    } catch {
      return note(dir, 'lastTurn', 'configuration-error', {}, 'dsh');
    }
  });
}

// 对应 codexCommand。DSH 没有可安装/卸载的 notify 钩子，提供 status/preview/sync/scan。
export async function dshCommand(dir, command) {
  if (command === 'preview') {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(0, 'utf8'));
    } catch {
      throw new Error('请从标准输入传入 JSON：{"inputMessages":[…],"answer":"…"} 或 Codex 通知事件');
    }
    const event = raw?.type === 'agent-turn-complete' ? raw : turnEvent(raw || {});
    return summarizeDsh(event);
  }
  if (command === 'sync' || command === 'flush') return syncCodex(dir);
  if (command === 'status') return dshStatus(dir, load(dir));
  if (command === 'scan') {
    const { scanOnce } = await import('./dsh-watch.js');
    return scanOnce(dir);
  }
  throw new Error('用法：node cli.js dsh status|preview|sync|scan');
}
