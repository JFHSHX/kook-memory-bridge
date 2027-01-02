import { factStates } from './fact-state.js';

const bankOf = (r) => r.bank || 'default';
const idOf = (r) => String(r.id || r.msgId);
const docKey = (r) => JSON.stringify([bankOf(r), r.modelId, r.documentId || null]);
const modelKey = (r) => JSON.stringify([bankOf(r), r.modelId]);
const sequence = (r) => {
  const n = r.metadata?.chunkIndex;
  const match = /^chunk-(\d+)$/.exec(r.chunkId || '');
  const value = n ?? (match ? Number(match[1]) : undefined);
  return Number.isSafeInteger(value) && value >= 0 && (!match || Number(match[1]) === value) ? value : null;
};

// Work on observed indices, never allocate according to an imported block count.
export function chunkHealth(rows, requireMain = false) {
  const indexes = new Set();
  const counts = new Set();
  let duplicates = 0,
    invalid = 0,
    max = -1;
  for (const [i, row] of rows.entries()) {
    const count = row.metadata?.chunkCount ?? row.metadata?.chunkTotal;
    if (count !== undefined) {
      if (Number.isSafeInteger(count) && count > 0) counts.add(count);
      else invalid++;
    }
    let n = sequence(row);
    if (requireMain && i === 0 && row.metadata?.chunkIndex === undefined && !row.chunkId) n = 0;
    if (n === null) {
      invalid++;
      continue;
    }
    if (requireMain && (i === 0) !== (n === 0)) invalid++;
    if (indexes.has(n)) duplicates++;
    indexes.add(n);
    max = Math.max(max, n);
  }
  const [declared] = counts;
  if (counts.size > 1 || declared <= max) invalid++;
  const gaps = Math.max(declared || 0, max + 1) - indexes.size;
  const missing = [];
  let next = 0;
  for (const n of [...indexes].sort((a, b) => a - b).concat(declared || max + 1)) {
    while (next < n && missing.length < 32) missing.push(next++);
    next = n + 1;
  }
  return { gaps, duplicates, invalid, missing, issue: Boolean(gaps || duplicates || invalid) };
}

export function modelGroups(rows) {
  const mains = [],
    chunks = new Map(),
    counts = new Map();
  for (const row of rows) {
    if (row.kind === 'mental_model') {
      mains.push(row);
      counts.set(modelKey(row), (counts.get(modelKey(row)) || 0) + 1);
    } else if (row.kind === 'document' && row.modelId) {
      const key = docKey(row);
      if (!chunks.has(key)) chunks.set(key, []);
      chunks.get(key).push(row);
    }
  }
  const linked = new Set();
  const groups = mains.map((main) => {
    const key = docKey(main);
    linked.add(key);
    const docs = chunks.get(key) || [];
    const incomplete =
      !main.modelId || counts.get(modelKey(main)) > 1 || chunkHealth([main, ...docs], true).issue;
    return { main, docs, incomplete };
  });
  let orphanChunks = 0;
  for (const [key, parts] of chunks) if (!linked.has(key)) orphanChunks += parts.length;
  return { groups, orphanChunks };
}

export function legacyPages(rows) {
  const pages = new Map();
  for (const row of rows) {
    if (row.kind !== 'observation' || row.metadata?.source !== 'hindsight') continue;
    const page = row.metadata.sourcePageId;
    const key = JSON.stringify([bankOf(row), page || null, page ? null : row.documentId || idOf(row)]);
    if (!pages.has(key)) pages.set(key, []);
    pages.get(key).push(row);
  }
  return [...pages.values()].map((parts) => {
    const health = chunkHealth(parts);
    const pageId = parts[0].metadata.sourcePageId;
    const ambiguous = !pageId || new Set(parts.map((r) => r.documentId)).size !== 1;
    return { pageId, parts, ...health, ambiguous, issue: health.issue || ambiguous };
  });
}

// Only counts leave the bank. Page identifiers and message text stay local.
export function diagnostics(rows, sources, states = factStates(rows)) {
  const { groups, orphanChunks } = modelGroups(rows);
  const models = { total: groups.length, incomplete: 0, orphanChunks, split: sources ? 0 : null };
  for (const { main, docs, incomplete } of groups) {
    if (incomplete) models.incomplete++;
    if (sources && docs.some((d) => sources.get(idOf(d)) !== sources.get(idOf(main)))) models.split++;
  }
  const legacy = { pages: 0, observations: 0, unverified: 0, issues: 0, gaps: 0, duplicates: 0 };
  for (const page of legacyPages(rows)) {
    legacy.pages++;
    legacy.observations += page.parts.length;
    legacy.unverified += page.parts.filter((r) => states.get(idOf(r)) === 'unverified').length;
    if (page.issue) legacy.issues++;
    legacy.gaps += page.gaps;
    legacy.duplicates += page.duplicates;
  }
  const evidence = { unverified: 0, stale: 0 };
  for (const row of rows) {
    if (row.kind !== 'observation') continue;
    const state = states.get(idOf(row));
    if (state === 'unverified' || state === 'stale') evidence[state]++;
  }
  return { models, legacy, evidence };
}
