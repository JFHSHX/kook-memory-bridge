import fs from 'node:fs';
import path from 'node:path';

const iso = value => value ? new Date(value).toISOString() : null;
const time = value => value ? Date.parse(value) : 0;
const initialState = () => ({
  version: 2, pending: 0, pendingByBank: {}, lastAttemptAt: null, lastSuccessAt: null,
  lastError: null, lastErrorAt: null, consecutiveFailures: 0, nextRetryAt: null,
  totalRuns: 0, totalFailures: 0, lastDurationMs: null, lastResult: null,
});

export class AutoConsolidation {
  constructor({ stateFile, threshold = 10, intervalMs = 21600000, backoffMs = 60000, maxBackoffMs = 3600000, run, onEvent = null }) {
    if (typeof run !== 'function') throw new Error('auto consolidation 需要 run callback');
    this.stateFile = stateFile;
    this.threshold = Math.max(1, Math.floor(Number(threshold) || 10));
    this.intervalMs = Math.max(0, Number(intervalMs) || 0);
    this.backoffMs = Math.max(1, Number(backoffMs) || 60000);
    this.maxBackoffMs = Math.max(this.backoffMs, Number(maxBackoffMs) || 3600000);
    this.runCallback = run;
    this.onEvent = onEvent;
    this.started = false;
    this.timer = null;
    this.inFlight = null;
  }

  read() {
    try {
      const state = { ...initialState(), ...JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) };
      state.pending = Math.max(0, Math.floor(Number(state.pending) || 0));
      if (state.pending && !Object.keys(state.pendingByBank).length) state.pendingByBank = { default: state.pending };
      state.version = 2;
      return state;
    } catch { return initialState(); }
  }

  write(state) {
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    const temporary = `${this.stateFile}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, this.stateFile);
  }

  emit(event, payload = {}) {
    try { this.onEvent?.(event, payload); } catch { /* 诊断不能影响记忆主链路 */ }
  }

  status() {
    return {
      enabled: true, running: Boolean(this.inFlight), scheduled: Boolean(this.timer),
      threshold: this.threshold, intervalMs: this.intervalMs, ...this.read(),
    };
  }

  start() {
    if (this.started) return this.status();
    this.started = true;
    this.schedule();
    return this.status();
  }

  stop() {
    this.started = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    return this.status();
  }

  notify(count, bank = 'default') {
    const added = Math.max(0, Math.floor(Number(count) || 0));
    if (!added) return this.status();
    const state = this.read();
    state.pending += added;
    const previous = Object.hasOwn(state.pendingByBank, bank) ? state.pendingByBank[bank] : 0;
    state.pendingByBank = { ...state.pendingByBank, [bank]: previous + added };
    this.write(state);
    this.emit('auto_consolidation_pending', { added, pending: state.pending, threshold: this.threshold });
    this.schedule();
    return this.status();
  }

  schedule() {
    if (!this.started || this.timer || this.inFlight) return;
    const state = this.read();
    if (state.pending < this.threshold) return;
    const notBefore = Math.max(time(state.lastAttemptAt) + this.intervalMs, time(state.nextRetryAt));
    const delay = Math.max(0, notBefore - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, delay);
    this.timer.unref?.();
  }

  run() {
    if (this.inFlight) return this.inFlight;
    if (!this.started || this.read().pending < this.threshold) return Promise.resolve(null);
    const { pending: batch, pendingByBank } = this.read();
    const startedAt = Date.now();
    const attempt = { ...this.read(), lastAttemptAt: new Date(startedAt).toISOString(), totalRuns: this.read().totalRuns + 1 };
    this.write(attempt);
    this.emit('auto_consolidation_start', { pending: batch, run: attempt.totalRuns });
    this.inFlight = (async () => {
      try {
        const result = await this.runCallback(Object.keys(pendingByBank));
        const latest = this.read();
        latest.pending = Math.max(0, latest.pending - batch);
        for (const [bank, count] of Object.entries(pendingByBank)) {
          latest.pendingByBank[bank] -= count;
          if (!latest.pendingByBank[bank]) delete latest.pendingByBank[bank];
        }
        latest.lastSuccessAt = new Date().toISOString();
        latest.lastError = null;
        latest.lastErrorAt = null;
        latest.consecutiveFailures = 0;
        latest.nextRetryAt = null;
        latest.lastDurationMs = Date.now() - startedAt;
        latest.lastResult = result ? {
          mode: result.mode || null, created: result.created || 0, updated: result.updated || 0,
          deleted: result.deleted || 0, skipped: result.skipped || 0,
        } : null;
        this.write(latest);
        this.emit('auto_consolidation_success', { pending: latest.pending, processed: batch, result: latest.lastResult });
        return result;
      } catch (error) {
        const latest = this.read();
        latest.consecutiveFailures++;
        latest.totalFailures++;
        latest.lastError = String(error?.message || error);
        latest.lastErrorAt = new Date().toISOString();
        latest.lastDurationMs = Date.now() - startedAt;
        const backoff = Math.min(this.maxBackoffMs, this.backoffMs * 2 ** Math.min(16, latest.consecutiveFailures - 1));
        latest.nextRetryAt = iso(Date.now() + backoff);
        this.write(latest);
        this.emit('auto_consolidation_error', { pending: latest.pending, message: latest.lastError, nextRetryAt: latest.nextRetryAt });
        return null;
      } finally {
        this.inFlight = null;
        this.schedule();
      }
    })();
    return this.inFlight;
  }
}
