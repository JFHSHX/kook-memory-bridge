import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export function readDerivedCache(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data?.entries && typeof data.entries === 'object') return data;
  } catch { /* 缺失或损坏时重新生成 */ }
  return { version: 1, entries: {} };
}
async function acquireDerivedCacheWriteLock(file) {
  const lock = `${file}.lock`;
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      const fd = fs.openSync(lock, 'wx', 0o600);
      fs.closeSync(fd);
      return () => { try { fs.unlinkSync(lock); } catch { /* 锁已被 stale 清理 */ } };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      try {
        // 锁只覆盖同步的合并/原子改名；进程崩溃留下的旧锁可恢复。
        if (Date.now() - fs.statSync(lock).mtimeMs > 10000) { fs.unlinkSync(lock); continue; }
      } catch { /* 另一进程已释放 */ }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
  throw new Error('派生缓存写入锁等待超时');
}

/** 网络请求可并发，最终短临界区重新读取并合并，避免不同 bank/进程互相覆盖。 */
export async function writeDerivedCache(file, cache) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const release = await acquireDerivedCacheWriteLock(file);
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const latest = readDerivedCache(file);
    const merged = { ...cache, entries: { ...(latest.entries || {}), ...(cache.entries || {}) } };
    fs.writeFileSync(tmp, JSON.stringify(merged), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* 已改名 */ }
    release();
  }
}
