import fs from 'node:fs';
import { captureSource } from './capture-profiles.js';
import path from 'node:path';
import {
  requireChannel, readState, resolveKey, formatUnitMessage, kook, channelFor, cacheExists, rebuildCache, pullAdditions, writePrivate,
  readMemory, cacheStamp, commitMemory, removeMemory, defenseApply, dateOf, fitOrSplitUnit, diag,
} from './core.js';
import { normalizeUnit } from './units.js';
import { resolveBankConfig } from './banks.js';
import { prepareDocument, chunkText, contentHash } from './documents.js';
import { createLLMClient, extractFacts } from './llm.js';
import { createEmbeddingProvider, embedWithCache, cosineSimilarity } from './embeddings.js';
import { filterAutoCaptureUnits } from './capture-quality.js';
import { createRetainDedupChecker, resolveRetainDedupMode, resolveRetainDedupNearThreshold } from './retain-dedup.js';
import { withRetainLock } from './retain-lock.js';
import { validateState } from './fact-state.js';
import { clientDevice, deviceIdentity, stampDevice } from './devices.js';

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

// 排除隐式当前时间以及后续自动补出的链接。位置、标签、提示和显式关系都参与请求标识。
function requestHash(unit, mentionedAt, chunkCount) {
  const metadata = { ...unit.metadata };
  delete metadata.sourceDeviceName;
  if (metadata.deviceScope !== 'device') {
    delete metadata.sourceDevice;
    delete metadata.deviceScope;
  }
  return contentHash(JSON.stringify({ ...unit, metadata, eventDate: null, mentionedAt: mentionedAt || null, chunkCount }));
}

function savedParts(dir, parts, reuseComplete, pendingRequest) {
  const { splitRequest } = parts[0].metadata;
  const saved = new Map();
  if (parts.length < 2 || !splitRequest) return saved;
  let batchTime;
  for (const row of readMemory(dir)) {
    const meta = row.metadata;
    if (meta?.splitRequest !== splitRequest || meta.splitTotal !== parts.length || meta.editedAt) continue;
    const index = meta.splitIndex;
    if (!row.msgId || row.text !== parts[index]?.text) continue;
    // off 允许再次记录一份相同正文。续写时不能混用前一批的尾片。
    if (batchTime !== row.mentionedAt) saved.clear();
    batchTime = row.mentionedAt;
    saved.set(index, row);
  }
  if (saved.size === parts.length && !reuseComplete && pendingRequest !== splitRequest) saved.clear();
  return saved;
}

const pendingFile = dir => path.join(dir, 'retain.pending');

// 在 retain 锁内调用。历史核对失败时保留标记，避免尚未核对就再次发送。
async function ensureRetainIndex(cfg, dir, autoSaveCapture) {
  const pending = fs.existsSync(pendingFile(dir));
  if (pending && autoSaveCapture) throw new Error('另有未确认的写入，完成核对后再重试自动保存');
  if (pending || !cacheExists(dir)) await rebuildCache(cfg, dir);
  if (!pending) return;
  const request = fs.readFileSync(pendingFile(dir), 'utf8');
  fs.unlinkSync(pendingFile(dir));
  return request;
}

