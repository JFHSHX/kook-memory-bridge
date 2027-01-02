import fs from 'node:fs';
import path from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';
import { assertBankId } from './banks.js';
import { bridgeClient } from './bridge-client.js';
import { normalizeFactText } from './capture-quality.js';
import { summarizeCodex } from './codex-capture.js';
import { codexStatus, configureNotify, eventFile, outbox, pendingFiles } from './codex-config.js';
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
  rebuildCache,
  requireChannel,
  resolveKey,
  resolveToken,
  writePrivate,
} from './core.js';
import { deviceIdentity } from './devices.js';
import { dshEventsFile } from './dsh-config.js';
import { withCodexLock } from './retain-lock.js';
import { retainDocument } from './retain.js';

export const load = (dir) => ({ ...loadConfig({}, dir, { initialize: false }), dataDir: dir });
const now = () => new Date().toISOString();

// harness: 'codex' 写 codex-events.json，'dsh' 写 dsh-events.json；队列与投递共用。
export function note(dir, field, status, extra = {}, harness = 'codex') {
  const value = { at: now(), status, ...extra };
  const file = harness === 'dsh' ? dshEventsFile(dir) : eventFile(dir);
  const events = { ...readJson(file), [field]: value };
  if (status === 'saved' || extra.saved > 0) events.lastSavedAt = value.at;
  writePrivate(file, JSON.stringify(events) + '\n');
  diag(dir, (harness === 'dsh' ? 'dsh_' : 'codex_') + (field === 'lastTurn' ? 'capture' : 'sync'), { status, ...extra });
  return { ...value, pending: pendingFiles(dir).length };
}

// 捕获档案：同一条加密队列里按 profile 区分写入标签与元数据；旧队列项没有 profile，按 codex 处理。
export const CAPTURE_PROFILES = {
  codex: {
    tags: ['#codex', '#auto-capture'],
    factType: 'experience',
    mode: 'verbatim',
    metadata: { harness: 'codex', capture: 'codex-turn-v1' },
  },
  dsh: {
    tags: ['#dsh', '#auto-capture'],
    factType: 'experience',
    mode: 'verbatim',
    metadata: { harness: 'dsh', capture: 'dsh-turn-v1' },
  },
};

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
  const fileFor = (summary) =>
    createHmac('sha256', key)
      .update(JSON.stringify([scope, summary.deviceScope, normalizeFactText(summary.text)]))
      .digest('hex') + '.kmb';
  return { key, bank, fileFor };
}

function enqueue(dir, ctx, summary, profile = 'codex') {
  const name = ctx.fileFor(summary);
  const file = path.join(outbox(dir), name);
  if (fs.existsSync(file)) return name;
  if (pendingFiles(dir).length >= 100) return null;
  fs.mkdirSync(outbox(dir), { recursive: true, mode: 0o700 });
  const body = JSON.stringify({ ...summary, mentionedAt: now(), profile });
  writePrivate(file, encryptBody(body, ctx.key));
  return name;
}

async function pullAdditions(cfg, dir) {
  const preview = await rebuildCache(cfg, dir, { dryRun: true, incremental: true });
  const diff = preview.diff;
  if (
    !preview.ok ||
    !preview.previewId ||
    !diff ||
    diff.localOnly.count ||
    diff.updated.count ||
    diff.duplicateLocalIds
  )
    return { status: 'review', added: 0 };
  if (!diff.added.count && cacheExists(dir)) return { status: 'current', added: 0 };
  await rebuildCache(cfg, dir, { expectedPreview: preview.previewId, incremental: true });
  return { status: 'synced', added: diff.added.count };
}

async function deliver(cfg, dir, remote, ctx, name) {
  const file = path.join(outbox(dir), name);
  const item = JSON.parse(decryptBody(fs.readFileSync(file, 'utf8'), ctx.key));
  if (name !== ctx.fileFor(item)) return 'mismatch';
  const profile = CAPTURE_PROFILES[item.profile] || CAPTURE_PROFILES.codex;
  const args = {
    bank: ctx.bank,
    text: item.text,
    deviceScope: item.deviceScope,
    mentionedAt: item.mentionedAt,
    tags: profile.tags,
    factType: profile.factType,
    mode: profile.mode,
    metadata: profile.metadata,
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
export async function processQueue(cfg, dir, summary, profile = 'codex') {
  const remote = bridgeClient(cfg);
  const previous = pendingFiles(dir);
  const ctx = (summary || previous.length) && queueContext(cfg, dir, remote);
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
      const result = await deliver(cfg, dir, remote, ctx, file);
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

export async function handleCodex(dir, event) {
  const summary = summarizeCodex(event);
  return withCodexLock(dir, async () => {
    const cfg = load(dir);
    if (!codexStatus(dir, cfg).enabled) return { status: 'disabled' };
    if (summary.skipped) return note(dir, 'lastTurn', summary.skipped);
    try {
      return await processQueue(cfg, dir, summary);
    } catch {
      return note(dir, 'lastTurn', 'configuration-error');
    }
  });
}

export async function syncCodex(dir, { startup = false } = {}) {
  const cfg = load(dir);
  if (startup && !codexStatus(dir, cfg).autoSync) return;
  return withCodexLock(dir, async () => {
    const status = codexStatus(dir, cfg);
    if (!status.enabled || (startup && !status.autoSync)) return { status: 'disabled' };
    try {
      return await processQueue(cfg, dir);
    } catch {
      return note(dir, 'lastSync', 'configuration-error');
    }
  });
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
