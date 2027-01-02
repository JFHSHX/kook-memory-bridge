import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

// 同一个 index.jsonl 的提交串行化。不同数据目录和模型抽取互不阻塞。
// 锁目录只含一个带 PID 的唯一文件，回收死进程时只删除实际读到的那个文件。
function tryAcquire(lock, token) {
  try {
    fs.mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    try {
      const files = fs.readdirSync(lock);
      if (!files.length) {
        // 创建目录和写入 PID 之间有极短的空窗。
        if (Date.now() - fs.statSync(lock).mtimeMs < 30000) return false;
      } else {
        const owner = /^(\d+)-[0-9a-f-]{36}$/.exec(files[0]);
        if (files.length !== 1 || !owner) throw new Error(path.basename(lock) + ' 内容异常，请检查数据目录');
        try { process.kill(Number(owner[1]), 0); return false; }
        catch (err) { if (err.code !== 'ESRCH') return false; }
        fs.unlinkSync(path.join(lock, files[0]));
      }
      fs.rmdirSync(lock);
    } catch (err) {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(err.code)) throw err;
    }
    return false;
  }
  fs.writeFileSync(token, '', { mode: 0o600, flag: 'wx' });
  return true;
}

async function withDirectoryLock(dir, filename, task, timeoutMs = 120000) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = path.join(dir, filename);
  const token = path.join(lock, process.pid + '-' + randomUUID());
  const deadline = Date.now() + timeoutMs;
  while (!tryAcquire(lock, token)) {
    if (Date.now() >= deadline) throw new Error('等待同一数据目录的 ' + filename + ' 超时，请稍后重试');
    await delay(20 + Math.random() * 30);
  }
  try { return await task(); }
  finally {
    fs.unlinkSync(token);
    fs.rmdirSync(lock);
  }
}

// A retain request may acquire the shorter commit lock, never the reverse.
export const withRetainLock = (dir, task, timeout) => withDirectoryLock(dir, 'retain.lock', task, timeout);
export const withDshScanLock = (dir, task) => withDirectoryLock(dir, 'dsh-scan.lock', task);
export const withCodexLock = (dir, task) => withDirectoryLock(dir, 'codex.lock', task);
export const withIndexLock = (dir, task) => withDirectoryLock(dir, 'index.lock', task);

// Resolve aliases to the channel message ID first. Keep the read, revision check,
// remote write and local commit together, without blocking unrelated messages.
export function withMessageLock(dir, msgId, task) {
  const id = createHash('sha256').update(String(msgId)).digest('hex');
  const filename = 'message-' + id + '.lock';
  // Separate local workspaces under one user may share a channel. Keep the
  // data-directory lock as well for clients which share a mounted workspace.
  const shared = path.join(os.homedir(), '.cache', 'kook-memory-bridge', 'locks');
  return withDirectoryLock(shared, filename, () => path.resolve(dir) === path.resolve(shared)
    ? task() : withDirectoryLock(dir, filename, task, 25000), 25000);
}
