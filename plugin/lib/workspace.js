import { readFileSync } from 'node:fs';
import { cacheExists, readMemory, readState, resolveChannel } from './core.js';
import { assertBankId, resolveBankConfig } from './banks.js';
import { withCachedHints } from './hint-cache.js';
import { groupMentalModels, isMentalModelStale } from './mental-models.js';
import { isInactive } from './retrieval-hints.js';
import { createLLMClient } from './llm.js';
import { injectionOptions } from './injection-quality.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));

// A bank snapshot uses the full local text. Recall results are ranked excerpts with a token limit.
function projectMemory(row) {
  const {
    id,
    msgId,
    text,
    tags,
    privateTags,
    retrieval,
    entities,
    links,
    kind,
    factType,
    ts,
    context,
    mentionedAt,
    occurredStart,
    occurredEnd,
    documentId,
    sourceMemoryIds,
    proofCount,
  } = row;
  const { editedAt, splitIndex, splitTotal, chunkIndex, chunkTotal, duplicateOf } = row.metadata || {};
  return {
    id: String(id),
    msgId,
    text,
    tags,
    privateTags,
    retrieval,
    entities,
    links,
    kind,
    factType,
    ts,
    context,
    mentionedAt,
    occurredStart,
    occurredEnd,
    documentId,
    sourceMemoryIds,
    proofCount,
    editedAt,
    splitIndex,
    splitTotal,
    chunkIndex,
    chunkTotal,
    duplicateOf,
    inactive: isInactive(row),
  };
}

export function workspaceSnapshot({ cfg, dir, demo = false }, requestedBank) {
  const bank = assertBankId(requestedBank || cfg.bank || 'default');
  const state = readState(dir);
  let entries = [];
  let indexError;
  try {
    entries = readMemory(dir);
  } catch {
    indexError = '本地索引读取失败，请检查文件权限或前往数据同步预检频道。';
  }
  const banks = new Map([
    ['default', 0],
    [bank, 0],
  ]);
  for (const item of entries) {
    const count = banks.get(item.bank) || 0;
    banks.set(item.bank, count + Number(['memory', 'observation'].includes(item.kind)));
  }
  const scoped = entries.filter((row) => row.bank === bank);
  const records = scoped.filter((row) => ['memory', 'observation'].includes(row.kind));
  const models = groupMentalModels(scoped).map((model) => ({
    modelId: model.modelId,
    id: model.id,
    name: model.payload?.name || model.modelId,
    question: model.question,
    text: model.text,
    lastRefreshedAt: model.payload?.lastRefreshedAt,
    basedOn: model.payload?.basedOn || [],
    stale: isMentalModelStale(model, scoped),
  }));
  return {
    ok: true,
    version,
    demo,
    bank,
    banks: Array.from(banks, ([id, count]) => ({ id, count })),
    config: resolveBankConfig(scoped, bank),
    models,
    memories: withCachedHints(dir, records, bank)
      .map(projectMemory)
      .sort((a, b) => b.ts - a.ts),
    index: {
      present: cacheExists(dir),
      error: indexError,
      total: indexError ? null : entries.length,
      lastRebuildAt: state.lastRebuildAt || null,
      lastRebuildEntries: state.cacheCount ?? null,
    },
    features: {
      channel: Boolean(resolveChannel(cfg, state)),
      bot: Boolean(cfg.botToken || process.env.KOOK_BOT_TOKEN),
      llm: Boolean(cfg.llmModel && cfg.llmBaseURL && createLLMClient(cfg).enabled),
      embedding: cfg.embeddingProvider || 'none',
      planner: cfg.queryPlanner ?? 'auto',
      rerank: cfg.llmRerank === true,
      externalRerank: (cfg.rerankerProvider || 'none') !== 'none',
      limit: injectionOptions(cfg).limit,
      dedup: cfg.retainDedup || 'off',
    },
  };
}
