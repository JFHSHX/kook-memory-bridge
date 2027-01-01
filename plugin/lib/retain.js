import path from 'node:path';
import {
  requireChannel, readState, resolveKey, formatUnitMessage, kook, channelFor, cacheExists, rebuildCache,
  readMemory, appendMemory, writeMemory, defenseApply, dateOf, fitOrSplitUnit, diag,
} from './core.js';
import { normalizeUnit } from './units.js';
import { resolveBankConfig } from './banks.js';
import { prepareDocument, chunkText, contentHash } from './documents.js';
import { createLLMClient, extractFacts } from './llm.js';
import { createEmbeddingProvider, embedWithCache, cosineSimilarity } from './embeddings.js';
import { filterAutoCaptureUnits } from './capture-quality.js';
import { createRetainDedupChecker } from './retain-dedup.js';

const entityNames = unit => new Set((unit.entities || []).map(e => e.canonical || String(e.name || e).toLocaleLowerCase()));

export async function enrichUnitLinks(cfg, dir, input, { bestEffortEmbedding = false } = {}) {
  const unit = normalizeUnit(input);
  const candidates = readMemory(dir).filter(e => e.bank === unit.bank && e.kind === 'memory');
  const links = [...unit.links];
  const mine = entityNames(unit);
  if (mine.size) {
    const shared = candidates.filter(e => [...entityNames(e)].some(name => mine.has(name)))
      .sort((a, b) => b.ts - a.ts).slice(0, 5);
    for (const entry of shared) links.push({ target: entry.msgId, type: 'entity', weight: 1 });
  }
  const event = Date.parse(unit.occurredStart || unit.mentionedAt);
  const nearby = candidates.filter(e => e.factType === unit.factType && Math.abs(Date.parse(e.occurredStart || e.mentionedAt || e.date) - event) <= 86400000)
    .sort((a, b) => Math.abs(Date.parse(a.occurredStart || a.mentionedAt || a.date) - event) - Math.abs(Date.parse(b.occurredStart || b.mentionedAt || b.date) - event))
    .slice(0, 20);
  for (const entry of nearby) {
    const hours = Math.abs(Date.parse(entry.occurredStart || entry.mentionedAt || entry.date) - event) / 3600000;
    links.push({ target: entry.msgId, type: 'temporal', weight: Math.max(0.3, 1 - hours / 24) });
  }
  let embeddingFallback = '';
  let embeddingSkipped = 0;
  if ((cfg.embeddingProvider || 'none') !== 'none' && candidates.length) {
    try {
      const provider = createEmbeddingProvider(cfg);
      let unitError;
      const vectors = await embedWithCache([...candidates, unit], provider, path.join(dir, 'vectors.json'), {
        skipContentSafety: true,
        onSkip: ({ i, error }) => { if (i === candidates.length) unitError = error; else embeddingSkipped++; },
      });
      if (unitError) throw unitError;
      const query = vectors.at(-1);
      const semantic = candidates.map((entry, i) => ({ entry, score: cosineSimilarity(query, vectors[i]) }))
        .filter(x => x.score >= 0.7).sort((a, b) => b.score - a.score).slice(0, 5);
      for (const { entry, score } of semantic) links.push({ target: entry.msgId, type: 'semantic', weight: score });
    } catch (error) {
      if (!bestEffortEmbedding) throw error;
      // 自动沉淀的核心是保存记忆；可选语义链接失败不能再次丢失整轮对话。
      embeddingFallback = /HTTP 422|content safety/i.test(String(error?.message || error)) ? 'content-safety' : 'embedding-error';
    }
  }
  return normalizeUnit({ ...unit, links, metadata: { ...unit.metadata, ...(embeddingFallback ? { embeddingFallback } : {}), ...(embeddingSkipped ? { embeddingSkipped } : {}) } });
}

