import fs from 'node:fs';
import { load, submitCapture, syncCapture } from './autosave.js';
import { dshStatus } from './dsh-config.js';
import { summarizeDsh, turnEvent } from './dsh-capture.js';

export function handleDsh(dir, event) {
  return submitCapture(dir, 'dsh', summarizeDsh(event));
}

export function syncDsh(dir, options) {
  return syncCapture(dir, 'dsh', options);
}

export async function dshCommand(dir, command) {
  if (command === 'preview') {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(0, 'utf8'));
    } catch {
      throw new Error('请从标准输入传入 JSON：{"inputMessages":[…],"answer":"…"}');
    }
    const event = raw?.type === 'agent-turn-complete' ? raw : turnEvent(raw || {});
    return summarizeDsh(event);
  }
  if (command === 'sync' || command === 'flush') return syncDsh(dir);
  if (command === 'status') return dshStatus(dir, load(dir));
  if (['scan', 'pause', 'resume'].includes(command)) {
    const { scanOnce, setPaused } = await import('./dsh-watch.js');
    return command === 'scan' ? scanOnce(dir) : setPaused(dir, command === 'pause');
  }
  throw new Error('用法：node cli.js dsh status|preview|sync|scan|pause|resume');
}
