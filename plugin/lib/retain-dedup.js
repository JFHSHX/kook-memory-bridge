import path from 'node:path';
import { readMemory, diag } from './core.js';
import { normalizeFactText } from './capture-quality.js';
import { createEmbeddingProvider, embedWithCache, cosineSimilarity } from './embeddings.js';

export const RETAIN_DEDUP_MODES = ['off', 'block', 'reinforce'];
export const DEFAULT_RETAIN_DEDUP_MODE = 'off';
export const DEFAULT_RETAIN_DEDUP_NEAR_THRESHOLD = 0.93;
export const MIN_RETAIN_DEDUP_NEAR_THRESHOLD = 0.5;
export const MAX_RETAIN_DEDUP_NEAR_THRESHOLD = 1;
const MIN_NEAR_TEXT_LENGTH = 6;

/**
 * retainDedup 三态（默认 off 保持现有行为）：
 * - off：不检查，跨文档重复继续写入（交给 consolidation 强化证据的现有语义不变）。
 * - block：跳过与现有 raw fact 精确/近似重复的新增，返回已有 id（堵新增）。
 * - reinforce：仍写入以保留证据链，但在新记忆 metadata 标记 duplicateOf/duplicateMatch。
 * KOOK 频道是唯一事实源；本模块只拦“新增”，绝不修改或删除已有记忆（raw facts 不可变）。
 */
export function resolveRetainDedupMode(cfg = {}) {
  const raw = cfg?.retainDedup;
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_RETAIN_DEDUP_MODE;
  const mode = String(raw).trim().toLocaleLowerCase();
  if (!RETAIN_DEDUP_MODES.includes(mode)) throw new Error(`未知 retainDedup: ${raw}；可选 ${RETAIN_DEDUP_MODES.join(' | ')}`);
  return mode;
}

export function resolveRetainDedupNearThreshold(cfg = {}) {
  const raw = cfg?.retainDedupNearThreshold;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_RETAIN_DEDUP_NEAR_THRESHOLD;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < MIN_RETAIN_DEDUP_NEAR_THRESHOLD || value > MAX_RETAIN_DEDUP_NEAR_THRESHOLD) {
    throw new Error(`retainDedupNearThreshold 必须在 ${MIN_RETAIN_DEDUP_NEAR_THRESHOLD} 与 ${MAX_RETAIN_DEDUP_NEAR_THRESHOLD} 之间：${raw}`);
  }
  return value;
}

const dedupKey = entry => `${entry.bank || 'default'}\0${entry.factType || 'world'}\0${normalizeFactText(entry.text)}`;
const timesCompatible = (a, b) => (a.occurredStart || '') === (b.occurredStart || '') && (a.occurredEnd || '') === (b.occurredEnd || '');

/**
 * 为一次 retainDocument 调用创建重复检查器。
 * - 精确匹配：规范化（NFKC、大小写、空白、首尾标点）后同 bank + factType 文本相同，
 *   且 occurredStart/End 兼容（与自动抓取幂等键同语义；mentionedAt 默认 now，不参与比较）。
 * - 近似匹配：仅当 embedding 已配置（与语义链接同门槛）时计算余弦相似度 ≥ 阈值；
 *   任何 embedding 失败都 fail-open（只放弃近似匹配，不阻断写入，diag 记录）。
 * - 池只含 kind=memory 的 raw facts：observation/mental_model/directive 永不参与去重；
 *   adopt() 把本批已持久化的单元加入池，批内重复因此也能拿到真实 id。
 */
export function createRetainDedupChecker(cfg = {}, dir, { nearThreshold } = {}) {
  const mode = resolveRetainDedupMode(cfg);
  const threshold = nearThreshold ?? resolveRetainDedupNearThreshold(cfg);
  if (mode === 'off') return { mode, enabled: false, threshold, check: async () => null, adopt() {} };
  const embeddingConfigured = (cfg.embeddingProvider || 'none') !== 'none';
  let provider = null;
  let providerBroken = false;
  const all = readMemory(dir).filter(e => e.kind === 'memory');
  const exact = new Map();
  const indexEntry = entry => {
    const key = dedupKey(entry);
    if (!exact.has(key)) exact.set(key, []);
    exact.get(key).push(entry);
  };
  for (const entry of all) indexEntry(entry);

  const getProvider = () => {
    if (!embeddingConfigured || providerBroken) return null;
    if (provider) return provider;
    try {
      provider = createEmbeddingProvider(cfg);
      return provider;
    } catch (error) {
      providerBroken = true;
      diag(dir, 'retain_dedup_embedding_unavailable', { message: String(error?.message || error) });
      return null;
    }
  };

  const check = async unit => {
    const candidates = (exact.get(dedupKey(unit)) || []).filter(entry => timesCompatible(entry, unit));
    if (candidates.length) return { entry: candidates[0], kind: 'exact', score: null };
    const activeProvider = getProvider();
    if (!activeProvider) return null;
    if (normalizeFactText(unit?.text).length < MIN_NEAR_TEXT_LENGTH) return null;
    try {
      const pool = all.filter(entry => (entry.bank || 'default') === (unit.bank || 'default')
        && (entry.factType || 'world') === (unit.factType || 'world')
        && timesCompatible(entry, unit)
        && normalizeFactText(entry.text).length >= MIN_NEAR_TEXT_LENGTH);
      if (!pool.length) return null;
      const vectors = await embedWithCache([...pool, unit], activeProvider, path.join(dir, 'vectors.json'), { skipContentSafety: true });
      const query = vectors.at(-1);
      if (!query) return null;
      let best = null;
      pool.forEach((entry, i) => {
        const vector = vectors[i];
        if (!vector) return;
        const score = cosineSimilarity(query, vector);
        if (score >= threshold && (!best || score > best.score)) best = { entry, kind: 'near', score };
      });
      return best;
    } catch (error) {
      // fail-open：embedding 失败只放弃近似匹配，绝不阻断写入。
      diag(dir, 'retain_dedup_near_error', { message: String(error?.message || error) });
      return null;
    }
  };

  const adopt = entry => {
    if (!entry) return;
    all.push(entry);
    indexEntry(entry);
  };

  return { mode, enabled: true, threshold, check, adopt };
}
