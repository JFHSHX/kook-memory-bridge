import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { handleDsh } from './dsh-autosave.js';
import { collectTurns, turnEvent } from './dsh-capture.js';
import { dshEnabled, watchStateFile } from './dsh-config.js';
import { diag, loadConfig, readJson, writePrivate } from './core.js';

// DSH 没有 Codex 那样的 notify 钩子，用会话存储监视器代替触发源：
// 扫描数据目录同级的 sessions/（可用 KOOK_DSH_SESSIONS_HOME 覆盖）下的
// session.v4.jsonl.zstd，把 completed 回合喂给与 Codex 版相同的捕获管线。
// 首次见到某个会话文件时锚定到当前 seq，永不补抓历史。
const ACTIVE_WINDOW_MS = 30 * 60 * 1000;
let running = false;

export function sessionsRoot(dir) {
  return path.resolve(process.env.KOOK_DSH_SESSIONS_HOME || path.resolve(dir, '..', 'sessions'));
}

function sessionFiles(root) {
  const files = [];
  const push = (key, file) => {
    try {
      const stat = fs.statSync(file);
      if (stat.isFile()) files.push({ key, file, mtimeMs: stat.mtimeMs });
    } catch { /* 不可读的会话跳过 */ }
  };
  let slugs = [];
  try { slugs = fs.readdirSync(root); } catch { return files; }
  for (const slug of slugs) {
    push(slug, path.join(root, slug, 'session.v4.jsonl.zstd'));
    let dirs = [];
    try { dirs = fs.readdirSync(path.join(root, slug)); } catch { continue; }
    for (const name of dirs) push(slug + '/' + name, path.join(root, slug, name, 'session.v4.jsonl.zstd'));
  }
  return files;
}

function decompressRecords(file) {
  const text = zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8');
  const records = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { records.push(JSON.parse(line)); } catch { /* 坏行跳过 */ }
  }
  return records;
}

function loadState(dir) {
  const state = readJson(watchStateFile(dir));
  return state && typeof state === 'object' && !Array.isArray(state) ? state : {};
}

export async function scanOnce(dir) {
  const cfg = loadConfig({}, dir, { initialize: false });
  if (!dshEnabled(cfg)) return { ok: true, status: 'disabled' };
  const root = sessionsRoot(dir);
  const state = loadState(dir);
  const sessions = { ...(state.sessions || {}) };
  const lastScanMs = Date.parse(state.lastScanAt || '') || 0;
  const nowMs = Date.now();
  let scanned = 0,
    captured = 0,
    skipped = 0;
  for (const entry of sessionFiles(root)) {
    const known = Number.isInteger(sessions[entry.key]);
    // 只处理上次扫描后有改动或近期活跃的文件；冷文件不反复解压。
    const fresh = entry.mtimeMs >= lastScanMs - 5000 || nowMs - entry.mtimeMs <= ACTIVE_WINDOW_MS;
    if (!fresh) continue;
    let records;
    try { records = decompressRecords(entry.file); } catch { skipped++; continue; }
    scanned++;
    let maxSeq = -1;
    for (const record of records) {
      const seq = Number(record?.seq);
      if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
    }
    if (maxSeq < 0) continue;
    if (!known || maxSeq < sessions[entry.key]) {
      // 首次见到（或文件被重写、seq 回退）：锚定当前位置，不补抓历史。
      sessions[entry.key] = maxSeq;
      continue;
    }
    const { turns, watermark } = collectTurns(records, sessions[entry.key]);
    if (watermark > sessions[entry.key]) sessions[entry.key] = watermark;
    for (const turn of turns) {
      const result = await handleDsh(dir, turnEvent(turn));
      if (result?.status === 'saved' || result?.status === 'duplicate') captured++;
    }
  }
  try {
    writePrivate(
      watchStateFile(dir),
      JSON.stringify({ ...state, sessions, root, lastScanAt: new Date(nowMs).toISOString() }) + '\n',
    );
  } catch { /* 状态写入失败不致命 */ }
  diag(dir, 'dsh_scan', { scanned, captured, skipped, tracked: Object.keys(sessions).length });
  return { ok: true, root, scanned, captured, skipped, tracked: Object.keys(sessions).length };
}

// 长驻进程入口（MCP 服务器）：启动时立即扫一次，补上下线期间结束的回合，之后按间隔轮询。
export async function startDshWatcher(dir, { intervalMs = Number(process.env.KOOK_DSH_WATCH_INTERVAL_MS || 60000) } = {}) {
  if (running) return { started: false };
  running = true;
  const tick = async () => {
    try { await scanOnce(dir); } catch { /* 监视失败不致命 */ }
  };
  await tick();
  const timer = setInterval(() => { void tick(); }, intervalMs);
  timer.unref?.();
  return { started: true, intervalMs };
}
