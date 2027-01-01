import { runtime, version } from './identity.js';
import { cacheExists, readMemory, readState, resolveChannel } from './core.js';
import { assertBankId, resolveBankConfig } from './banks.js';
import { withCachedHints } from './hint-cache.js';
import { groupMentalModels, isMentalModelStale } from './mental-models.js';
import { factStates } from './fact-state.js';
import { createLLMClient } from './llm.js';
import { injectionOptions } from './injection-quality.js';
import { recordRevision } from './reconcile.js';

// A bank snapshot uses the full local text. Recall results are ranked excerpts with a token limit.
function projectMemory(row, state) {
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
    state,
    inactive: !!state && state !== 'unverified',
    origin:
      row.kind === 'observation'
        ? sourceMemoryIds?.length
          ? 'derived'
          : row.metadata?.observationOrigin || 'unknown'
        : undefined,
  };
}

function summary(row, state) {
  const {
    id,
    msgId,
    text,
    kind,
    factType,
    ts,
    tags,
    privateTags,
    entities,
    retrieval,
    links,
    sourceMemoryIds,
  } = row;
  return {
    id: String(id),
    msgId: msgId || String(id),
    text: text.length > 96 ? text.slice(0, 96) + '…' : text,
    kind,
    factType,
    ts,
    tags,
    privateTags,
    state,
    sourceMemoryIds,
    origin: row.metadata?.observationOrigin,
    entities: entities.map((e) => (typeof e === 'string' ? e : e.name || e.canonical)),
    retrieval: retrieval?.topics ? { topics: retrieval.topics } : undefined,
    links: links.map(({ type, target }) => ({ type, target })),
  };
}

// Search the full text locally, including fields omitted from the graph projection.
function searchPage(records, states, options) {
  const { offset = 0, limit = 40, query = '', sort = 'desc', type = 'all' } = options;
  if (
    typeof query !== 'string' ||
    query.length > 2000 ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    !['asc', 'desc'].includes(sort)
  ) {
    return { ok: false, error: '分页参数无效，limit 范围为 1–100' };
  }
  const phrase = query.trim().toLowerCase();
  const matches = records.filter((row) => {
    const kind = row.kind === 'observation' ? row.kind : row.factType;
    if (type !== 'all' && type !== kind && type !== states.get(String(row.id))) return false;
    return (
      !phrase ||
      [
        row.text,
        row.context,
        row.id,
        ...row.tags,
        ...(row.privateTags || []),
        ...(row.retrieval?.topics || []),
        ...(row.retrieval?.keywords || []),
        ...row.entities.map((e) => (typeof e === 'string' ? e : e.name || e.canonical)),
      ].some((value) =>
        String(value ?? '')
          .toLowerCase()
          .includes(phrase),
      )
    );
  });
  matches.sort((a, b) => (sort === 'asc' ? a.ts - b.ts : b.ts - a.ts));
  return {
    ok: true,
    total: matches.length,
    offset,
    limit,
    ids: matches.slice(offset, offset + limit).map((r) => String(r.id)),
  };
}

export function workspaceSnapshot({ cfg, dir, demo = false }, requestedBank, options = {}) {
  const { projection = 'full', id, modelId } = options;
  if (!['full', 'graph', 'detail', 'page'].includes(projection)) return { ok: false, error: '未知工作区视图' };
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
  const records = withCachedHints(
    dir,
    scoped.filter((row) => ['memory', 'observation'].includes(row.kind)),
    bank,
  );
  const states = factStates(records);
  if (projection === 'page')
    return indexError ? { ok: false, error: indexError } : searchPage(records, states, options);
  if (projection === 'detail' && id) {
    const row = records.find((r) => String(r.id) === id);
    if (!row) return { ok: false, error: '未找到记忆，请刷新索引视图。' };
    const revision = recordRevision(scoped.find((r) => r.id === row.id));
    return { ok: true, memory: { ...projectMemory(row, states.get(id)), revision } };
  }
  const active = records.filter((r) => !states.has(String(r.id)));
  const facts = records.filter((r) => r.kind === 'memory');
  const quality = {
    facts: facts.length,
    keywords: facts.filter((r) => r.retrieval?.keywords?.length).length,
    privateTags: facts.filter((r) => r.privateTags?.length).length,
    unverified: records.filter((r) => states.get(String(r.id)) === 'unverified').length,
    stale: records.filter((r) => states.get(String(r.id)) === 'stale').length,
    conflicts: records.filter((r) => states.get(String(r.id)) === 'conflict').length,
  };
  const models = groupMentalModels(scoped).map((model) => ({
    modelId: model.modelId,
    id: model.id,
    name: model.payload?.name || model.modelId,
    question: model.question,
    text: projection === 'graph' ? undefined : model.text,
    lastRefreshedAt: model.payload?.lastRefreshedAt,
    basedOn: model.payload?.basedOn || [],
    stale: isMentalModelStale(model, active),
  }));
  if (projection === 'detail') {
    const model = modelId && models.find((m) => m.modelId === modelId);
    return model ? { ok: true, model } : { ok: false, error: '未找到模型，请刷新索引视图。' };
  }
  const revisions = projection === 'full' ? new Map(scoped.map((r) => [r.id, recordRevision(r)])) : null;
  return {
    ok: true,
    projection,
    version,
    runtime,
    demo,
    bank,
    banks: Array.from(banks, ([id, count]) => ({ id, count })),
    config: resolveBankConfig(scoped, bank),
    models,
    quality,
    memories: records
      .map((row) =>
        projection === 'graph'
          ? summary(row, states.get(String(row.id)))
          : { ...projectMemory(row, states.get(String(row.id))), revision: revisions.get(row.id) },
      )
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
      autoInject: cfg.autoInject !== false,
      profile: cfg.injectionIncludeProfile === true,
      dedup: cfg.retainDedup || 'off',
    },
  };
}
