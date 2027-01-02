import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { handleDsh, syncDsh } from './dsh-autosave.js';
import { collectTurns, turnEvent } from './dsh-capture.js';
import { decoder, dshEnabled, pauseFile, sessionsRoot, watchProblem, watchStateFile } from './dsh-config.js';
import { withDshScanLock } from './retain-lock.js';
import { diag, loadConfig, readJson, writePrivate } from './core.js';

export { sessionsRoot };
const hash = (text) => createHash('sha256').update(text).digest('hex');
const stamp = (s) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':');
const config = (dir) => loadConfig({}, dir, { initialize: false });
const limit = 64 * 1024 * 1024;
const fileName = 'session.v4.jsonl.zstd';
const terminal = new Set([
  'saved',
  'duplicate',
  'queued',
  'opt-out',
  'sensitive',
  'unsupported',
  'no-outcome',
]);

// Enumerate the two DSH layouts. Never follow a workspace or session symlink outside the configured root.
function sessionFiles(root) {
  const files = [];
  function visit(base, depth) {
    for (const item of fs.readdirSync(base, { withFileTypes: true })) {
      const file = path.join(base, item.name);
      if (item.isDirectory() && depth < 2) visit(file, depth + 1);
      else if (depth && item.name === fileName && item.isFile())
        files.push({ file, key: hash(path.relative(root, file)) });
    }
  }
  visit(root, 0);
  return files;
}

function recordsAt(file, stat) {
  if (stat.size > limit) throw new Error('session-too-large');
  const input = fs.readFileSync(file);
  const tool = decoder();
  let bytes;
  if (tool === 'native') {
    // Node 22 can return only the first concatenated frame. Later runtimes
    // may consume all valid frames in one call and leave trailing junk.
    const chunks = [];
    let offset = 0,
      total = 0;
    while (offset < input.length) {
      if (total >= limit) throw new Error('session-too-large');
      const { buffer, engine } = zlib.zstdDecompressSync(input.subarray(offset), {
        maxOutputLength: limit - total,
        info: true,
      });
      const count = engine.bytesWritten;
      if (!Number.isSafeInteger(count) || count < 1 || count > input.length - offset || !buffer.length)
        throw new Error('partial-frame');
      // Multi-frame logs may have thousands of tiny outputs backed by full-size zlib slabs.
      chunks.push(count === input.length ? buffer : Buffer.from(buffer));
      total += buffer.length;
      offset += count;
    }
    bytes = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
  } else {
    const result = spawnSync(tool, ['-q', '-d', '-c'], { input, timeout: 15000, maxBuffer: limit });
    if (result.status !== 0 || result.error) throw new Error('decompress-failed');
    bytes = result.stdout;
  }
  // A half-written frame or invalid JSON must be retried, never silently dropped.
  if (stamp(fs.statSync(file)) !== stamp(stat)) throw new Error('changed-during-scan');
  const rows = new TextDecoder('utf-8', { fatal: true })
    .decode(bytes)
    .split('\n')
    .filter((s) => s.trim())
    .map((s) => JSON.parse(s));
  if (!rows.length || rows.some((r) => !r || typeof r !== 'object')) throw new Error('invalid-session');
  for (const row of rows) {
    if (typeof row.seq === 'string' && /^\d+$/.test(row.seq)) row.seq = Number(row.seq);
    if (
      ['turn/start', 'turn/end', 'user/message', 'assistant/message'].includes(row.type) &&
      (!Number.isSafeInteger(row.seq) || row.seq < 0)
    )
      throw new Error('invalid-sequence');
  }
  return rows;
}

