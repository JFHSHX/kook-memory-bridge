import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { readJson } from './core.js';
import { deviceIdentity } from './devices.js';
import { pendingFiles } from './codex-config.js';

export const dshEventsFile = (dir) => path.join(dir, 'dsh-events.json');
export const watchStateFile = (dir) => path.join(dir, 'dsh-watch-state.json');
export const pauseFile = (dir) => path.join(dir, 'dsh.pause');
export const sessionsRoot = (dir) =>
  path.resolve(process.env.KOOK_DSH_SESSIONS_HOME || path.resolve(dir, '..', 'sessions'));

// autoCapture by itself belongs to the in-process DSH plugin. Never opt its users into reading session files.
export function dshEnabled(cfg, dir) {
  return (
    cfg?.dshAutoSave === true &&
    cfg.autoCapture !== false &&
    process.env.KOOK_DSH_AUTOSAVE !== '0' &&
    !(dir && fs.existsSync(pauseFile(dir)))
  );
}

// Node 20 has no built-in Zstd. Only use a trusted absolute executable, never a shell or the working directory.
export function decoder() {
  if (typeof zlib.zstdDecompressSync === 'function') return 'native';
  const file = process.env.KOOK_DSH_ZSTD_PATH ?? '/usr/bin/zstd';
  if (!path.isAbsolute(file)) return null;
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

export function watchProblem(dir) {
  if (!decoder()) return 'zstd-unavailable';
  try {
    const root = sessionsRoot(dir);
    if (!fs.statSync(root).isDirectory()) return 'sessions-unavailable';
    fs.accessSync(root, fs.constants.R_OK | fs.constants.X_OK);
  } catch {
    return 'sessions-unavailable';
  }
}

export function dshStatus(dir, cfg) {
  try {
    const device = deviceIdentity(cfg, dir);
    const configured = cfg.dshAutoSave === true;
    const active = dshEnabled(cfg, dir);
    const error = active ? watchProblem(dir) : undefined;
    const log = readJson(dshEventsFile(dir));
    const watch = readJson(watchStateFile(dir));
    return {
      configured,
      enabled: active && !error,
      paused: fs.existsSync(pauseFile(dir)),
      error,
      device: device.name || (device.id && '设备-' + device.id.slice(0, 6)),
      pending: pendingFiles(dir, 'dsh').length,
      lastTurn: log.lastTurn,
      lastSync: log.lastSync,
      lastSavedAt: log.lastSavedAt,
      watch: watch.lastScanAt
        ? {
            lastScanAt: watch.lastScanAt,
            sessions: Object.keys(watch.sessions || {}).length,
            status: watch.status,
            failed: watch.failed,
          }
        : null,
    };
  } catch {
    return { enabled: false, error: 'unreadable' };
  }
}
