import { codexStatus } from './codex-config.js';
import { dshStatus } from './dsh-config.js';
import { runtime, version } from './identity.js';
import { cacheExists, readMemory, readState, resolveChannel } from './core.js';
import { assertBankId, resolveBankConfig } from './banks.js';
import { withCachedHints } from './hint-cache.js';
import { managedTopic } from './topic-evidence.js';
import { groupMentalModels, isMentalModelStale } from './mental-models.js';
import { factStates, nextFactBoundary } from './fact-state.js';
import { deviceRows, provenance } from './devices.js';
import fs from 'node:fs';
import path from 'node:path';
import { createLLMClient } from './llm.js';
import { injectionOptions } from './injection-quality.js';
import { recordRevision } from './reconcile.js';
import { candidates, reviewGroup } from './evidence.js';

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
        ? row.metadata?.observationOrigin === 'linked'
          ? 'linked'
          : sourceMemoryIds?.length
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
    reviewGroup: state === 'unverified' ? reviewGroup(row) : undefined,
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

// One active bank per server. Scope is part of the key so an admin's snapshot
// is never reused by a restricted session. Keep no global copy after GC.
const snapshots = new WeakMap();
function dataset(workspace, bank, allowed) {
  const { dir } = workspace;
  const stamp = JSON.stringify([
    dir,
    bank,
    allowed,
    ...['index.jsonl', 'local-keywords.json', 'retrieval-hints.json'].map((name) => {
      const s = fs.statSync(path.join(dir, name), { bigint: true, throwIfNoEntry: false });
      return s && `${s.ino}:${s.mtimeNs}:${s.ctimeNs}:${s.size}`;
    }),
  ]);
  const now = Date.now();
  const last = snapshots.get(workspace);
  if (last?.stamp === stamp && now >= last.created && now < last.until) return last;
  let entries = [],
    indexError;
  try {
    entries = readMemory(dir);
    if (allowed) entries = entries.filter((row) => allowed.includes(row.bank));
  } catch {
    indexError = '本地索引读取失败，请检查文件权限或前往数据同步预检频道。';
  }
  const banks = new Map((allowed || ['default', bank]).map((b) => [b, 0]));
  for (const item of entries)
    banks.set(item.bank, (banks.get(item.bank) || 0) + Number(['memory', 'observation'].includes(item.kind)));
  const scoped = entries.filter((row) => row.bank === bank);
  const original = new Map(scoped.map((row) => [String(row.id), row]));
  let records = withCachedHints(
    dir,
    scoped.filter((row) => ['memory', 'observation'].includes(row.kind)),
    bank,
  );
  const states = factStates(records, now);
  const localId = (id) => original.has(String(id));
  if (allowed)
    records = records.map((row) => ({
      ...row,
      links: row.links.filter((link) => localId(link.target)),
      sourceMemoryIds: row.sourceMemoryIds?.filter(localId),
      metadata: {
        ...row.metadata,
        duplicateOf: localId(row.metadata?.duplicateOf) ? row.metadata.duplicateOf : undefined,
      },
    }));
  const result = {
    stamp,
    created: now,
    until: nextFactBoundary(records, now),
    entries,
    indexError,
    banks,
    scoped,
    original,
    records,
    states,
    byId: new Map(records.map((row) => [String(row.id), row])),
    localId,
  };
  if (!indexError) snapshots.set(workspace, result);
  else snapshots.delete(workspace);
  return result;
}

export function workspaceSnapshot(workspace, requestedBank, options = {}, allowed, readOnly = false) {
  const { cfg, dir, demo = false } = workspace;
  const { projection = 'full', id, modelId } = options;
  if (!['full', 'graph', 'detail', 'page'].includes(projection)) return { ok: false, error: '未知工作区视图' };
  const bank = assertBankId(requestedBank || allowed?.[0] || cfg.bank || 'default');
  if (allowed && !allowed.includes(bank)) return { ok: false, error: '无权访问该库' };
  const { entries, indexError, banks, scoped, original, records, states, byId, localId } = dataset(
    workspace,
    bank,
    allowed,
  );
  if (projection === 'page')
    return indexError ? { ok: false, error: indexError } : searchPage(records, states, options);
  if (projection === 'detail' && id) {
    const row = byId.get(id);
    if (!row) return { ok: false, error: '未找到记忆，请刷新索引视图。' };
    const revision = recordRevision(original.get(id));
    const memory = { ...projectMemory(row, states.get(id)), revision, device: provenance(row) };
    if (!readOnly && states.get(id) === 'unverified') {
      memory.evidenceCandidates = candidates(row, records, states, original);
      memory.dismissed = row.payload?.dismissedEvidence?.length || 0;
    }
    if (!readOnly && memory.origin === 'linked') {
      memory.sourceRevisions = row.payload.sourceFacts.map(({ id, revision }) => ({ id, revision }));
    }
    return { ok: true, memory };
  }
  const active = deviceRows(records.filter((r) => !states.has(String(r.id))));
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
    modelId: model.modelId, managed: managedTopic(model),
    id: model.id,
    name: model.payload?.name || model.modelId,
    question: model.question,
    text: projection === 'graph' ? undefined : model.text,
    lastRefreshedAt: model.payload?.lastRefreshedAt,
    basedOn: (model.payload?.basedOn || []).filter((id) => !allowed || localId(id)),
    stale: isMentalModelStale(model, active),
  }));
  if (projection === 'detail') {
    const model = modelId && models.find((m) => m.modelId === modelId);
    return model ? { ok: true, model } : { ok: false, error: '未找到模型，请刷新索引视图。' };
  }
  const state = readState(dir);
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
      scoped: Boolean(allowed),
      lastRebuildAt: allowed ? null : state.lastRebuildAt || null,
      lastFullRebuildAt: allowed ? null : state.lastFullRebuildAt || null,
      lastRebuildEntries: allowed ? null : (state.cacheCount ?? null),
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
      codex: readOnly || allowed || workspace.demo ? undefined : codexStatus(dir, cfg),
      dsh: readOnly || allowed || workspace.demo ? undefined : dshStatus(dir, cfg),
      profile: cfg.injectionIncludeProfile === true,
      dedup: cfg.retainDedup || 'off',
    },
  };
}
