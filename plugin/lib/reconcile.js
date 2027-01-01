import { createHash } from 'node:crypto';

// Compare only persisted fields. Local IDs, timestamps of cache writes and derived
// hints are not part of a remote revision. Object key order is immaterial.
const fields = [
  'bank',
  'kind',
  'text',
  'factType',
  'context',
  'tags',
  'privateTags',
  'retrieval',
  'entities',
  'links',
  'mentionedAt',
  'occurredStart',
  'occurredEnd',
  'documentId',
  'chunkId',
  'metadata',
  'contentHash',
  'confidence',
  'proofCount',
  'sourceMemoryIds',
  'scope',
  'modelId',
  'question',
  'payload',
];
const stable = (value) =>
  Array.isArray(value)
    ? value.map(stable)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, stable(value[key])]),
        )
      : value;
const signature = (row) => JSON.stringify(fields.map((k) => stable(row[k])));
export const originalRow = Symbol('originalRow');
export function recordRevision(row) {
  return createHash('sha256').update(signature(row[originalRow] || row)).digest('hex').slice(0, 32);
}
const id = (r) => String(r.msgId || r.id);
const index = (rows) => new Map(rows.map((r) => [id(r), r]));
const chunk = (r) => JSON.stringify([r.bank, r.modelId, r.documentId, r.chunkId]);
const count = (rows) => {
  const byKind = Object.create(null);
  for (const row of rows) byKind[row.kind || 'memory'] = (byKind[row.kind || 'memory'] || 0) + 1;
  return { count: rows.length, byKind: { ...byKind }, sampleIds: rows.slice(0, 10).map(id) };
};

export function compareIndex(local, remote) {
  const a = index(local),
    b = index(remote);
  const added = remote.filter((row) => !a.has(id(row)));
  const removed = local.filter((row) => !b.has(id(row)));
  const updated = remote.filter((row) => {
    const prior = a.get(id(row));
    return prior && signature(prior) !== signature(row);
  });
  const chunks = new Set(added.filter((r) => r.kind === 'document' && r.modelId).map(chunk));
  const replacedChunks = removed.filter(
    (r) => r.kind === 'document' && r.modelId && chunks.has(chunk(r)),
  ).length;
  return {
    local: local.length,
    remote: remote.length,
    duplicateLocalIds: local.length - a.size,
    added: count(added),
    localOnly: count(removed),
    updated: count(updated),
    replacedChunks,
    unchanged: remote.length - added.length - updated.length,
  };
}

// Bind a confirmation to the actual ciphertext and the local cache revision.
// Channel pagination order may change between the preview and the second scan.
export function previewRevision(messages, channels, stamp) {
  const hash = createHash('sha256').update(JSON.stringify([channels, stamp]));
  for (const id of [...messages.keys()].sort()) {
    const item = messages.get(id);
    hash.update(JSON.stringify([id, item.target_id, item.create_at, item.content]));
  }
  return hash.digest('hex');
}
