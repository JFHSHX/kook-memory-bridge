import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';

// A device identity is a retrieval hint, never an authorization boundary.
// Do not send hostnames, usernames or hardware identifiers to KOOK.
export const clientDevice = Symbol('client-device');
const validId = (id) => typeof id === 'string' && /^[a-f0-9]{20}$/.test(id);
const validName = (name) => typeof name === 'string' && /^[\p{L}\p{N}_.-]{1,24}$/u.test(name);
export function deviceIdentity(cfg = {}, dir, create = false) {
  if (cfg[clientDevice]) return cfg[clientDevice];
  const name = process.env.KOOK_DEVICE_NAME || cfg.deviceName || '';
  if (name && !validName(name)) throw new Error('设备别名仅允许 1 至 24 个字母、数字、点、短横线或下划线');
  if (!dir) return { name };
  // Keep the identifier outside the KOOK directory. Copying a bank, or
  // switching between direct and coordinated access, must not clone it.
  const state = process.env.XDG_STATE_HOME;
  const base = state && path.isAbsolute(state) ? state : path.join(os.homedir(), '.local', 'state');
  const file = path.join(base, 'kook-memory-bridge', 'device.id');
  if (create && !fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = file + '.' + randomBytes(6).toString('hex');
    try {
      fs.writeFileSync(tmp, randomBytes(10).toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
      try {
        fs.linkSync(tmp, file);
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  if (!fs.existsSync(file)) return { name };
  const id = fs.readFileSync(file, 'utf8').trim();
  if (!validId(id)) throw new Error('device.id 格式错误，请恢复本机标识');
  return { id, name };
}

export function decodeDevice(header) {
  if (!header) return {};
  let value;
  try {
    value = JSON.parse(Buffer.from(header, 'base64url').toString());
  } catch {}
  if (
    !value ||
    typeof value !== 'object' ||
    (value.id !== undefined && !validId(value.id)) ||
    (value.name && !validName(value.name))
  )
    throw new Error('客户端设备信息无效');
  return { id: value.id, name: value.name || '' };
}

// Strong local cues only. "Local keyword retrieval" is a portable decision.
export function localContext(body) {
  return /(?:^|[^\w/])(?:\/(?:home|root|users|tmp|mnt|opt|var\/folders)\/|~[\\/]|[a-z]:[\\/]|\.codex[\\/])|本机|本电脑|这台(?:电脑|机器|设备)|当前(?:设备|机器|工作区|工作目录)|本地(?:工作区|目录|路径|仓库|分支|电脑|文件路径|环境|安装)|尚未推送|未推送的提交|未提交的改动|(?:on this (?:computer|machine|device)|local (?:checkout|workspace|branch|path))\b/iu.test(
    String(body || ''),
  );
}

export function stampDevice(metadata, device, scope, text) {
  for (const k of ['sourceDevice', 'sourceDeviceName', 'deviceScope']) delete metadata[k];
  if (scope !== undefined && !['auto', 'shared', 'device'].includes(scope)) throw new Error('未知 deviceScope');
  const local = scope === 'device' || (scope !== 'shared' && localContext(text));
  if (device.id) {
    metadata.sourceDevice = device.id;
    if (device.name) metadata.sourceDeviceName = device.name;
  }
  if (local || scope === 'shared') metadata.deviceScope = local ? 'device' : 'shared';
}

export function deviceKey(row) {
  const meta = row?.metadata;
  if (meta?.deviceScope === 'shared') return '';
  if (meta?.deviceScope !== 'device' && !localContext(row?.text)) return '';
  return validId(meta?.sourceDevice) ? meta.sourceDevice : 'unknown';
}

export function provenance(row, device = {}) {
  const name = row?.metadata?.sourceDeviceName;
  const id = row?.metadata?.sourceDevice;
  const known = validId(id);
  const source = known ? (validName(name) ? name : '设备-' + id.slice(0, 6)) : '来源未知';
  return {
    source,
    relation: known ? (device.id === id ? 'here' : 'other') : 'unknown',
    scope: deviceKey(row) ? 'device' : 'shared',
  };
}

export function deviceLabel(info) {
  const scope =
    info.scope === 'device' ? (info.relation === 'here' ? '本机记录' : '其他或未知设备，需另行核实') : '共享';
  return `[${info.source} · ${scope}]`;
}

export const deviceNotice = '设备上的路径、文件和运行状态须在当前工作区核实。路径不存在不能证明文件被删除。';

// A legacy note can mix a portable decision and a historical path. Show
// provenance for topic lookups, but never use it to locate current files.
export function needsLocalVerification(query) {
  return (
    !query ||
    localContext(query) ||
    /继续|接着|恢复工作|路径|在哪|哪里|文件|目录|工作区|本地|电脑|设备|机器|删除|源码|分支|checkout|workspace|folder|directory|\b(?:resume|continue|file|path|deleted)\b/i.test(
      query,
    )
  );
}

// Filter before resolving state, ranking, provider calls and condensation.
// Derived records cannot re-introduce a hidden source. Keep banks separate.
export function deviceRows(rows, device = {}, { allowLegacy = false } = {}) {
  const key = (r, id) => JSON.stringify([r.bank || 'default', String(id)]);
  const hidden = new Set();
  for (const row of rows) {
    if (!['memory', 'observation', 'mental_model'].includes(row.kind || 'memory')) continue;
    const owner = deviceKey(row);
    if (owner === 'unknown' && !row.metadata?.deviceScope && allowLegacy) continue;
    if (owner && owner !== device.id) hidden.add(key(row, row.id || row.msgId));
  }
  if (!hidden.size) return rows;
  for (const kind of ['observation', 'mental_model']) {
    for (const row of rows) {
      if (row.kind !== kind) continue;
      const refs = kind === 'observation' ? row.sourceMemoryIds : row.payload?.basedOn;
      if (refs?.some((id) => hidden.has(key(row, id)))) hidden.add(key(row, row.id || row.msgId));
    }
  }
  return rows.filter((row) => !hidden.has(key(row, row.id || row.msgId)));
}
