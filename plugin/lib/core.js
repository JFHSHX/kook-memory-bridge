import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createCipheriv, createDecipheriv, randomBytes, scryptSync,
} from 'node:crypto';
import { encodeUnit, decodeUnit, normalizeUnit } from './units.js';
import { applyDefense } from './defense.js';

export const MAX_TEXT = 3500;
export const API_BASE = 'https://www.kookapp.cn/api/v3';
const PREFIX = 'kmb1:';

export function resolveDataDir(config = {}) {
  const dir = config.dataDir || process.env.KOOK_MEMORY_HOME
    || path.join(os.homedir(), '.dsh', 'kook-memory');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function readJson(file, fallback = {}) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, value) {
  writePrivate(file, JSON.stringify(value, null, 2) + '\n');
}

function writePrivate(file, data) {
  const temp = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, data, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function loadConfig(config, dir, { initialize = true } = {}) {
  const file = path.join(dir, 'config.json');
  let local = {};
  try {
    local = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!local || typeof local !== 'object' || Array.isArray(local)) throw new Error();
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('无法读取 config.json，请检查权限与 JSON 格式。原文件已保留');
  }
  const cfg = { ...config, ...local };
  if (!initialize) return cfg;
  // 允许离线查阅已有索引，云端读写必须恢复原密钥，不能静默换钥。
  const existing = cacheExists(dir) || fs.existsSync(path.join(dir, 'state.json')) || local.createdAt;
  if (existing && (cfg.passphrase ? !cfg.kdfSalt : !cfg.key)) return cfg;
  if (!cfg.key && !cfg.passphrase) {
    local.key = randomBytes(32).toString('hex');
    local.createdAt ||= new Date().toISOString();
    writeJson(file, local);
    cfg.key = local.key;
  }
  if (cfg.passphrase && !cfg.kdfSalt) {
    local.kdfSalt = randomBytes(16).toString('hex');
    writeJson(file, local);
    cfg.kdfSalt = local.kdfSalt;
  }
  return cfg;
}

export function readState(dir) { return readJson(path.join(dir, 'state.json'), {}); }
export function writeState(dir, state) { writeJson(path.join(dir, 'state.json'), state); }

export function resolveToken(cfg) {
  const token = cfg.botToken || process.env.KOOK_BOT_TOKEN || '';
  if (!token) throw new Error('未配置 KOOK botToken：填入 ~/.dsh/kook-memory/config.json，或设置 KOOK_BOT_TOKEN');
  return token;
}

export function resolveChannel(cfg, state = {}) {
  if (cfg.channels?.memory && cfg.channelId && String(cfg.channels.memory) !== String(cfg.channelId)) {
    throw new Error('channelId 与 channels.memory 指向不同频道，请统一配置');
  }
  return String(cfg.channels?.memory || cfg.channelId || process.env.KOOK_CHANNEL_ID || state.channelId || '').trim();
}

export function requireChannel(cfg, state) {
  const channelId = resolveChannel(cfg, state);
  if (!channelId) throw new Error('尚未确定 KOOK 文字频道：先运行 kook_status 自动发现，或在 config.json 填 channelId');
  return channelId;
}

/**
 * 多频道路由：按 unit 的 kind/documentId 决定目标频道。
 * mental_model 与其分块（documentId 以 mental-model: 开头）→ channels.mental；
 * experience 记忆 → channels.exp；其余 → 主频道。未配置对应频道时全部回落主频道。
 */
export function channelKindFor(unit = {}) {
  const documentId = String(unit.documentId || '');
  if (unit.kind === 'mental_model' || (unit.modelId && documentId.startsWith('mental-model:'))) return 'mental';
  if ((unit.kind || 'memory') === 'memory' && unit.factType === 'experience') return 'exp';
  return 'memory';
}

export function channelFor(cfg, unit) {
  const kind = channelKindFor(unit);
  const primary = resolveChannel(cfg);
  return String(cfg?.channels?.[kind] || primary).trim();
}

export function channelList(cfg, state = {}) {
  const list = [resolveChannel(cfg, state)];
  for (const key of ['mental', 'exp']) {
    const value = String(cfg?.channels?.[key] || '').trim();
    if (value) list.push(value);
  }
  return [...new Set(list.filter(Boolean))];
}

