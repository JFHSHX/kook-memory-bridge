import fs from 'node:fs';
import path from 'node:path';
import { scopeKey, scopeVariants } from './consolidation.js';

const norm = value => String(value || '').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
const tokens = value => {
  const text = norm(value);
  const out = new Set(text.match(/[a-z0-9_]+|[\u4e00-\u9fff]/g) || []);
  for (let i = 0; i < text.length - 1; i++) out.add(text.slice(i, i + 2));
  return out;
};
export function similarity(a, b) {
  const left = tokens(a), right = tokens(b);
  if (!left.size || !right.size) return 0;
  const intersection = [...left].filter(token => right.has(token)).length;
  return intersection / (left.size + right.size - intersection);
}
export function deduplicateFacts(facts, { nearDuplicateThreshold = 0.92 } = {}) {
  const groups = [];
  for (const fact of facts) {
    const text = norm(fact.text);
    let group = groups.find(item => item.text === text);
    if (!group) group = groups.find(item => similarity(item.text, text) >= nearDuplicateThreshold);
    if (group) { group.members.push(fact); continue; }
    groups.push({ canonical: fact, text, members: [fact] });
  }
  return { groups, facts: groups.map(group => group.canonical), duplicates: facts.length - groups.length };
}

const locks = new Map();
const initialState = () => ({ state: 'idle', runId: null, error: null, history: [] });
const parseOwner = raw => {
  try { return JSON.parse(raw); } catch { return { pid: Number(String(raw).trim()) || null, token: null }; }
};
const pidAlive = pid => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};

export class ConsolidationRunner {
  constructor(dir, { lockMs = 30000 } = {}) {
    this.dir = dir;
    this.lockKey = path.resolve(dir);
    this.stateFile = path.join(dir, 'consolidation-state.json');
    this.historyFile = path.join(dir, 'consolidation-history.jsonl');
    this.lockFile = path.join(dir, 'consolidation.lock');
    this.lockMs = lockMs;
  }

  read() {
    try { return { ...initialState(), ...JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) }; }
    catch (error) {
      if (error.code === 'ENOENT') return initialState();
      return { ...initialState(), state: 'failed', error: 'consolidation state unreadable: ' + error.message };
    }
  }

  write(state) {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.stateFile + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.stateFile);
  }

  record(state) {
    fs.appendFileSync(this.historyFile, JSON.stringify({ at: new Date().toISOString(), ...state }) + '\n', { mode: 0o600 });
  }

  acquire(bank) {
    if (locks.has(this.lockKey)) throw new Error('consolidation busy: ' + bank);
    fs.mkdirSync(this.dir, { recursive: true });
    const token = process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
    const owner = { file: this.lockFile, token };
    const create = () => {
      fs.writeFileSync(this.lockFile, JSON.stringify({ pid: process.pid, token, createdAt: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
      locks.set(this.lockKey, owner);
      return owner;
    };
    if (!fs.existsSync(this.lockFile)) return create();
    const raw = fs.readFileSync(this.lockFile, 'utf8');
    const previous = parseOwner(raw);
    const age = Date.now() - fs.statSync(this.lockFile).mtimeMs;
    if (pidAlive(previous.pid) || (!previous.pid && age < this.lockMs)) throw new Error('consolidation busy: ' + bank);
    // rename 只有一个竞争者能成功，避免 exists/rm/wx 的破锁竞态。
    const quarantine = this.lockFile + '.stale.' + token;
    try { fs.renameSync(this.lockFile, quarantine); } catch { throw new Error('consolidation busy: ' + bank); }
    try {
      const acquired = create();
      fs.rmSync(quarantine, { force: true });
      return acquired;
    } catch (error) {
      fs.rmSync(quarantine, { force: true });
      throw error;
    }
  }

  touch(owner) {
    if (locks.get(this.lockKey)?.token !== owner.token) return;
    try {
      const current = parseOwner(fs.readFileSync(owner.file, 'utf8'));
      if (current.token === owner.token) {
        const now = new Date();
        fs.utimesSync(owner.file, now, now);
      }
    } catch { /* 活 PID 仍提供保护；心跳失败不能中断整合 */ }
  }

  release(bank) {
    const owner = locks.get(this.lockKey);
    if (!owner) return;
    locks.delete(this.lockKey);
    try {
      const current = parseOwner(fs.readFileSync(owner.file, 'utf8'));
      if (current.token === owner.token) fs.rmSync(owner.file, { force: true });
    } catch { /* 已被替换或清理的锁不属于当前 owner */ }
  }

  async run(bank, task, { autoResume = true, facts = [] } = {}) {
    const owner = this.acquire(bank);
    const heartbeat = setInterval(() => this.touch(owner), Math.max(250, Math.floor(this.lockMs / 3)));
    heartbeat.unref?.();
    const runId = 'consolidation-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    let state = this.read();
    try {
      if (state.state === 'failed' && !autoResume) throw new Error('consolidation 已暂停，请先 resume');
      if (state.state === 'failed') state = { ...state, resumedFrom: state.runId };
      state = { ...state, state: 'preparing', runId, error: null };
      this.write(state);
      const dedup = deduplicateFacts(typeof facts === 'function' ? await facts() : facts);
      state = { ...state, state: 'consolidating' };
      this.write(state);
      const result = await task({ deduplicateFacts, scopeKey, scopeVariants, state: () => state, dedup });
      state = { ...state, state: 'committing' };
      this.write(state);
      state = { ...state, state: 'committed', finishedAt: new Date().toISOString(), history: [...(state.history || []), { runId, state: 'committed' }].slice(-20) };
      this.write(state);
      this.record(state);
      return { ...result, consolidation: { state: state.state, runId, duplicates: dedup.duplicates } };
    } catch (error) {
      state = { ...state, state: 'failed', error: error.message, failedAt: new Date().toISOString(), history: [...(state.history || []), { runId, state: 'failed', error: error.message }].slice(-20) };
      this.write(state);
      this.record(state);
      throw error;
    } finally {
      clearInterval(heartbeat);
      this.release(bank);
    }
  }

  status() { return this.read(); }
  resume() { const state = { ...this.read(), state: 'idle', error: null }; this.write(state); return state; }
}
