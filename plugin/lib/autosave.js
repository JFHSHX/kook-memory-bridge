import fs from 'node:fs';
import path from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';
import { assertBankId } from './banks.js';
import { bridgeClient } from './bridge-client.js';
import { normalizeFactText } from './capture-quality.js';
import { CAPTURE_PROFILES } from './capture-profiles.js';
import { codexStatus, eventFile, outbox, pendingFiles } from './codex-config.js';
import {
  API_BASE,
  cacheExists,
  channelList,
  decryptBody,
  diag,
  encryptBody,
  loadConfig,
  readJson,
  readMemory,
  readState,
  pullAdditions,
  requireChannel,
  resolveKey,
  writePrivate,
} from './core.js';
import { deviceIdentity } from './devices.js';
import { dshEnabled, dshEventsFile } from './dsh-config.js';
import { withCodexLock } from './retain-lock.js';
import { retainDocument } from './retain.js';

export const load = (dir) => ({ ...loadConfig({}, dir, { initialize: false }), dataDir: dir });
const now = () => new Date().toISOString();

// Each source owns its queue and status. Only the delivery implementation is shared.
function note(dir, field, status, extra = {}, harness = 'codex') {
  const value = { at: now(), status, ...extra };
  const file = harness === 'dsh' ? dshEventsFile(dir) : eventFile(dir);
  const events = { ...readJson(file), [field]: value };
  if (status === 'saved' || extra.saved > 0) events.lastSavedAt = value.at;
  writePrivate(file, JSON.stringify(events) + '\n');
  diag(dir, (harness === 'dsh' ? 'dsh_' : 'codex_') + (field === 'lastTurn' ? 'capture' : 'sync'), {
    status,
    ...extra,
  });
  return { ...value, pending: pendingFiles(dir, harness).length };
}

// Direct clients already possess a bank key. A coordinated client must never need that key.
function queueContext(cfg, dir, remote) {
  const device = deviceIdentity(cfg, dir, true);
  const bank = assertBankId(cfg.bank || 'default');
  let key, destination;
  if (remote) {
    destination = [cfg.bridgeURL || process.env.KOOK_BRIDGE_URL];
    const file = path.join(dir, 'codex-queue.key');
    if (!fs.existsSync(file)) fs.writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 });
    key = fs.readFileSync(file);
    if (key.length !== 32) throw new Error('本地队列密钥无效');
  } else {
    key = resolveKey(cfg);
    const state = readState(dir);
    requireChannel(cfg, state);
    destination = [cfg.apiBase || API_BASE, channelList(cfg, state), cfg.channels?.exp || null];
  }
  // Bind pending writes to the original bank, device and destination, even if the directory is copied.
  const scope = JSON.stringify([device.id, bank, destination]);
  const fileFor = (summary, profile) =>
    createHmac('sha256', key)
      .update(
        JSON.stringify([
          scope,
          summary.deviceScope,
          normalizeFactText(summary.text),
          ...(profile === 'dsh' ? ['dsh'] : []),
        ]),
      )
      .digest('hex') + '.kmb';
  return { key, bank, fileFor };
}

function enqueue(dir, ctx, summary, profile = 'codex') {
  const name = ctx.fileFor(summary, profile);
  const file = path.join(outbox(dir, profile), name);
  if (fs.existsSync(file)) return name;
  if (pendingFiles(dir, profile).length >= 100) return null;
  fs.mkdirSync(outbox(dir, profile), { recursive: true, mode: 0o700 });
  const body = JSON.stringify({ ...summary, mentionedAt: now(), profile });
  writePrivate(file, encryptBody(body, ctx.key));
  return name;
}

async function deliver(cfg, dir, remote, ctx, name, profile) {
  const file = path.join(outbox(dir, profile), name);
  const item = JSON.parse(decryptBody(fs.readFileSync(file, 'utf8'), ctx.key));
  if ((item.profile ?? 'codex') !== profile || name !== ctx.fileFor(item, profile)) return 'mismatch';
  const spec = CAPTURE_PROFILES[profile];
  const args = {
    bank: ctx.bank,
    text: item.text,
    deviceScope: item.deviceScope,
    mentionedAt: item.mentionedAt,
    tags: spec.tags,
    factType: spec.factType,
    mode: spec.mode,
    metadata: spec.metadata,
  };
  const result = remote
    ? await remote([{ name: 'kook_retain', description: '' }])[0].execute(args)
    : await retainDocument(cfg, dir, args);
  if (!result.ok || (!result.count && !result.duplicates?.length)) throw new Error('未确认写入');
  if (!remote && result.count && !readMemory(dir).some((r) => r.msgId === result.msgId))
    throw new Error('云端已写入，本地索引待核对');
  fs.unlinkSync(file);
  return result.count ? 'saved' : 'duplicate';
}

