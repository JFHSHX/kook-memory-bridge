import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { enrichHints, withCachedHints } from '../plugin/lib/hint-cache.js';
import { readMemory } from '../plugin/lib/core.js';
import { evaluateInjectionRows } from '../plugin/lib/injection-quality.js';
import { __internals } from '../plugin/lib/index.js';

// Evaluate one frozen snapshot. Do not print questions, labels or stored text.
const categories = ['short', 'paraphrase', 'project', 'temporal', 'negative', 'other'];
export async function evaluateFile(filename, dir, cfg, bank, { compareLocal = false } = {}) {
  const entries = withCachedHints(dir, readMemory(dir), bank);
  const lines = readFileSync(filename, 'utf8').split('\n');
  const now = Date.now();
  const sandbox = mkdtempSync(path.join(os.tmpdir(), 'kook-eval-'));
  try {
    // Pass the same immutable rows and timestamp into the full search path.
    // Both passes are isolated from the live directory and model caches.
    const baseline = await replay(lines, sandbox, cfg, bank, entries, now);
    if (!compareLocal) return baseline;
    const { saved } = await enrichHints({}, sandbox, entries, { bank, local: true, apply: true, limit: 20 });
    const enriched = await replay(lines, sandbox, cfg, bank, entries, now);
    return {
      mode: 'offline',
      limit: 3,
      localHintsAdded: saved,
      baseline,
      enriched,
      changes: {
        gainedLines: difference(baseline.missedLines, enriched.missedLines),
        lostLines: difference(enriched.missedLines, baseline.missedLines),
        newUnexpectedLines: difference(enriched.unexpectedLines, baseline.unexpectedLines),
        resolvedUnexpectedLines: difference(baseline.unexpectedLines, enriched.unexpectedLines),
      },
    };
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}
async function replay(lines, dir, cfg, bank, entries, now) {
  const known = new Set(entries.filter((r) => r.bank === bank).map((r) => String(r.id || r.msgId)));
  const rows = [];
  let runtimeQuestions = 0,
    runtimeCorrect = 0,
    unexpectedRuntime = 0;
  const options = {
    ...cfg,
    bank,
    embeddingProvider: 'none',
    rerankerProvider: 'none',
    queryPlanner: 'off',
    llmRerank: false,
    autoInject: true,
    injectionIncludeProfile: false,
    injectionLimit: 3,
  };
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    let item;
    try {
      item = JSON.parse(line);
    } catch {
      throw new Error(`第 ${i + 1} 行不是 JSON`);
    }
    const { query, relevantIds, runtime, category = 'other' } = item || {};
    if (!categories.includes(category)) throw new Error('第 ' + (i + 1) + ' 行 category 无效');
    if (
      typeof query !== 'string' ||
      !query.trim() ||
      (runtime === true
        ? relevantIds !== undefined
        : !Array.isArray(relevantIds) || relevantIds.some((id) => !known.has(id)))
    ) {
      throw new Error(`第 ${i + 1} 行需提供 query 和本库的 relevantIds 数组，版本问题请改用 runtime=true`);
    }
    const { meta, selected, text } = await __internals.buildInjectionDetails(dir, query, options, {
      entries,
      now,
    });
    if (meta.fallback === 'search-error') throw new Error(`第 ${i + 1} 行检索失败`);
    if (runtime === true) {
      runtimeQuestions++;
      if (meta.runtime && text && !selected.length) runtimeCorrect++;
    } else {
      if (meta.runtime) unexpectedRuntime++;
      rows.push({ relevantIds, results: selected, category, line: i + 1 });
    }
  }
  if (!rows.length && !runtimeQuestions) throw new Error('没有评测用例');
  return {
    mode: 'offline',
    limit: 3,
    runtimeQuestions,
    runtimeCorrect,
    unexpectedRuntime,
    answerable: rows.filter((r) => r.relevantIds.length).length,
    ...metrics(rows),
    groups: Object.fromEntries(
      categories.flatMap((category) => {
        const group = rows.filter((r) => r.category === category);
        return group.length ? [[category, metrics(group)]] : [];
      }),
    ),
  };
}

function difference(lines, excluded) {
  const skip = new Set(excluded);
  return lines.filter((line) => !skip.has(line));
}

function metrics(rows) {
  const answerable = rows.filter((r) => r.relevantIds.length);
  const matched = (r, item) => r.relevantIds.includes(String(item.entry?.id ?? item.id));
  const hits = answerable.filter((r) => r.results.some((item) => matched(r, item))).length;
  const firstHits = answerable.filter((r) => r.results.length && matched(r, r.results[0])).length;
  return {
    ...evaluateInjectionRows(rows),
    firstHits,
    turnHitAt1: answerable.length ? firstHits / answerable.length : 0,
    hits,
    answerable: answerable.length,
    falseAccepts: rows.filter((r) => !r.relevantIds.length && r.results.length).length,
    missedLines: answerable.filter((r) => !r.results.some((item) => matched(r, item))).map((r) => r.line),
    unexpectedLines: rows.filter((r) => r.results.some((item) => !matched(r, item))).map((r) => r.line),
  };
}