export async function persistNewUnit(cfg, dir, input, {
  enrich = true, bestEffortEmbedding = false, allowSplit = false, reuseComplete = false, mentionedAt, pendingRequest,
} = {}) {
  const source = normalizeUnit(input);
  const protectedLinks = source.links.length;
  if (protectedLinks) source.metadata.explicitLinks = protectedLinks;
  const channelId = channelFor(cfg, source) || requireChannel(cfg, readState(dir));
  const key = resolveKey(cfg);
  // 先只用稳定的输入预检。分片不带自动链接，重试时缓存增长或模型降级都不能改变边界。
  let plan = fitOrSplitUnit(source, key, {
    allowSplit, protectedLinks, splitRequest: allowSplit ? requestHash(source, mentionedAt) : undefined,
  });
  if (enrich && plan.units.length === 1) {
    const linked = await enrichUnitLinks(cfg, dir, source, { bestEffortEmbedding });
    try { plan = fitOrSplitUnit(linked, key, { protectedLinks }); }
    catch (error) {
      if (!/安全传输预算/.test(error.message)) throw error;
      // 连裁剪计数本身都放不下时，沿用已经通过预算检查的原始记录。
      plan.linkPruned = linked.links.length - protectedLinks;
    }
  }
  const { units, linkPruned = 0 } = plan;
  const saved = savedParts(dir, units, reuseComplete, pendingRequest);
  const originalTime = saved.values().next().value?.mentionedAt;
  const reusedIds = [];
  let note = '';
  if (linkPruned) note = `为符合 KOOK 传输预算，已裁剪 ${linkPruned} 条可重建弱链接`;
  if (units.some(part => part.metadata.hintsPruned)) note = [note, '为符合 KOOK 传输预算，已精简检索提示'].filter(Boolean).join('；');
  if (units.length > 1) note = [note, `正文超出传输预算，已切分为 ${units.length} 条子记忆（同文档，metadata.splitIndex/splitTotal 标记，按序拼接可还原）`].filter(Boolean).join('；');
  const entries = [];
  const resumable = units.length > 1 || source.metadata.chunkRequest;
  for (const [index, item] of units.entries()) {
    if (saved.has(index)) {
      reusedIds.push(saved.get(index).msgId);
      continue;
    }
    const part = originalTime ? normalizeUnit({ ...item, mentionedAt: originalTime }) : item;
    const wire = formatUnitMessage(part, key);
    // 仅记录请求摘要。服务端成功而响应丢失时，下次提交先从 KOOK 核对。
    if (resumable) fs.writeFileSync(pendingFile(dir), part.metadata.splitRequest || part.metadata.chunkRequest, { mode: 0o600 });
    const before = cacheStamp(dir);
    let sent;
    try {
      sent = await kook.send(cfg, channelId, wire);
      if (!sent?.msg_id) throw new Error('KOOK 未返回消息 id');
    } catch (cause) {
      if (units.length === 1) throw cause;
      const completedIds = [...reusedIds, ...entries.map(e => e.msgId)];
      const message = `${cause.message}。分片 ${index + 1}/${units.length} 未确认，已确认 id [${completedIds.join(', ')}]，请用相同参数重试`;
      throw Object.assign(new Error(message, { cause }), { completedIds, nextSplitIndex: index });
    }
    const ts = Number(sent.msg_timestamp) || Date.now();
    const entry = {
      ...part, id: String(sent.msg_id), msgId: String(sent.msg_id), ts,
      date: dateOf(part.mentionedAt || ts), createdAt: new Date(ts).toISOString(),
    };
    entries.push(entry);
    try {
      await commitMemory(dir, entry, before);
      if (resumable) fs.unlinkSync(pendingFile(dir));
    } catch (error) {
      if (resumable) throw new Error(`KOOK 已写入 ${entry.msgId}，本地登记失败，请用相同参数重试`, { cause: error });
      note = [note, `KOOK 已写入，缓存待重建：${error.message}`].filter(Boolean).join('；');
    }
  }
  return { entry: saved.get(0) || entries[0], entries, reusedIds, note, linkPruned };
}

export async function persistExistingUnit(cfg, dir, previous, input) {
  const unit = normalizeUnit(input);
  await kook.edit(cfg, previous.msgId, formatUnitMessage({ ...unit, date: previous.date }, resolveKey(cfg)));
  const entry = {
    ...unit, id: previous.msgId, msgId: previous.msgId, ts: previous.ts,
    date: previous.date || dateOf(previous.ts), createdAt: previous.createdAt,
    updatedAt: new Date().toISOString(),
  };
  await commitMemory(dir, entry);
  return entry;
}

