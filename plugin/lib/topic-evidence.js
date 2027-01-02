import { createHash } from 'node:crypto';
import { lowValueAutoFactReason, normalizeFactText } from './capture-quality.js';
import { detectPromptInjection, redactSecrets } from './defense.js';
import { deviceKey, localContext } from './devices.js';
import { fold, versionTokens } from './retrieval-hints.js';
import { recordRevision, originalRow } from './reconcile.js';

export const TOPIC_MODE = 'shared-excerpts-v1';
export const managedTopic = (m) => m.kind === 'mental_model' && m.payload?.managedBy === TOPIC_MODE;
export const digest = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
export const topicId = (bank, tag) => 'topic-' + digest([bank, tag]).slice(0, 12);
const idOf = (r) => String(r.id || r.msgId);
export const documentOf = (r) => String(r.documentId || r.contentHash || idOf(r));
const generic =
  /^#(?:fact|exp|experience|world|auto-capture|observation|mental-model|opinion|document|project|topic|default|general|other|项目|其他|通用)$/iu;
const safe = (s) => !detectPromptInjection(s).length && !redactSecrets(s).hits.length;
export const publicTopic = (tag) =>
  typeof tag === 'string' && /^#[\p{L}\p{N}_.-]{2,48}$/u.test(tag) && !generic.test(tag) && safe(tag);
export const topicFact = (r) =>
  r.kind === 'memory' &&
  !!(r.id || r.msgId) &&
  !r.metadata?.extractionFallback &&
  !deviceKey(r) &&
  !localContext(r.text) &&
  !lowValueAutoFactReason(r.text) &&
  safe(r.text);

// An excerpt can contain several unrelated details. Do not inject it
// unless the user names the topic and explicitly requests an overview.
export function asksTopicOverview(query, tag) {
  const q = fold(query);
  if (!publicTopic(tag) || q.length > 160 || versionTokens(q).size || localContext(q)) return false;
  if (
    !/(概况|概述|总览|概览|全貌|综述|整体进展|整体情况|近期进展|项目进展|心智模型|主题摘要|总体情况|overview|summari[sz]e|recap)/iu.test(
      q,
    )
  )
    return false;
  const name = fold(tag.slice(1));
  const start = q.indexOf(name);
  if (start < 0) return false;
  const left = q[start - 1] || '';
  const right = q[start + name.length] || '';
  return !/[a-z0-9_.-]/i.test(left) && !/[a-z0-9_-]/i.test(right);
}

const time = (r) => Math.max(Number(r.ts) || 0, Number(r.metadata?.editedAt) || 0);
function excerpt(row, limit) {
  const text = row.text.replace(/\s+/gu, ' ').trim();
  let bytes = 0,
    lead = '',
    count = 0;
  for (const point of text) {
    bytes += Buffer.byteLength(JSON.stringify(point)) - 2;
    if (bytes > limit || ++count > 128) break;
    lead += point;
  }
  if (lead === text) return text;
  const last = (markers) => Math.max(...markers.map((mark) => lead.lastIndexOf(mark)));
  const sentence = last(['。', '！', '？', '. ']);
  if (sentence >= 12) return lead.slice(0, sentence + 1);
  const clause = last(['，', '；', ', ', '; ', ' ']);
  return (clause >= lead.length * 0.6 ? lead.slice(0, clause) : lead) + '…';
}

function dated(row, index, text) {
  const date = String(row.date || row.mentionedAt || '').slice(0, 10);
  return '[' + (index + 1) + '] ' + (/^\d{4}-\d{2}-\d{2}$/.test(date) ? date + ' ' : '') + text;
}

// Match different documents to different statements. Repeated chunks
// and copies of the same text cannot raise the support threshold.
export function topicEvidence(active, bank, tag) {
  const rows = active
    .map((r) => r[originalRow] || r)
    .filter((r) => (r.bank || 'default') === bank && r.tags?.includes(tag) && topicFact(r))
    .sort((a, b) => time(b) - time(a) || idOf(a).localeCompare(idOf(b)));
  const byDoc = new Map();
  for (const row of rows) {
    const doc = documentOf(row);
    if (!byDoc.has(doc)) byDoc.set(doc, []);
    byDoc.get(doc).push(row);
  }
  // Reserve room for the clear header, bank, repeated scope and evidence IDs.
  const width = Math.max(
    65,
    265 - Math.ceil((Buffer.byteLength(String(tag)) * 5 + Buffer.byteLength(bank)) / 5),
  );
  const selected = new Map();
  function pick(doc, seen) {
    for (const row of byDoc.get(doc)) {
      const key = normalizeFactText(excerpt(row, width));
      if (seen.has(key)) continue;
      seen.add(key);
      const previous = selected.get(key);
      if (!previous || pick(documentOf(previous), seen)) {
        selected.set(key, row);
        return true;
      }
    }
    return false;
  }
  for (const doc of byDoc.keys()) {
    pick(doc, new Set());
    if (selected.size >= 5) break;
  }
  const sources = [...selected.values()].sort((a, b) => time(b) - time(a) || idOf(a).localeCompare(idOf(b)));
  return {
    facts: rows.length,
    documents: byDoc.size,
    sufficient: sources.length >= 3,
    basedOn: sources.map(idOf),
    text: sources.map((r, i) => dated(r, i, excerpt(r, width))).join('\n'),
    revision: digest(sources.map((r) => [idOf(r), recordRevision(r)])),
    lastMemorySeenAt: Math.max(0, ...sources.map(time)),
  };
}

export function topicState(model, active) {
  const tag = model.scope?.[0];
  if (model.incomplete) return 'incomplete';
  if (
    model.scope?.length !== 1 ||
    !publicTopic(tag) ||
    topicId(model.bank, tag) !== model.modelId ||
    model.documentId ||
    model.chunkId ||
    model.metadata?.chunkCount > 1
  )
    return 'conflict';
  const support = topicEvidence(active, model.bank, tag);
  if (!support.sufficient) return 'insufficient';
  return support.revision === model.payload.topicRevision &&
    support.text === model.text &&
    JSON.stringify(support.basedOn) === JSON.stringify(model.payload.basedOn)
    ? 'current'
    : 'changed';
}