async function readSession(dir, entry, prior, baseline, stats) {
  const stat = fs.lstatSync(entry.file);
  if (!stat.isFile()) throw new Error('invalid-session');
  const fingerprint = stamp(stat);
  if (prior?.stamp === fingerprint && !baseline) return prior;
  const records = recordsAt(entry.file, stat);
  stats.scanned++;
  const id = records.find((r) => r.type === 'session')?.data?.id;
  const sid = id ? hash(String(id)) : undefined;
  const seq = records.reduce((n, r) => (Number.isSafeInteger(r.seq) ? Math.max(n, r.seq) : n), -1);
  const replaced = prior && (seq < prior.seq || (prior.sid && sid !== prior.sid));
  // Baseline the *whole root* at opt-in/resume. A session created afterwards may already
  // contain a completed first turn by the time the next poll begins.
  if (baseline || prior?.anchor || replaced) return { sid, seq, floor: seq, stamp: fingerprint };
  const next = { sid, seq: prior?.seq ?? -1, floor: prior?.floor ?? -1 };
  const { turns, endSequences, watermark } = collectTurns(records, next.seq, next.floor);
  for (const [i, turn] of turns.entries()) {
    const result = await handleDsh(dir, turnEvent(turn));
    // Only advance after an acknowledged write, durable enqueue or intentional filter.
    if (!terminal.has(result.status)) {
      stats.failed++;
      stats.error = result.status;
      return next;
    }
    next.seq = endSequences[i];
    if (result.status === 'saved') stats.captured++;
    else if (result.status === 'duplicate') stats.duplicates++;
    else if (result.status === 'queued') stats.queued++;
    else stats.filtered++;
  }
  return { ...next, seq: watermark, stamp: fingerprint };
}

function saveState(dir, state) {
  writePrivate(watchStateFile(dir), JSON.stringify(state) + '\n');
}

async function scanLocked(dir, { resume = false } = {}) {
  const cfg = config(dir);
  const previous = readJson(watchStateFile(dir)) || {};
  if (!dshEnabled(cfg, resume ? undefined : dir)) {
    if (previous.rootKey && !previous.reset) saveState(dir, { ...previous, reset: true });
    return { ok: true, status: 'disabled' };
  }
  const root = sessionsRoot(dir);
  const problem = watchProblem(dir);
  if (problem) return { ok: false, error: problem, status: problem };
  const rootKey = hash(fs.realpathSync(root));
  const baseline = resume || previous.reset || previous.rootKey !== rootKey;
  const sessions = baseline ? {} : { ...previous.sessions };
  const stats = { scanned: 0, captured: 0, duplicates: 0, queued: 0, filtered: 0, failed: 0 };
  const files = sessionFiles(root);
  for (const entry of files) {
    const old = sessions[entry.key];
    try {
      sessions[entry.key] = await readSession(dir, entry, old, baseline, stats);
    } catch {
      stats.failed++;
      stats.error ||= 'session-unreadable';
      if (baseline) sessions[entry.key] = { anchor: true };
    }
  }
  const lastScanAt = new Date().toISOString();
  const status = stats.error || (stats.queued ? 'queued' : 'current');
  saveState(dir, { rootKey, sessions, lastScanAt, status, failed: stats.failed });
  const result = { ok: !stats.failed, status, ...stats, tracked: Object.keys(sessions).length };
  diag(dir, 'dsh_scan', result);
  return result;
}

// Separate process-wide scan lock covers read → capture → checkpoint. Queue writes
// serialize independently, so retries and other clients cannot race a state replacement.
export function scanOnce(dir) {
  return withDshScanLock(dir, async () => {
    if (dshEnabled(config(dir), dir)) await syncDsh(dir, { pendingOnly: true });
    return scanLocked(dir);
  });
}

export function setPaused(dir, paused) {
  if (paused) writePrivate(pauseFile(dir), 'paused\n');
  return withDshScanLock(dir, async () => {
    if (paused) return { ok: true, status: 'paused' };
    if (!fs.existsSync(pauseFile(dir))) return { ok: true, status: 'unchanged' };
    const result = await scanLocked(dir, { resume: true });
    if (!result.ok || result.status === 'disabled') return result;
    fs.unlinkSync(pauseFile(dir));
    return { ...result, status: 'resumed' };
  });
}

const running = new Set();
export async function startDshWatcher(
  dir,
  { intervalMs = Number(process.env.KOOK_DSH_WATCH_INTERVAL_MS || 60000) } = {},
) {
  if (running.has(dir)) return { started: false };
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1000 || intervalMs > 2147483647) intervalMs = 60000;
  running.add(dir);
  const tick = async () => {
    try {
      await scanOnce(dir);
    } catch {
      diag(dir, 'dsh_scan', { ok: false, status: 'scan-failed' });
    }
    setTimeout(tick, intervalMs).unref();
  };
  await tick();
  return { started: true, intervalMs };
}