export async function deletePersistedUnit(cfg, dir, msgId) {
  await kook.del(cfg, msgId);
  await removeMemory(dir, msgId);
}

export async function retainDocument(cfg, dir, args = {}) {
  const autoSaveCapture = !!captureSource(args.metadata);
  if (autoSaveCapture) {
    cfg = { ...cfg, embeddingProvider: 'none', retainDedup: 'block' };
    args = { ...args, mode: 'verbatim' };
  }
  validateState(args.retrieval);
  if (args.retrieval?.stateKey && (args.factType === 'observation' || (args.mode && args.mode !== 'verbatim'))) {
    throw new Error('stateKey 只适用于原始事实，请用 verbatim 一次写入一条');
  }
  if (args.retrieval?.stateKey) args = { ...args, mode: 'verbatim' };
  // 无效配置在任何请求前拒绝。只有重建与提交需要串行，模型抽取在锁外完成。
  const mode = resolveRetainDedupMode(cfg);
  resolveRetainDedupNearThreshold(cfg);
  const coldRequest = !cacheExists(dir) ? await withRetainLock(dir, () => ensureRetainIndex(cfg, dir, autoSaveCapture)) : undefined;
  // 保留字段只允许由当前写入流程生成。
  const metadata = { ...args.metadata };
  stampDevice(metadata, args[clientDevice] || deviceIdentity(cfg, dir, true), args.deviceScope, args.text);
  delete metadata.observationOrigin;
  if (args.factType === 'observation' && !args.autoCaptureFallback) metadata.observationOrigin = 'manual';
  for (const field of ['chunkRequest', 'chunkTotal', 'splitRequest', 'splitTotal', 'splitIndex', 'explicitLinks']) delete metadata[field];
  args = { ...args, metadata };
  const batch = await prepareRetain(cfg, dir, args, mode);
  return withRetainLock(dir, async () => {
    batch.pendingRequest = (await ensureRetainIndex(cfg, dir, autoSaveCapture)) ?? coldRequest;
    if (!autoSaveCapture || !args[clientDevice]) return commitRetain(cfg, dir, args, batch);
    // HTTP clients cannot see the writer's KOOK acknowledgement. If the writer
    // was interrupted, reconcile before consulting the local duplicate checker.
    const receipt = path.join(dir, 'autosave.pending');
    if (fs.existsSync(receipt) && (await pullAdditions(cfg, dir)).status === 'review')
      throw new Error('集中服务有未确认的自动保存，先核对索引');
    writePrivate(receipt, 'pending\n');
    const result = await commitRetain(cfg, dir, args, batch);
    if (result.count && !readMemory(dir).some(row => row.msgId === result.msgId))
      throw new Error('集中服务的自动保存需要核对');
    fs.unlinkSync(receipt);
    return result;
  });
}