export function resolveKey(cfg) {
  if (cfg.passphrase) {
    if (!/^(?:[a-f0-9]{2})+$/i.test(String(cfg.kdfSalt || ''))) throw new Error('请恢复原 kdfSalt（hex）');
    return scryptSync(String(cfg.passphrase), Buffer.from(cfg.kdfSalt, 'hex'), 32,
      { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  }
  if (!/^[a-f0-9]{64}$/i.test(String(cfg.key || ''))) throw new Error('请恢复原 KOOK 记忆密钥，必须是 64 位 hex（32 字节）');
  return Buffer.from(cfg.key, 'hex');
}

function encryptPayload(text, key, prefix) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return prefix + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

export function encryptBody(text, key) { return encryptPayload(text, key, PREFIX); }
export function encryptUnit(unit, key) { return encryptPayload(encodeUnit(unit), key, 'kmb2:'); }

export function decryptBody(blob, key) {
  const text = String(blob);
  const prefix = text.startsWith('kmb2:') ? 'kmb2:' : (text.startsWith(PREFIX) ? PREFIX : '');
  if (!prefix) throw new Error('不是 kmb1/kmb2 密文');
  const raw = Buffer.from(text.slice(prefix.length), 'base64');
  if (raw.length < 29) throw new Error('密文过短或已损坏');
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

export function normalizeTags(tags) {
  const list = Array.isArray(tags) ? tags : (tags ? [tags] : []);
  const out = list.map(String).map(s => s.trim()).filter(Boolean)
    .map(s => s.startsWith('#') ? s : `#${s}`);
  return out.length ? [...new Set(out)] : ['#fact'];
}

export function dateOf(ts = Date.now()) { return new Date(ts).toISOString().slice(0, 10); }

function publicTags(tags) {
  const list = normalizeTags(tags);
  if (list.some(tag => /[\r\n]/.test(tag))) throw new Error('明文标签不能换行');
  return applyDefense(list.join(' '), { action: 'block' }).text;
}

// 新格式：元数据明文，正文密文。KOOK 客户端可直接按日期/标签浏览。
export function formatMemoryMessage(entry, text, key) {
  const date = entry.date || dateOf(entry.ts);
  const header = `[${date}] ${publicTags(entry.tags)}`;
  return `${header}\n${encryptBody(text, key)}`;
}

export const KOOK_UNIT_MESSAGE_LIMIT = 3900;

export function formatUnitMessage(input, key) {
  const unit = normalizeUnit(input);
  const date = input.date || dateOf(unit.mentionedAt);
  const wire = `[${date}] ${publicTags(unit.tags)}\n${encryptUnit(unit, key)}`;
  if (wire.length > KOOK_UNIT_MESSAGE_LIMIT) throw new Error(`单元加密后 ${wire.length} 字符超过 KOOK 安全传输预算 ${KOOK_UNIT_MESSAGE_LIMIT}，请缩小文本或 payload`);
  return wire;
}

/** 自动记忆优先保留正文和因果边；仅按传输预算裁掉可重建的弱链接，并留下裁剪计数。 */
export function fitUnitToKook(input, key, { protectedLinks = 0 } = {}) {
  const original = normalizeUnit(input);
  const rank = { temporal: 0, entity: 1, semantic: 2 };
  const removable = original.links.map((link, index) => ({ index, rank: rank[link.type] }))
    .filter(item => item.index >= protectedLinks && item.rank !== undefined)
    .sort((a, b) => a.rank - b.rank || b.index - a.index);
  const removed = new Set();
  let lastError;
  for (let count = 0; count <= removable.length; count++) {
    if (count) removed.add(removable[count - 1].index);
    const candidate = normalizeUnit({
      ...original,
      links: original.links.filter((link, index) => !removed.has(index)),
      metadata: { ...original.metadata, ...(count ? { linkPruned: count } : {}) },
    });
    try { formatUnitMessage(candidate, key); return candidate; }
    catch (error) {
      if (!/安全传输预算/.test(String(error?.message || error))) throw error;
      lastError = error;
    }
  }
  // 只有检索提示可以退化。明确的状态、失效日期和用户手工私有标签必须保留。
  const hints = original.retrieval;
  if (hints?.keywords || hints?.aliases || hints?.topics || hints?.purpose) {
    const { status, validUntil } = hints;
    return fitUnitToKook({
      ...original, retrieval: { status, validUntil }, metadata: { ...original.metadata, hintsPruned: true },
    }, key, { protectedLinks });
  }
  throw lastError;
}

/** 正文本身超出预算时：按码点把正文拆成多段，逐段实测加密后的 wire 长度，
 * 保证每段各自低于预算。子单元共享 documentId 与因果边，携带 metadata.splitIndex/splitTotal；
 * temporal/entity/semantic 弱链接可重建，不随切分携带。 */
export function splitUnitBody(input, key) {
  const unit = normalizeUnit(input);
  const weak = new Set(['temporal', 'entity', 'semantic']);
  const base = normalizeUnit({ ...unit, links: (unit.links || []).filter(link => !weak.has(link.type)) });
  const points = Array.from(base.text || '');
  if (points.length < 2) throw new Error('正文过短仍超出传输预算，无法切分；请缩短文本或 payload');
  const target = KOOK_UNIT_MESSAGE_LIMIT - 8;
  const wireOf = (chunk, index, total) => formatUnitMessage({
    ...base, text: chunk,
    metadata: { ...base.metadata, splitIndex: index, splitTotal: total },
  }, key).length;
  const head = points.slice(0, 1).join('');
  const sample = Math.min(10, points.length);
  const perChar = Math.max((wireOf(points.slice(0, sample).join(''), 0, 1) - wireOf(head, 0, 1)) / Math.max(1, sample - 1), 0.01);
  let maxChars = Math.max(1, Math.floor(1 + (target - wireOf(head, 0, 1)) / perChar));
  for (;;) {
    const chunks = [];
    for (let i = 0; i < points.length; i += maxChars) chunks.push(points.slice(i, i + maxChars).join(''));
    let allFit = true;
    for (const [i, chunk] of chunks.entries()) {
      if (!chunk.trim()) continue;
      try { wireOf(chunk, i, chunks.length); } catch { allFit = false; break; }
    }
    if (allFit) {
      const kept = chunks.filter(chunk => chunk.trim());
      return kept.map((chunk, i) => normalizeUnit({
        ...base, text: chunk,
        metadata: { ...base.metadata, splitIndex: i, splitTotal: kept.length },
      }));
    }
    if (maxChars <= 1) throw new Error('正文无法在传输预算内切分');
    maxChars = Math.max(1, Math.floor(maxChars * 0.85));
  }
}

/** 传输预算内的落库形态：整体可行 → 原样；超限 → 裁可重建弱链接（linkPruned 计数）；
 * 仍超限且 allowSplit → 把正文拆成多条各自可行的子单元；否则保持原有的严格报错。 */
export function fitOrSplitUnit(input, key, { allowSplit = false } = {}) {
  const unit = normalizeUnit(input);
  const overBudget = error => /安全传输预算/.test(String(error?.message || error));
  try { formatUnitMessage(unit, key); return { units: [unit] }; }
  catch (error) { if (!overBudget(error)) throw error; }
  let fitted;
  let lastError;
  try { fitted = fitUnitToKook(unit, key); return { units: [fitted], linkPruned: Number(fitted.metadata?.linkPruned) || 0 }; }
  catch (error) { if (!overBudget(error)) throw error; lastError = error; }
  if (!allowSplit) throw lastError;
  return { units: splitUnitBody(unit, key) };
}

// 同时兼容早期“整条消息只有 kmb1 密文”的格式。
export function parseMemoryMessage(content, key) {
  const raw = String(content || '').trim();
  if (raw.startsWith(PREFIX)) return { date: '', tags: [], text: decryptBody(raw, key), legacy: true };
  const split = raw.indexOf('\n');
  const header = split >= 0 ? raw.slice(0, split) : '';
  const body = split >= 0 ? raw.slice(split + 1).trim() : '';
  const match = header.match(/^\[(\d{4}-\d{2}-\d{2})\]\s*(.*)$/);
  if (!match || !/^kmb[12]:/.test(body)) throw new Error('无法识别 KOOK 记忆消息格式');
  const plain = decryptBody(body, key);
  const structured = body.startsWith('kmb2:');
  const unit = structured ? decodeUnit(plain) : null;
  if (structured && !unit) throw new Error('kmb2 结构化载荷无效');
  const tags = normalizeTags(unit?.tags || match[2].match(/#[^\s#]+/g) || []);
  return {
    date: match[1], tags, text: unit ? unit.text : plain,
    unit: unit ? { ...unit, tags } : null, legacy: false, structured,
  };
}

export async function kookCall(cfg, endpoint, { method = 'POST', body, query } = {}) {
  const token = resolveToken(cfg);
  const url = new URL(String(cfg.apiBase || API_BASE).replace(/\/$/, '') + endpoint);
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, String(v));
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    throw new Error(`KOOK 网络请求失败（${endpoint}）：${error?.cause?.code || error?.message || error}`);
  }
  if (!res.ok) throw new Error(`KOOK HTTP ${res.status}（${endpoint}），请检查网络与 apiBase`);
  const json = await res.json();
  if (json.code !== 0) throw new Error(`KOOK code=${json.code} ${json.message || ''}（${endpoint}）`);
  return json.data;
}

export const kook = {
  me: cfg => kookCall(cfg, '/user/me', { method: 'GET' }),
  guilds: cfg => kookCall(cfg, '/guild/list', { method: 'GET', query: { page_size: 100 } }),
  channels: (cfg, guildId) => kookCall(cfg, '/channel/list', { method: 'GET', query: { guild_id: guildId } }),
  send: (cfg, channelId, content) => kookCall(cfg, '/message/create', {
    body: { type: 9, target_id: channelId, content },
  }),
  edit: (cfg, msgId, content) => kookCall(cfg, '/message/update', { body: { msg_id: msgId, content } }),
  del: (cfg, msgId) => kookCall(cfg, '/message/delete', { body: { msg_id: msgId } }),
  pin: (cfg, channelId, msgId) => kookCall(cfg, '/message/pin', { body: { msg_id: msgId, target_id: channelId } }),
  unpin: (cfg, channelId, msgId) => kookCall(cfg, '/message/unpin', { body: { msg_id: msgId, target_id: channelId } }),
  view: (cfg, msgId) => kookCall(cfg, '/message/view', { method: 'GET', query: { msg_id: msgId } }),
  list: (cfg, channelId, opts = {}) => kookCall(cfg, '/message/list', {
    method: 'GET',
    query: { target_id: channelId, page_size: opts.pageSize || 50, ...(opts.msgId ? { msg_id: opts.msgId, flag: opts.flag || 'before' } : {}) },
  }),
};

export function readMemory(dir) {
  const file = path.join(dir, 'index.jsonl');
  let rows = [];
  try {
    rows = fs.readFileSync(file, 'utf8').split('\n').filter(line => line.trim())
      .map((line, i) => {
        try {
          const row = JSON.parse(line);
          if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error();
          return row;
        } catch {
          throw new Error(`索引第 ${i + 1} 条无效，请运行 kook_rebuild 预检并恢复`);
        }
      });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return rows.map((e, i) => ({
    ...e,
    id: e.id || `legacy-${e.msgId || e.message_id || i}`,
    msgId: String(e.msgId || e.message_id || ''),
    ts: Number(e.ts || e.createdAt || Date.now()),
    tags: normalizeTags(e.tags),
    text: String(e.text || ''),
    date: e.date || dateOf(Number(e.ts || Date.now())),
    bank: e.bank || 'default', kind: e.kind || 'memory', factType: e.factType || e.fact_type || 'world',
    documentId: e.documentId || e.document_id || null,
    occurredStart: e.occurredStart || e.occurred_start || null,
    occurredEnd: e.occurredEnd || e.occurred_end || null,
    mentionedAt: e.mentionedAt || e.mentioned_at || null,
    entities: Array.isArray(e.entities) ? e.entities : [], links: Array.isArray(e.links) ? e.links : [],
    proofCount: Number(e.proofCount || e.proof_count || 1),
  }));
}

export function writeMemory(dir, rows) {
  const file = path.join(dir, 'index.jsonl');
  writePrivate(file, rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
}

export function appendMemory(dir, entry) {
  fs.appendFileSync(path.join(dir, 'index.jsonl'), JSON.stringify(entry) + '\n', { mode: 0o600 });
}

export function cacheExists(dir) { return fs.existsSync(path.join(dir, 'index.jsonl')); }

function cacheStamp(dir) {
  const s = fs.statSync(path.join(dir, 'index.jsonl'), { bigint: true, throwIfNoEntry: false });
  return s && `${s.ino}:${s.mtimeNs}:${s.size}`;
}

/**
 * 从 KOOK 全量重建缓存。只有完整分页结束后才原子替换 index.jsonl；
 * 中途网络失败不会破坏旧缓存。id 永远等于 msgId，因此换机/重建后定位不变。
 */
export async function rebuildCache(cfg, dir, { pageSize = 50, maxPages = 200, dryRun = false, allowEmpty = false } = {}) {
  if (![pageSize, maxPages].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('分页参数必须是正整数');
  const previous = cacheStamp(dir);
  const state = readState(dir);
  requireChannel(cfg, state);
  const channels = channelList(cfg, state);
  const key = resolveKey(cfg);
  const seen = new Map();
  for (const channelId of channels) {
    let cursor = '';
    for (let page = 0; page < maxPages; page++) {
      const data = await kook.list(cfg, channelId, { pageSize, msgId: cursor, flag: 'before' });
      const items = data?.items;
      if (!Array.isArray(items) || items.some(item => !item?.id || typeof item.content !== 'string')) {
        throw new Error('KOOK 分页响应不完整，重建已中止且旧缓存未改动');
      }
      for (const item of items) seen.set(String(item.id), item);
      if (items.length < pageSize) break;
      const oldest = items.reduce((a, b) => Number(a.create_at || 0) <= Number(b.create_at || 0) ? a : b);
      const next = String(oldest.id || '');
      if (!next || next === cursor) throw new Error('KOOK 历史分页游标未前进，重建已中止且旧缓存未改动');
      cursor = next;
      if (page === maxPages - 1) throw new Error(`历史超过 ${maxPages * pageSize} 条，重建已中止且旧缓存未改动`);
    }
  }

  const rows = [];
  const errors = [];
  let nonMemory = 0;
  for (const item of seen.values()) {
    const content = String(item.content || '').trim();
    const looksMemory = /^(?:\[[^\n]*\n)?kmb[12]:/.test(content);
    if (!looksMemory) { nonMemory++; continue; }
    const msgId = String(item.id);
    try {
      const parsed = parseMemoryMessage(content, key);
      const ts = Number(item.create_at || Date.now());
      rows.push({
        ...(parsed.unit || {}),
        id: msgId, msgId, ts,
        date: parsed.date || dateOf(ts),
        tags: parsed.legacy ? ['#fact'] : normalizeTags(parsed.tags),
        text: parsed.text,
        createdAt: new Date(ts).toISOString(),
      });
    } catch (error) {
      errors.push({ msgId, error: String(error?.message || error).slice(0, 160) });
    }
  }
  rows.sort((a, b) => a.ts - b.ts || a.msgId.localeCompare(b.msgId));
  const summary = {
    ok: true, channelId: channels[0], channels, scanned: seen.size, imported: rows.length,
    non_memory: nonMemory, failed: errors.length, errors: errors.slice(0, 10),
    cache: path.join(dir, 'index.jsonl'), dryRun, committed: false,
  };
  let reason = '';
  if (errors.length) reason = `${errors.length} 条记忆解密或解析失败，请检查密钥和消息`;
  else if (cacheStamp(dir) !== previous) reason = '重建期间缓存已改变，请重试';
  else if (!rows.length && previous && !allowEmpty && fs.statSync(summary.cache).size > 0) {
    reason = '远端未读到记忆。确认频道确实为空后才可设置 allowEmpty=true';
  }
  if (reason) {
    summary.ok = false;
    summary.error = `${reason}，旧缓存未改动`;
  }
  if (dryRun) return summary;
  if (!summary.ok) {
    diag(dir, 'rebuild_failed', { scanned: seen.size, failed: errors.length, reason });
    throw new Error(summary.error);
  }
  writeMemory(dir, rows);
  writeState(dir, { ...readState(dir), channelId: channels[0], channels, lastRebuildAt: new Date().toISOString(), cacheCount: rows.length });
  diag(dir, 'rebuild', { channels: channels.length, scanned: seen.size, imported: rows.length, failed: 0 });
  return { ...summary, committed: true };
}

export function scoreEntry(entry, terms, tagFilters, now = Date.now()) {
  const tags = (entry.tags || []).map(t => String(t).toLowerCase());
  if (tagFilters.length && !tagFilters.some(f => tags.some(t => t.includes(f)))) return -1;
  let base = 0.5;
  if (terms.length) {
    const hay = String(entry.text || '').toLowerCase();
    const matched = terms.filter(t => hay.includes(t)).length;
    if (!matched) return -1;
    base = 0.5 + 0.5 * (matched / terms.length);
  }
  const days = Math.max(0, (now - (entry.ts || now)) / 86400000);
  const recency = Math.min(1, Math.max(0.1, 1 - days / 365));
  const proof = Math.min(1, Math.max(0, 0.5 + Math.log(Math.max(1, entry.proofCount || entry.proof_count || 1)) / 10));
  return base * (1 + 0.2 * (recency - 0.5)) * (1 + 0.1 * (proof - 0.5));
}

function queryParts(query, tag) {
  const terms = [];
  const tagFilters = [];
  for (const raw of `${query || ''} ${tag || ''}`.toLowerCase().split(/\s+/)) {
    if (!raw) continue;
    if (raw.startsWith('#')) tagFilters.push(raw.replace(/^#+/, ''));
    else terms.push(raw);
  }
  return { terms, tagFilters };
}

export function recallMemory(dir, { query = '', tag = '', limit = 8, bank = '', factTypes, kinds = ['memory', 'observation'] } = {}) {
  const { terms, tagFilters } = queryParts(query, tag);
  const now = Date.now();
  const kindSet = new Set(kinds);
  const typeSet = factTypes ? new Set(Array.isArray(factTypes) ? factTypes : [factTypes]) : null;
  return readMemory(dir)
    .filter(e => (!bank || e.bank === bank) && kindSet.has(e.kind || 'memory') && (!typeSet || typeSet.has(e.factType)))
    .map(e => ({ e, score: scoreEntry(e, terms, tagFilters, now) }))
    .filter(x => x.score >= 0)
    .sort((a, b) => b.score - a.score || (b.e.ts || 0) - (a.e.ts || 0))
    .slice(0, Math.min(50, Math.max(1, Number(limit) || 8)))
    .map(x => x.e);
}

export function locateMemory(dir, args = {}) {
  const bank = args.bank || 'default';
  const rows = readMemory(dir).filter(e => e.bank === bank && ['memory', 'observation'].includes(e.kind));
  if (args.id) {
    const target = rows.find(e => String(e.id) === String(args.id));
    if (!target) throw new Error(`找不到记忆 id=${args.id}；先用 kook_recall 查询`);
    return { target, msgId: target.msgId };
  }
  if (args.msgId) {
    return { target: rows.find(e => e.msgId === String(args.msgId)) || null, msgId: String(args.msgId) };
  }
  if (args.query && String(args.query).trim()) {
    const [target, other] = recallMemory(dir, { query: args.query, limit: 2, bank });
    if (other) throw new Error('命中多条记忆，请先用 kook_recall 确认 id');
    if (!target) throw new Error('没有命中任何记忆，未执行操作');
    return { target, msgId: target.msgId };
  }
  throw new Error('需要 id、msgId 或 query 之一；推荐先用 kook_recall 获取 id');
}

export function defenseApply(cfg, input) {
  const result = applyDefense(input, {
    action: cfg.defense === false ? 'allow' : (cfg.defense === 'block' ? 'block' : 'redact'),
    promptInjection: cfg.promptInjection || 'off',
  });
  return { ...result, hits: result.matchedTypes, auditHits: result.hits };
}

export function diag(dir, event, fields = {}) {
  try {
    const file = path.join(dir, 'diag.jsonl');
    if (fs.existsSync(file) && fs.statSync(file).size > 1024 * 1024) fs.writeFileSync(file, '');
    fs.appendFileSync(file, JSON.stringify({ ts: Date.now(), event, ...fields }) + '\n', { mode: 0o600 });
  } catch { /* 日志永不致命 */ }
}
