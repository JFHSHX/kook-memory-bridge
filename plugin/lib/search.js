import path from 'node:path';
import { readMemory } from './core.js';
import { searchMemories, applyBoosts, packBudget, filterCandidates, withoutTags, preferObservations } from './retrieval.js';
import { resolveBankConfig } from './banks.js';
import { observationsAreStale } from './consolidation.js';
import { groupMentalModels, isMentalModelStale } from './mental-models.js';
import { lowValueAutoFactReason } from './capture-quality.js';
import { createEmbeddingProvider, createReranker, embedWithCache, embeddingInput } from './embeddings.js';

// 在发给任何 provider 前，先从同一份快照检查证据、类型和查询范围。
export function searchableEntries(rows, args = {}) {
  const bank = args.bank || 'default';
  const { enableObservations } = resolveBankConfig(rows, bank);
  const all = rows.filter(row => {
    if ((row.bank || 'default') !== bank) return false;
    if (args.injection && row.tags?.includes('#auto-capture')) {
      if (row.metadata?.extractionFallback || lowValueAutoFactReason(row.text)) return false;
    }
    return true;
  });
  const facts = new Map(all.filter(row => (row.kind || 'memory') === 'memory').map(row => [String(row.id || row.msgId), row]));
  const candidates = all.filter(row => {
    if (row.kind === 'mental_model') return false;
    if (row.kind === 'observation' && (!enableObservations || observationsAreStale(row, facts))) return false;
    return true;
  });
  if (args.kinds?.includes('mental_model')) {
    for (const model of groupMentalModels(all)) {
      if (model.text === '（尚未生成）' || isMentalModelStale(model, candidates)) continue;
      candidates.push(model);
    }
  }
  // 仅有明确纠正或终止记录才停用旧版本，手动检索仍可查阅历史。
  const superseded = new Set();
  if (args.injection) {
    for (const obs of candidates) {
      if (obs.kind !== 'observation' || !Array.isArray(obs.payload?.history)) continue;
      for (const h of obs.payload.history) {
        if (!['changes', 'ends'].includes(h.effect)) continue;
        for (const id of h.sourceMemoryIds || []) {
          if (obs.sourceMemoryIds?.includes(id)) superseded.add(String(id));
        }
      }
    }
  }
  const current = superseded.size ? candidates.filter(row => !superseded.has(String(row.id || row.msgId))) : candidates;
  return filterCandidates(current, args.query, { ...args, bank, tags: args.tag }).filtered;
}

/** 完整搜索管线：可重建向量缓存 → TEMPR → 可选 rerank → 失败 RRF 回退。 */
export async function searchKookMemory(cfg, dir, args = {}) {
  const bank = args.bank || 'default';
  const limit = Math.max(1, Math.min(50, Number(args.limit) || 8));
  const maxTokens = Number(args.maxTokens || 4096);
  const candidateLimit = Math.max(limit, Math.min(300, Number(args.candidateLimit) || 300));
  const rows = Array.isArray(args.entries) ? args.entries : readMemory(dir);
  let entries = searchableEntries(rows, args);
  const modelQuery = args.injection ? withoutTags(args.query) : args.query;
  const providerName = cfg.embeddingProvider || 'none';
  let queryEmbedding;
  let embedding = 'disabled';
  let embeddingError = '';
  let embeddingSkipped = 0;
  let embeddingMissing = 0;
  if (entries.length && providerName !== 'none' && String(modelQuery || '').trim()) {
    try {
      const provider = createEmbeddingProvider(cfg, { signal: args.signal });
      const vectors = await embedWithCache(entries, provider, path.join(dir, 'vectors.json'), {
        skipContentSafety: true, onSkip: () => { embeddingSkipped++; },
        cacheOnly: args.embeddingCacheOnly === true,
        onCacheMiss: missing => { embeddingMissing = missing.length; },
      });
      entries = entries.map((entry, i) => ({ ...entry, embedding: vectors[i] }));
      args.signal?.throwIfAborted();
      queryEmbedding = await provider.encodeQuery(modelQuery);
      embedding = provider.kind;
      if (embeddingSkipped) embeddingError = `${embeddingSkipped} 条记忆因内容审核未生成向量，已跳过`;
    } catch (error) {
      args.signal?.throwIfAborted();
      embeddingError = `embedding 失败，已回退关键词/RRF：${error?.message || error}`;
      embedding = 'disabled';
      queryEmbedding = undefined;
    }
  }
  args.signal?.throwIfAborted();
  const base = searchMemories(entries, args.query || '', {
    bank, factTypes: args.factTypes, kinds: args.kinds, now: args.now,
    queryEmbedding, candidateLimit, limit: candidateLimit, maxTokens: Number.MAX_SAFE_INTEGER,
    window: args.window, tags: args.tag, semanticThreshold: args.semanticThreshold, injection: args.injection,
  });
  let results = base.results;
  let rerankerName = 'rrf';
  let note = '';
  if (base.candidateResults.length && String(modelQuery || '').trim()) {
    try {
      const reranker = createReranker(cfg, { signal: args.signal });
      if (reranker) {
        args.signal?.throwIfAborted();
        const scores = await reranker.predict(base.candidateResults.map(item => [modelQuery, embeddingInput(item.entry)]));
        results = applyBoosts(base.candidateResults, { rerankScores: scores, now: args.now });
        rerankerName = reranker.kind;
      }
    } catch (error) {
      args.signal?.throwIfAborted();
      note = `reranker 失败，已回退 RRF：${error?.message || error}`;
    }
  }
  if (!args.injection && (args.preferObservations ?? resolveBankConfig(rows, bank).recallPreferObservations)) {
    results = preferObservations(results, limit);
  }
  results = packBudget(results, { maxTokens }).slice(0, limit);
  return {
    ...base, results, embedding, embeddingMissing, reranker: rerankerName,
    note: [embeddingError, note].filter(Boolean).join('；'),
  };
}

/** 后台补全向量；显式召回仍使用上面的完整管线，自动注入可先看缓存。 */
export async function warmKookMemoryVectors(cfg, dir, args = {}) {
  if ((cfg.embeddingProvider || 'none') === 'none') return { warmed: 0, skipped: 0 };
  const provider = createEmbeddingProvider(cfg);
  const rows = searchableEntries(args.entries || readMemory(dir), args);
  let skipped = 0;
  const before = await embedWithCache(rows, provider, path.join(dir, 'vectors.json'), { cacheOnly: true });
  // new Array(n) 的空洞会被 filter/reduce 跳过，先物化再统计冷缓存缺失。
  const missing = Array.from(before).filter(vector => !Array.isArray(vector)).length;
  if (!missing) return { warmed: 0, skipped: 0 };
  await embedWithCache(rows, provider, path.join(dir, 'vectors.json'), {
    skipContentSafety: true, onSkip: () => { skipped++; },
  });
  return { warmed: missing - skipped, skipped };
}
