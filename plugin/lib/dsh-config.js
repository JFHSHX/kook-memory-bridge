import path from 'node:path';
import { readJson } from './core.js';
import { deviceIdentity } from './devices.js';
import { pendingFiles } from './codex-config.js';

// DSH 自动保存复用 Codex 版的队列、锁与投递管线；事件文件与监视状态独立。
export const dshEventsFile = (dir) => path.join(dir, 'dsh-events.json');
export const watchStateFile = (dir) => path.join(dir, 'dsh-watch-state.json');

// 闸门与进程内插件的 autoCapture 开关一致；dshAutoSave=false 或环境变量可单独关闭。
export function dshEnabled(cfg) {
  return cfg?.autoCapture === true && cfg?.dshAutoSave !== false && process.env.KOOK_DSH_AUTOSAVE !== '0';
}

export function dshStatus(dir, cfg) {
  try {
    const device = deviceIdentity(cfg, dir);
    const enabled = dshEnabled(cfg);
    const log = readJson(dshEventsFile(dir));
    const watch = readJson(watchStateFile(dir));
    return {
      enabled,
      switch: enabled
        ? 'autoCapture'
        : cfg?.autoCapture === true
          ? 'dshAutoSave-off'
          : 'autoCapture-off',
      device: device.name || (device.id && '设备-' + device.id.slice(0, 6)),
      pending: pendingFiles(dir).length,
      lastTurn: log.lastTurn,
      lastSavedAt: log.lastSavedAt,
      watch: watch.lastScanAt
        ? { lastScanAt: watch.lastScanAt, sessions: Object.keys(watch.sessions || {}).length, root: watch.root || null }
        : null,
    };
  } catch {
    return { enabled: false, error: 'unreadable' };
  }
}