// Never retry an uncertain direct write against a stale index. A concurrent edit,
// deletion, bad key or interrupted manual retain needs review before any replay.
async function processQueue(cfg, dir, summary, profile, pendingOnly) {
  const remote = bridgeClient(cfg);
  const legacy = pendingFiles(dir, 'codex');
  const possibleLegacy = legacy.length > 0;
  const ctx =
    (summary || possibleLegacy || pendingFiles(dir, profile).length) && queueContext(cfg, dir, remote);
  if (possibleLegacy) migrateDsh(dir, ctx, legacy);
  const previous = pendingFiles(dir, profile);
  if (pendingOnly && !previous.length) return { status: 'idle', pending: 0 };
  const name = summary && enqueue(dir, ctx, summary, profile);
  if (summary && !name) return note(dir, 'lastTurn', 'queue-full', {}, profile);
  let current = name && 'queued',
    added = 0,
    status = 'coordinated',
    saved = 0,
    duplicates = 0;
  try {
    if (!remote && (!name || previous.length || !cacheExists(dir))) {
      ({ status, added } = await pullAdditions(cfg, dir));
      if (status === 'review') return note(dir, name ? 'lastTurn' : 'lastSync', 'review', {}, profile);
    }
    const batch = [...new Set([name, ...previous].filter(Boolean))].slice(0, 10);
    for (const file of batch) {
      // A slow pull may have outlived the opt-in. Do not send after a pause.
      if (!enabled(dir, load(dir), profile)) return { status: 'disabled' };
      const result = await deliver(cfg, dir, remote, ctx, file, profile);
      if (file === name) current = result;
      if (result === 'saved') saved++;
      if (result === 'duplicate') duplicates++;
      if (result === 'mismatch') status = 'review';
    }
  } catch {
    status = 'retry';
  }
  return note(dir, name ? 'lastTurn' : 'lastSync', current || status, { added, saved, duplicates }, profile);
}

// The experimental DSH branch stored both profiles under the old Codex filename.
// Only migrate authenticated items for this exact device, bank and destination.
// Keep the legacy Codex naming convention, including unlabelled dev.5 records.
function migrateDsh(dir, ctx, names) {
  for (const name of names) {
    const from = path.join(outbox(dir), name);
    let item;
    try {
      item = JSON.parse(decryptBody(fs.readFileSync(from, 'utf8'), ctx.key));
    } catch {
      continue;
    }
    if (item?.profile !== 'dsh' || ctx.fileFor(item, 'codex') !== name) continue;
    const to = path.join(outbox(dir, 'dsh'), ctx.fileFor(item, 'dsh'));
    fs.mkdirSync(outbox(dir, 'dsh'), { recursive: true, mode: 0o700 });
    if (!fs.existsSync(to)) fs.renameSync(from, to);
    else if (fs.readFileSync(from).equals(fs.readFileSync(to))) fs.unlinkSync(from);
  }
}

function enabled(dir, cfg, profile, startup = false) {
  if (profile === 'dsh') return dshEnabled(cfg, dir);
  const status = codexStatus(dir, cfg);
  return status.enabled && (!startup || status.autoSync);
}

function runCapture(dir, profile, summary, { startup = false, pendingOnly = false } = {}) {
  return withCodexLock(dir, async () => {
    const cfg = load(dir);
    if (!enabled(dir, cfg, profile, startup)) return { status: 'disabled' };
    const field = summary ? 'lastTurn' : 'lastSync';
    if (summary?.skipped) return note(dir, field, summary.skipped, {}, profile);
    try {
      return await processQueue(cfg, dir, summary, profile, pendingOnly);
    } catch {
      return note(dir, field, 'configuration-error', {}, profile);
    }
  });
}

export function submitCapture(dir, profile, summary) {
  return runCapture(dir, profile, summary);
}

export async function syncCapture(dir, profile, options = {}) {
  if (options.startup && !enabled(dir, load(dir), profile, true)) return;
  return runCapture(dir, profile, undefined, options);
}
