import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, readRecovery, resolveKey } from '../plugin/lib/core.js';

export function manageRecovery(dir, command, args) {
  const folder = path.join(dir, 'recovery');
  if (fs.existsSync(folder) && !fs.lstatSync(folder).isDirectory()) throw new Error('备份路径必须为本地目录');
  if (command === 'recovery-list' || command === 'recovery-prune') {
    const prune = command === 'recovery-prune';
    if (prune ? !/^--days [1-9]\d{0,4}( --apply)?$/.test(args.join(' ')) : args.length)
      throw new Error('清理使用 recovery-prune --days N [--apply]，默认仅预览');
    const apply = prune && args[2] === '--apply';
    const cutoff = Date.now() - Number(args[1]) * 86400000;
    const records = [];
    for (const entry of fs.existsSync(folder) ? fs.readdirSync(folder, { withFileTypes: true }) : []) {
      const match = /^(index|memory)-(\d{13})-[a-f0-9]{12}\.kmb$/.exec(entry.name);
      if (!entry.isFile() || !match) continue;
      const file = path.join(folder, entry.name);
      const created = Number(match[2]);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || (prune && Math.max(created, stat.mtimeMs) >= cutoff)) continue;
      records.push({
        id: entry.name.slice(0, -4),
        type: match[1],
        createdAt: new Date(created).toISOString(),
        bytes: stat.size,
      });
      if (apply) fs.unlinkSync(file);
    }
    return { records, deleted: apply ? records.length : 0, preview: prune && !apply };
  }
  const restore = command === 'recovery-restore';
  if (
    !['recovery-export', 'recovery-verify', 'recovery-restore'].includes(command) ||
    args.length !== (command === 'recovery-verify' ? 1 : 2)
  )
    throw new Error('请提供备份编号，导出或演练还需指定新路径');
  const key = resolveKey(loadConfig({}, dir, { initialize: false }));
  const archive = readRecovery(dir, key, args[0]);
  const index = archive.type === 'index';
  const body = index ? archive.data.index : JSON.stringify(archive.data) + '\n';
  if (typeof body !== 'string') throw new Error('备份内容无效');
  if (restore && !index) throw new Error('恢复演练只接受索引备份，单条记忆请使用 recovery-export');
  const output = { id: archive.id, type: archive.type, verified: true, bytes: Buffer.byteLength(body) };
  if (command === 'recovery-verify') return output;
  const write = (file, data) => {
    fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx' });
    if (!fs.readFileSync(file).equals(Buffer.from(data))) throw new Error('回读结果与备份不一致');
  };
  if (restore) {
    fs.mkdirSync(args[1], { mode: 0o700 });
    write(path.join(args[1], 'index.jsonl'), body);
    write(path.join(args[1], 'state.json'), JSON.stringify(archive.data.state || {}, null, 2) + '\n');
  } else write(args[1], body);
  return { ...output, message: '已离线导出明文，请妥善保管。未更改活动索引或频道。' };
}
