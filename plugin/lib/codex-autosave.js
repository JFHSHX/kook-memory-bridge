import fs from 'node:fs';
import { assertBankId } from './banks.js';
import { bridgeClient } from './bridge-client.js';
import { summarizeCodex } from './codex-capture.js';
import { codexStatus, configureNotify } from './codex-config.js';
import { load, submitCapture, syncCapture } from './autosave.js';
import { readState, requireChannel, resolveKey, resolveToken } from './core.js';
import { deviceIdentity } from './devices.js';

export function handleCodex(dir, event) {
  return submitCapture(dir, 'codex', summarizeCodex(event));
}

export function syncCodex(dir, options) {
  return syncCapture(dir, 'codex', options);
}

export async function codexCommand(dir, command) {
  if (command === 'preview') {
    let event;
    try {
      event = JSON.parse(fs.readFileSync(0, 'utf8'));
    } catch {
      throw new Error('请从标准输入传入 Codex 通知 JSON');
    }
    return summarizeCodex(event);
  }
  if (command === 'sync' || command === 'flush') return syncCodex(dir);
  if (command === 'uninstall') return { changed: configureNotify(dir, false), installed: false };
  const cfg = load(dir);
  if (command === 'status') return codexStatus(dir, cfg);
  if (command !== 'install') throw new Error('用法：node cli.js codex install|status|preview|sync|uninstall');
  if (!bridgeClient(cfg)) {
    resolveKey(cfg);
    resolveToken(cfg);
    requireChannel(cfg, readState(dir));
  }
  assertBankId(cfg.bank || 'default');
  deviceIdentity(cfg, dir, true);
  const changed = configureNotify(dir, true);
  return { changed, ...codexStatus(dir, cfg) };
}