async function prepareRetain(cfg, dir, args, dedupMode) {
  const bank = args.bank || 'default';
  const bankConfig = resolveBankConfig(readMemory(dir), bank);
  const defended = defenseApply(cfg, args.text || '');
  const requestedMode = args.mode || bankConfig.retainExtractionMode;
  const single = args.factType === 'observation' || (args.kind && args.kind !== 'memory');
  const prepared = prepareDocument(defended.text, {
    documentId: args.documentId, mode: single ? 'verbatim' : requestedMode,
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
  const makeUnit = (chunk, extra = {}, chunkTotal = 1) => {
    const factType = args.factType || 'world';
    const autoTag = factType === 'experience' ? '#exp' : factType === 'observation' ? '#observation' : factType === 'opinion' ? '#opinion' : '#fact';
    const unit = normalizeUnit({
      ...args, bank, kind: args.kind || (factType === 'observation' ? 'observation' : 'memory'),
      factType, text: chunk.text,
      documentId: prepared.documentId, chunkId: chunk.id,
      contentHash: prepared.contentHash, mentionedAt,
      tags: [...new Set([...(args.tags || ['#fact']), autoTag])],
      ...extra,
      metadata: {
        ...args.metadata, mode: actualMode, chunkIndex: chunk.index,
        ...(chunkTotal > 1 ? { chunkTotal } : {}), ...extra.metadata,
      },
    });
    if (chunkTotal > 1 && (args.documentId || autoCaptureQuality || dedupMode === 'block')) {
      // 兼容 v0.5.2 已写入的 chunkRequest，块总数在旧版也单独参与哈希。
      const metadata = { ...unit.metadata };
      delete metadata.chunkTotal;
      unit.metadata.chunkRequest = requestHash({ ...unit, metadata }, args.mentionedAt, chunkTotal);
    }
    return unit;
  };

  const fitChunks = () => {
    if (single) return prepared.chunks.map(chunk => makeUnit(chunk));
    const key = resolveKey(cfg);
    let chunks = prepared.chunks;
    for (;;) {
      const batch = chunks.map(chunk => makeUnit(chunk, {}, chunks.length));
      try {
        for (const unit of batch) {
          const explicit = unit.links.length ? { explicitLinks: unit.links.length } : {};
          formatUnitMessage({ ...unit, metadata: { ...unit.metadata, ...explicit, linkPruned: 99 } }, key);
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
          units.push(makeUnit(chunk, { metadata: { extractionFallback: reason } }, prepared.chunks.length));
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
          units.push(makeUnit(chunk, { metadata: { extractionFallback: 'empty-llm-result' } }, prepared.chunks.length));
        } else {
          for (const fact of facts) {
            const clean = defenseApply(cfg, fact.text);
            // A conversation can contain both portable decisions and a
            // machine-local checkout. Classify each extracted fact separately.
            const metadata = { ...fact.metadata };
            stampDevice(metadata, { id: args.metadata.sourceDevice, name: args.metadata.sourceDeviceName }, args.deviceScope, clean.text);
            units.push(normalizeUnit({ ...fact, text: clean.text, metadata, links: [...(args.links || []), ...fact.links] }));
          }
        }
      }
    }
  }

  return { bank, prepared, requestedMode, actualMode, degraded, notes, units, autoCaptureQuality };
}

async function commitRetain(cfg, dir, args, batch) {
  const { bank, prepared, requestedMode, actualMode, notes, autoCaptureQuality } = batch;
  let { degraded, units } = batch;
  const dedup = createRetainDedupChecker(cfg, dir);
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
  const similar = [];
  const persisted = [];
  const reusedIds = [];
  const previous = new Map();
  if (units.some(unit => unit.metadata.chunkRequest)) {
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
      if (match?.kind === 'near') {
        similar.push({ matchedId: match.entry.id || match.entry.msgId, score: Number(match.score.toFixed(4)) });
      } else if (match?.kind === 'exact') {
        const matchedId = String(match.entry.id ?? match.entry.msgId ?? '');
        duplicates.push({
          text: unit.text,
          matchedId,
          matchedMsgId: match.entry.msgId ?? null,
          match: match.kind,
          score: null,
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
          },
        };
      }
    }
    const result = await persistNewUnit(cfg, dir, target, {
      bestEffortEmbedding: !!autoCaptureQuality || dedup.enabled,
      allowSplit: true, mentionedAt: args.mentionedAt, pendingRequest: batch.pendingRequest,
      reuseComplete: !!args.documentId || !!autoCaptureQuality || dedup.mode === 'block',
    });
    persisted.push(result);
    reusedIds.push(...result.reusedIds);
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
    autoCaptureQuality.linkPruned = persisted.reduce((sum, item) => sum + item.linkPruned, 0);
  }
  if (reusedIds.length) notes.push(`已复用 ${reusedIds.length} 个相同文档分块或分片`);
  if (similar.length) notes.push(`${similar.length} 条内容相似但有差异，已保留新增内容`);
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
    duplicates, similar,
    notes,
  };
}
