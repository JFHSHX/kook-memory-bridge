import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writePrivate } from './core.js';
import { deviceIdentity } from './devices.js';

const begin = '# >>> kook-memory-bridge Codex notify >>>';
const end = '# <<< kook-memory-bridge Codex notify <<<';
const script = fileURLToPath(new URL('../bin/codex-notify.js', import.meta.url));
const configFile = () =>
  path.join(path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), '.codex')), 'config.toml');

function registration(dir) {
  const file = configFile();
  let contents = '';
  try {
    if (!fs.lstatSync(file).isFile()) throw new Error('请先检查 Codex 配置文件，不能自动编辑符号链接或目录');
    contents = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const eol = contents.includes('\r\n') ? '\r\n' : '\n';
  const bom = contents.startsWith('\uFEFF') ? '\uFEFF' : '';
  const args = [process.execPath, script, '--data-dir', path.resolve(dir)];
  const block = [begin, 'notify = ' + JSON.stringify(args), end, ''].join(eol);
  const raw = contents.slice(bom.length);
  // Never replace a user notification or a block belonging to another binary / data directory.
  const owned = raw.startsWith(block);
  const rest = owned ? raw.slice(block.length) : raw;
  const conflict =
    rest.includes(begin) || rest.includes(end) || /^\s*(?:notify|"notify"|'notify')\s*(?:=|\.)/m.test(rest);
  return { file, contents, block, rest, bom, installed: owned && !conflict, conflict };
}

// A later "status" or "uninstall" may run outside the shell that set KOOK_MEMORY_HOME.
export function registeredDataDir() {
  try {
    const raw = fs.readFileSync(configFile(), 'utf8').replace(/^\uFEFF/, '');
    const [first, line] = raw.split(/\r?\n/, 2);
    if (first !== begin || !line.startsWith('notify = ')) return;
    const args = JSON.parse(line.slice(9));
    const dir = args[3];
    if (typeof dir === 'string' && path.isAbsolute(dir) && registration(dir).installed) return dir;
  } catch {
    /* No usable registration. */
  }
}

export function configureNotify(dir, install) {
  const reg = registration(dir);
  if (reg.conflict)
    throw new Error(
      '发现其他 notify 或已修改的配置块，已保留原文件。请从原安装目录卸载或手动核对 config.toml',
    );
  if (reg.installed === install) return false;
  fs.mkdirSync(path.dirname(reg.file), { recursive: true, mode: 0o700 });
  if (registration(dir).contents !== reg.contents) throw new Error('Codex 配置已变化，请重新运行');
  writePrivate(reg.file, reg.bom + (install ? reg.block : '') + reg.rest);
  return true;
}

export const outbox = (dir, profile = 'codex') =>
  path.join(dir, profile === 'dsh' ? 'dsh-outbox' : 'codex-outbox');
export const eventFile = (dir) => path.join(dir, 'codex-events.json');
export function pendingFiles(dir, profile = 'codex') {
  try {
    return fs.readdirSync(outbox(dir, profile)).filter((f) => /^[a-f0-9]{64}\.kmb$/.test(f));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

export function codexStatus(dir, cfg) {
  try {
    const { installed, conflict } = registration(dir);
    const device = deviceIdentity(cfg, dir);
    const enabled = installed && cfg.codexAutoSave !== false && process.env.KOOK_CODEX_AUTOSAVE !== '0';
    const log = readJson(eventFile(dir));
    return {
      installed,
      conflict,
      enabled,
      autoSync: enabled && cfg.codexAutoSync !== false,
      device: device.name || (device.id && '设备-' + device.id.slice(0, 6)),
      pending: pendingFiles(dir).length,
      lastTurn: log.lastTurn,
      lastSync: log.lastSync,
      lastSavedAt: log.lastSavedAt,
    };
  } catch {
    return { enabled: false, error: 'unreadable' };
  }
}
