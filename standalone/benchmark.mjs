// Only generate synthetic data, even when KOOK_MEMORY_HOME or API credentials are set.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { workspaceSnapshot } from '../plugin/lib/workspace.js';
import { readMemory } from '../plugin/lib/core.js';
import { createHttpServer } from '../plugin/lib/http-server.js';

const ms = (start) => Math.round(performance.now() - start);
const index = process.argv.indexOf('--rounds');
const rounds = index < 0 ? 1 : Number(process.argv[index + 1]);
if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 500) throw new Error('--rounds 必须为 1–500');
function stats(samples) {
  const values = [...samples].sort((a, b) => a - b);
  const p = (n) => Number(values[Math.ceil(n * values.length) - 1].toFixed(3));
  return { p50: p(0.5), p95: p(0.95) };
}
function queries(dir) {
  const results = {};
  for (const options of [
    { projection: 'detail', id: 'memory-0' },
    { projection: 'page', query: '定位旧记录' },
  ]) {
    for (const hot of [false, true]) {
      const server = workspace(dir);
      if (hot) workspaceSnapshot(server, 'default', options);
      const samples = [];
      for (let i = 0; i < rounds; i++) {
        const start = performance.now();
        const result = workspaceSnapshot(hot ? server : workspace(dir), 'default', options);
        samples.push(performance.now() - start);
        if ((result.memory?.id || result.ids?.[0]) !== 'memory-0') throw new Error('旧记录定位失败');
      }
      results[options.projection + (hot ? 'WarmMs' : 'ColdMs')] = stats(samples);
    }
  }
  return { ...results, peakNodeMiB: Math.round(process.resourceUsage().maxRSS / 1024) };
}
const workspace = (dir) => ({ dir, cfg: { embeddingProvider: 'none', queryPlanner: 'off' }, demo: true });
function projectionStats(dir, projection) {
  const start = performance.now();
  const json = JSON.stringify(workspaceSnapshot(workspace(dir), 'default', { projection }));
  const elapsed = ms(start);
  return {
    projection,
    snapshotMs: elapsed,
    bytes: Buffer.byteLength(json),
    gzipBytes: gzipSync(json, { level: 3 }).length,
    peakNodeMiB: Math.round(process.resourceUsage().maxRSS / 1024),
  };
}

async function sqliteProbe(dir) {
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) return { available: false };
  const database = new sqlite.DatabaseSync(':memory:');
  try {
    const start = performance.now();
    database.exec('CREATE TABLE snapshots (id TEXT PRIMARY KEY, body TEXT) WITHOUT ROWID; BEGIN');
    const add = database.prepare('INSERT INTO snapshots (id, body) VALUES (?, ?)');
    for (const row of readMemory(dir)) add.run(row.id, JSON.stringify(row));
    database.exec('COMMIT');
    const buildMs = ms(start);
    const select = database.prepare('SELECT body FROM snapshots WHERE id = ?');
    const lookupStart = performance.now();
    for (let n = 0; n < 1000; n++) JSON.parse(select.get('memory-' + n).body);
    return { available: true, buildFromJsonlMs: buildMs, indexed1000ReadsMs: ms(lookupStart) };
  } finally {
    database.close();
  }
}

async function firstView(dir) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const server = createHttpServer({ workspace: workspace(dir), tools: [], port: 0 });
  try {
    const { url } = await server.start();
    const page = await browser.newPage({ viewport: { width: 1360, height: 830 } });
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => console.error(error.message));
    const samples = [];
    for (let i = 0; i < rounds; i++) {
      await page.goto(url + '/' + '?round=' + i);
      await page.waitForSelector('#map-stats span');
      samples.push(await page.evaluate(() => performance.now()));
    }
    const firstGraphMs = stats(samples);
    await page.waitForSelector('a[href="#library"]');
    await page.click('a[href="#library"]');
    await page.fill('#query', '定位旧记录');
    await page.waitForFunction(
      () => !!document.querySelector('#results .summary-line')?.textContent.includes('共 1 条'),
    );
    await page.locator('#results .row-main[data-value="memory-0"]').click();
    await page.getByText('定位旧记录', { exact: false }).and(page.locator('dialog .prose')).waitFor();
    return { firstGraphMs, oldestDetail: true, peakNodeMiB: Math.round(process.resourceUsage().maxRSS / 1024) };
  } finally {
    await browser.close();
    if (server.server.listening) await server.stop();
  }
}

if (process.argv[2] === '--queries') {
  console.log(JSON.stringify(queries(process.argv[3])));
} else if (process.argv[2] === '--measure') {
  console.log(JSON.stringify(projectionStats(process.argv[3], process.argv[4])));
} else {
  for (const size of [1000, 10000]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-bench-'));
    try {
      const file = path.join(dir, 'index.jsonl');
      for (let i = 0; i < size; i++) {
        const id = 'memory-' + i;
        fs.appendFileSync(
          file,
          JSON.stringify({
            id,
            msgId: id,
            bank: 'default',
            kind: 'memory',
            ts: 1735689600000 + i * 60000,
            text:
              '合成样本 ' +
              i +
              '。' +
              '银杉项目在本机回放检索与时间线测试。'.repeat(18) +
              (i === 0 ? '定位旧记录' : ''),
            entities: [{ name: '银杉' }, { name: '项目' + (i % 40) }],
            tags: ['#test', '#sample' + (i % 32)],
            links: i ? [{ type: 'temporal', target: 'memory-' + (i - 1) }] : [],
          }) + '\n',
          { mode: 0o600 },
        );
      }
      const measurements = ['full', 'graph'].map((mode) => {
        const result = spawnSync(process.execPath, [process.argv[1], '--measure', dir, mode], {
          encoding: 'utf8',
        });
        if (result.status !== 0) throw new Error(result.stderr);
        return JSON.parse(result.stdout);
      });
      const browser = process.argv.includes('--browser') ? await firstView(dir) : undefined;
      const queryResult = spawnSync(
        process.execPath,
        [process.argv[1], '--queries', dir, '--rounds', String(rounds)],
        { encoding: 'utf8' },
      );
      if (queryResult.status !== 0) throw new Error(queryResult.stderr);
      console.log(
        JSON.stringify({
          size,
          rounds,
          measurements,
          browser,
          queries: JSON.parse(queryResult.stdout),
          sqliteInMemory: await sqliteProbe(dir),
        }),
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}
