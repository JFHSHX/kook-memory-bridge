import path from 'node:path';
import { readMemory } from './core.js';
import { searchMemories, applyBoosts, packBudget } from './retrieval.js';
import { createEmbeddingProvider, createReranker, embedWithCache, embeddingInput } from './embeddings.js';

/** 完整搜索管线：可重建向量缓存 → TEMPR → 可选 rerank → 失败 RRF 回退。 */
export async function searchKookMemory(cfg, dir, args = {}) {
  const bank = args.bank || 'default';
  const limit = Math.max(1, Math.min(50, Number(args.limit) || 8));
  const maxTokens = Number(args.maxTokens || 4096);
  const candidateLimit = Math.max(limit, Math.min(300, Number(args.candidateLimit) || 300));
  let entries = (Array.isArray(args.entries) ? args.entries : readMemory(dir)).filter(e => e.bank === bank);
  const providerName = cfg.embeddingProvider || 'none';
  let queryEmbedding;
  let embedding = 'disabled';
  let embeddingError = '';
  let embeddingSkipped = 0;
  let embeddingMissing = 0;
  if (providerName !== 'none' && String(args.query || '').trim()) {
    try {
      const provider = createEmbeddingProvider(cfg);
      const vectors = await embedWithCache(entries, provider, path.join(dir, 'vectors.json'), {
        skipContentSafety: true, onSkip: () => { embeddingSkipped++; },
        cacheOnly: args.embeddingCacheOnly === true,
        onCacheMiss: missing => { embeddingMissing = missing.length; },
      });
      entries = entries.map((entry, i) => ({ ...entry, embedding: vectors[i] }));
      queryEmbedding = await provider.encodeQuery(args.query);
      embedding = provider.kind;
      if (embeddingSkipped) embeddingError = `${embeddingSkipped} 条记忆因内容审核未生成向量，已跳过`;
    } catch (error) {
      embeddingError = `embedding 失败，已回退关键词/RRF：${error?.message || error}`;
      embedding = 'disabled';
      queryEmbedding = undefined;
    }
  }
  const base = await searchMemories(entries, args.query || '', {
    bank, factTypes: args.factTypes, kinds: args.kinds, now: args.now,
    queryEmbedding, candidateLimit, limit: candidateLimit, maxTokens: Number.MAX_SAFE_INTEGER,
    window: args.window, tags: args.tag, semanticThreshold: args.semanticThreshold,
  });
  let results = base.results;
  let rerankerName = 'rrf';
  let note = '';
  const reranker = createReranker(cfg);
  if (reranker && base.candidateResults.length && String(args.query || '').trim()) {
    try {
      const scores = await reranker.predict(base.candidateResults.map(item => [args.query, embeddingInput(item.entry)]));
      results = packBudget(applyBoosts(base.candidateResults, { rerankScores: scores, now: args.now }), { maxTokens }).slice(0, limit);
      rerankerName = reranker.kind;
    } catch (error) {
      note = `reranker 失败，已回退 RRF：${error?.message || error}`;
      results = packBudget(base.results, { maxTokens }).slice(0, limit);
    }
  } else {
    results = packBudget(base.results, { maxTokens }).slice(0, limit);
  }
  return {
    ...base, results, embedding, embeddingMissing, reranker: rerankerName,
    note: [embeddingError, note].filter(Boolean).join('；'),
  };
}

/** 后台补全向量；显式召回仍使用上面的完整管线，自动注入可先看缓存。 */
export async function warmKookMemoryVectors(cfg, dir, { bank = 'default', entries } = {}) {
  if ((cfg.embeddingProvider || 'none') === 'none') return { warmed: 0, skipped: 0 };
  const provider = createEmbeddingProvider(cfg);
  const rows = (Array.isArray(entries) ? entries : readMemory(dir)).filter(entry => entry.bank === bank);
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