export async function persistNewUnit(cfg, dir, input, { enrich = true, bestEffortEmbedding = false, allowSplit = false } = {}) {
  const unit = enrich ? await enrichUnitLinks(cfg, dir, input, { bestEffortEmbedding }) : normalizeUnit(input);
  const channelId = channelFor(cfg, unit) || requireChannel(cfg, readState(dir));
  const key = resolveKey(cfg);
  const { units, linkPruned = 0 } = fitOrSplitUnit(unit, key, { allowSplit });
  let note = '';
  if (linkPruned) note = `为符合 KOOK 传输预算，已裁剪 ${linkPruned} 条可重建弱链接`;
  if (units.length > 1) note = [note, `正文超出传输预算，已切分为 ${units.length} 条子记忆（同文档，metadata.splitIndex/splitTotal 标记，按序拼接可还原）`].filter(Boolean).join('；');
  const entries = [];
  for (const part of units) {
    const sent = await kook.send(cfg, channelId, formatUnitMessage(part, key));
    const ts = Number(sent.msg_timestamp) || Date.now();
    entries.push({
      ...part, id: String(sent.msg_id), msgId: String(sent.msg_id), ts,
      date: dateOf(part.mentionedAt || ts), createdAt: new Date(ts).toISOString(),
    });
  }
  try { for (const entry of entries) appendMemory(dir, entry); }
  catch (error) { note = [note, `KOOK 已写入，缓存待重建：${error?.message || error}`].filter(Boolean).join('；'); }
  return { entry: entries[0], entries, note };
}

export async function persistExistingUnit(cfg, dir, previous, input) {
  const unit = normalizeUnit(input);
  await kook.edit(cfg, previous.msgId, formatUnitMessage({ ...unit, date: previous.date }, resolveKey(cfg)));
  const entry = {
    ...unit, id: previous.msgId, msgId: previous.msgId, ts: previous.ts,
    date: previous.date || dateOf(previous.ts), createdAt: previous.createdAt,
    updatedAt: new Date().toISOString(),
  };
  const rows = readMemory(dir);
  writeMemory(dir, rows.some(e => e.msgId === previous.msgId)
    ? rows.map(e => e.msgId === previous.msgId ? entry : e)
    : [...rows, entry]);
  return entry;
}

export async function deletePersistedUnit(cfg, dir, msgId) {
  await kook.del(cfg, msgId);
  const rows = readMemory(dir);
  writeMemory(dir, rows.filter(e => e.msgId !== msgId));
}

