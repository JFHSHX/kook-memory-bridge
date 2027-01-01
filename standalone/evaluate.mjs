import { readFileSync } from 'node:fs';
import { readMemory } from '../plugin/lib/core.js';
import { evaluateInjectionRows } from '../plugin/lib/injection-quality.js';
import { __internals } from '../plugin/lib/index.js';

// Evaluate one frozen snapshot. Do not print questions, labels or stored text.
export async function evaluateFile(filename, dir, cfg, bank) {
  const entries = readMemory(dir);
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
  const now = Date.now();
  for (const [i, line] of readFileSync(filename, 'utf8').split('\n').entries()) {
    if (!line.trim()) continue;
    let item;
    try {
      item = JSON.parse(line);
    } catch {
      throw new Error(`第 ${i + 1} 行不是 JSON`);
    }
    const { query, relevantIds, runtime } = item || {};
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
      rows.push({ relevantIds, results: selected });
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
    ...evaluateInjectionRows(rows),
  };
}