export async function retainDocument(cfg, dir, args = {}) {
  // 无效 retainDedup 配置在这里 fail-fast，避免先做 LLM 抽取再报错。
  const dedup = createRetainDedupChecker(cfg, dir);
  // 缓存丢失后先从 KOOK 重建，避免 recall 把新文件当作完整索引。
  if (!cacheExists(dir)) await rebuildCache(cfg, dir);
  const bank = args.bank || 'default';
  const bankConfig = resolveBankConfig(readMemory(dir), bank);
  const defended = defenseApply(cfg, args.text || '');
  const requestedMode = args.mode || bankConfig.retainExtractionMode;
  const prepared = prepareDocument(defended.text, {
    documentId: args.documentId, mode: requestedMode,
    // 提取输入上限，chunks 写入还需按实际密文长度预检。
    chunkSize: Math.min(1200, Number(args.chunkSize || bankConfig.retainChunkSize) || 1200),
    overlap: args.overlap ?? 120,
  });
  const ts = Date.now();
  const mentionedAt = args.mentionedAt || new Date(ts).toISOString();
  let actualMode = requestedMode;
  let degraded = '';
  const notes = defended.hits.length ? [`Defense 已脱敏：${defended.hits.join(', ')}`] : [];
  let units = [];
  const autoCaptureQuality = args.autoCaptureFallback ? { extracted: 0, empty: 0, lowValue: 0, duplicates: 0, persisted: 0, linkPruned: 0 } : null;
  const makeUnit = (chunk, extra = {}) => {
    const factType = args.factType || 'world';
    const autoTag = factType === 'experience' ? '#exp' : factType === 'observation' ? '#observation' : factType === 'opinion' ? '#opinion' : '#fact';
    return normalizeUnit({
      ...args, bank, kind: args.kind || (factType === 'observation' ? 'observation' : 'memory'),
      factType, text: chunk.text,
      documentId: prepared.documentId, chunkId: chunk.id,
      contentHash: prepared.contentHash, mentionedAt,
      tags: [...new Set([...(args.tags || ['#fact']), autoTag])],
      metadata: { ...(args.metadata || {}), mode: actualMode, chunkIndex: chunk.index },
      ...extra,
    });
  };

  const fitChunks = () => {
    const key = resolveKey(cfg);
    let chunks = prepared.chunks;
    for (;;) {
      const batch = chunks.map(chunk => makeUnit(chunk));
      if (args.documentId && !autoCaptureQuality && batch.length > 1) {
        for (const unit of batch) {
          // 只为有明确文档 ID 的多块写入保留幂等标识，单条重复事实仍可强化证据。
          unit.metadata.chunkRequest = contentHash(JSON.stringify({
            ...unit, eventDate: null, mentionedAt: args.mentionedAt || null, chunkCount: batch.length,
          }));
        }
      }
      try {
        for (const unit of batch) {
          formatUnitMessage({ ...unit, metadata: { ...unit.metadata, linkPruned: 99 } }, key);
        }
        return batch;
      } catch (error) {
        const largest = Math.max(...chunks.map(chunk => chunk.text.length));
        if (largest <= 200 || !/安全传输预算/.test(error.message)) throw error;
        chunks = chunkText(defended.text.trim(), { maxChars: Math.max(200, Math.floor(largest / 2)), overlap: args.overlap ?? 120 });
      }
    }
  };
  if (['chunks', 'verbatim'].includes(requestedMode)) {
    units = requestedMode === 'chunks' ? fitChunks() : prepared.chunks.map(chunk => makeUnit(chunk));
  } else {
    const client = createLLMClient(cfg);
    if (!client.enabled) {
      actualMode = 'chunks';
      degraded = 'llm-not-configured';
      notes.push('未配置 LLM，已明确降级为 chunks；未执行伪抽取');
      units = fitChunks();
    } else {
      for (const chunk of prepared.chunks) {
        let facts;
        try {
          facts = await extractFacts(client, {
            content: chunk.text, mode: requestedMode,
            mission: [bankConfig.retainMission, args.customInstructions].filter(Boolean).join('\n'),
            now: new Date(mentionedAt).toISOString(),
            bank, documentId: prepared.documentId, chunkId: chunk.id,
            tags: args.tags, privateTags: args.privateTags, context: args.context || '', mentionedAt, factType: args.factType,
            metadata: { ...(args.metadata || {}), mode: actualMode, contentHash: prepared.contentHash },
            retrievalTagAllowlist: cfg.retrievalTagAllowlist,
          });
        } catch (error) {
          // 自动沉淀不能因上游内容审核或格式偏差而静默丢失整轮对话。
          // 手动 retain 保持严格失败；自动模式明确标记并保存已脱敏原文。
          if (!args.autoCaptureFallback) throw error;
          const reason = /HTTP 422|content safety/i.test(String(error?.message || error)) ? 'content-safety' : 'extraction-error';
          degraded = reason;
          notes.push(`${chunk.id} 自动抽取不可用（${reason}），已按脱敏原文保留`);
          units.push(makeUnit(chunk, { metadata: { mode: actualMode, extractionFallback: reason } }));
          continue;
        }
        if (autoCaptureQuality) autoCaptureQuality.extracted += facts.length;
        if (!facts.length) {
          if (args.autoCaptureFallback) {
            autoCaptureQuality.empty++;
            notes.push(`${chunk.id} 没有耐用事实，已跳过自动抓取`);
            continue;
          }
          notes.push(`${chunk.id} 未抽得事实，已按原文保留`);
          units.push(makeUnit(chunk, { metadata: { mode: actualMode, extractionFallback: 'empty-llm-result' } }));
        } else {
          for (const fact of facts) {
            const clean = defenseApply(cfg, fact.text);
            units.push(normalizeUnit({ ...fact, text: clean.text }));
          }
        }
      }
    }
  }

  if (autoCaptureQuality) {
    const filtered = filterAutoCaptureUnits(units, readMemory(dir));
    units = filtered.units;
    autoCaptureQuality.lowValue = filtered.lowValue.length;
    autoCaptureQuality.duplicates = filtered.duplicates.length;
    if (filtered.lowValue.length) notes.push(`自动去噪跳过 ${filtered.lowValue.length} 条低价值内容`);
    if (filtered.duplicates.length) notes.push(`自动去重跳过 ${filtered.duplicates.length} 条同文档、同事发时间的规范化重复`);
  }

  // 检查与持久化交织进行：每写入一条立即 adopt 进检查器池，
  // 批内重复（含 LLM 一次抽出的相同事实）因此能命中真实 id。
  const duplicates = [];
  const persisted = [];
  const reusedIds = [];
  const previous = new Map();
  if (args.documentId && actualMode === 'chunks' && !autoCaptureQuality && units.length > 1) {
    for (const row of readMemory(dir)) {
      if (row.bank === bank && row.documentId === prepared.documentId && row.contentHash === prepared.contentHash
          && row.metadata?.chunkRequest && !row.metadata.editedAt) previous.set(row.metadata.chunkRequest, row);
    }
  }
  for (const unit of units) {
    const saved = previous.get(unit.metadata.chunkRequest);
    if (saved && saved.text === unit.text && saved.chunkId === unit.chunkId) {
      reusedIds.push(saved.msgId);
      continue;
    }
    let target = unit;
    if (dedup.enabled) {
      const match = await dedup.check(unit);
      if (match) {
        const matchedId = String(match.entry.id ?? match.entry.msgId ?? '');
        duplicates.push({
          text: unit.text,
          matchedId,
          matchedMsgId: match.entry.msgId ?? null,
          match: match.kind,
          score: match.score == null ? null : Number(match.score.toFixed(4)),
          action: dedup.mode === 'block' ? 'skipped' : 'marked',
        });
        if (dedup.mode === 'block') continue;
        // reinforce：仍写入以保留证据链，只在新记忆标记来源；绝不修改已有记忆本身。
        target = {
          ...unit,
          metadata: {
            ...(unit.metadata || {}),
            duplicateOf: matchedId,
            duplicateMatch: match.kind,
            ...(match.score == null ? {} : { duplicateScore: Number(match.score.toFixed(4)) }),
          },
        };
      }
    }
    const result = await persistNewUnit(cfg, dir, target, { bestEffortEmbedding: args.autoCaptureFallback === true, allowSplit: true });
    persisted.push(result);
    if (dedup.enabled) for (const entry of result.entries) dedup.adopt(entry);
  }
  if (dedup.enabled && duplicates.length) {
    diag(dir, 'retain_dedup', {
      mode: dedup.mode,
      skipped: duplicates.filter(item => item.action === 'skipped').length,
      marked: duplicates.filter(item => item.action === 'marked').length,
      matches: duplicates.map(item => ({ match: item.match, score: item.score, matchedId: item.matchedId })),
    });
  }
  const entries = persisted.flatMap(x => x.entries);
  if (autoCaptureQuality) {
    autoCaptureQuality.persisted = entries.length;
    autoCaptureQuality.linkPruned = entries.reduce((sum, entry) => sum + (Number(entry.metadata?.linkPruned) || 0), 0);
  }
  if (reusedIds.length) notes.push(`已复用 ${reusedIds.length} 个相同文档分块`);
  notes.push(...persisted.map(x => x.note).filter(Boolean));
  const embeddingFallback = [...new Set(entries.map(entry => entry.metadata?.embeddingFallback).filter(Boolean))];
  if (embeddingFallback.length) {
    notes.push(`embedding 不可用（${embeddingFallback.join(', ')}），已跳过语义链接并保留记忆`);
    if (!degraded) degraded = `embedding-${embeddingFallback[0]}`;
  }
  if (dedup.enabled && duplicates.length) {
    if (autoCaptureQuality) autoCaptureQuality.crossDocumentDuplicates = duplicates.length;
    const matchedIds = [...new Set(duplicates.map(item => item.matchedId).filter(Boolean))];
    notes.push(dedup.mode === 'block'
      ? `retainDedup=block：跳过 ${duplicates.length} 条与现有记忆重复的内容${matchedIds.length ? `（已有 id: ${matchedIds.join('、')}）` : ''}；如属更正请改用 kook_edit`
      : `retainDedup=reinforce：${duplicates.length} 条与现有记忆重复，已写入并标记 duplicateOf 以保留证据链`);
  }
  return {
    ok: true, bank, documentId: prepared.documentId, contentHash: prepared.contentHash,
    requestedMode, actualMode, degraded: degraded || null, embeddingFallback,
    count: entries.length, ids: entries.map(e => e.msgId), facts: entries, reusedIds,
    id: entries[0]?.id || reusedIds[0], msgId: entries[0]?.msgId || reusedIds[0], date: entries[0]?.date,
    tags: entries[0]?.tags || [], text: entries[0]?.text,
    quality: autoCaptureQuality,
    duplicates,
    notes,
  };
}
