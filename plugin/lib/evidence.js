import { factStates } from './fact-state.js';
import { tokenize } from './retrieval.js';
import { canonicalTag, fold, genericTerms } from './retrieval-hints.js';
import { recordRevision } from './reconcile.js';

export const evidenceSchema = {
  type: 'object',
  required: ['action'],
  additionalProperties: false,
  description: '明确核对来源后再 link。dismiss 暂不推荐该修订，reset 清空驳回，undo 撤销人工关联。',
  properties: {
    action: { type: 'string', enum: ['link', 'dismiss', 'reset', 'undo'] },
    sources: {
      type: 'array',
      minItems: 1,
      maxItems: 4,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'revision'],
        properties: { id: { type: 'string' }, revision: { type: 'string' } },
      },
    },
  },
};

const projects = (row) =>
  [...(row.tags || []), ...(row.privateTags || [])].map(canonicalTag).filter((t) => t.startsWith('project/'));
const entities = (row) => (row.entities || []).map((e) => fold(e.name || e)).filter(Boolean);
const words = (row) => new Set(tokenize(row.text).filter((t) => t.length >= 2 && !genericTerms.has(t)));
const linked = (row) => row.metadata?.observationOrigin === 'linked';
export function reviewGroup(row) {
  return [projects(row)[0]?.slice(8) || '未分项目', row.documentId || '无文档'].join(' · ');
}

// Candidates are deliberately independent of the injection ranking. They never
// become evidence without an explicit edit against the two displayed revisions.
export function candidates(row, records, states, original) {
  const selected = [];
  const terms = words(row),
    names = entities(row),
    scope = projects(row);
  const dismissed = row.payload?.dismissedEvidence || [];
  for (const fact of records) {
    if (fact.bank !== row.bank || fact.kind !== 'memory' || states.has(String(fact.id)) || !fact.msgId)
      continue;
    const other = projects(fact);
    const project = scope.some((s) => other.includes(s));
    if (scope.length && other.length && !project) continue;
    const sameDoc = !!row.documentId && fact.documentId === row.documentId;
    const sameEntity = entities(fact).some((s) => names.includes(s));
    const tokens = words(fact);
    const common = [...tokens].filter((t) => terms.has(t));
    const overlap = (2 * common.length) / (terms.size + tokens.size || 1);
    if (!sameDoc && !sameEntity && (common.length < 2 || overlap < 0.12)) continue;
    const id = String(fact.id);
    const revision = recordRevision(original.get(id));
    if (dismissed.some((x) => x.id === id && x.revision === revision)) continue;
    const reasons = [
      sameDoc && '同文档',
      project && '同项目',
      sameEntity && '同实体',
      common.length && '共同词 ' + common.slice(0, 4).join('、'),
    ].filter(Boolean);
    const score =
      overlap * 4 +
      Number(sameDoc) * 3 +
      Number(project) +
      Number(sameEntity) +
      0.1 / (1 + Math.abs(row.ts - fact.ts) / 86400000);
    selected.push({ id, revision, text: fact.text, ts: fact.ts, reasons, score });
  }
  return selected
    .sort((a, b) => b.score - a.score || b.ts - a.ts)
    .slice(0, 3)
    .map(({ score, ...result }) => result);
}

export function detach(row, metadata) {
  const payload = { ...row.payload };
  delete payload.sourceFacts;
  delete payload.consolidatedAt;
  delete metadata.observationOrigin;
  return { payload, sourceMemoryIds: [], proofCount: 1 };
}

export async function updateEvidence(row, metadata, request, records, checkLive) {
  const { action, sources } = request || {};
  if (
    row.kind !== 'observation' ||
    (row.sourceMemoryIds?.length && !linked(row)) ||
    ['manual', 'reviewed'].includes(row.metadata?.observationOrigin)
  )
    throw new Error('仅可为待核实观察关联或撤销人工来源');
  if (action === 'undo' && linked(row)) return detach(row, metadata);
  const payload = { ...row.payload };
  if (action === 'reset') {
    delete payload.dismissedEvidence;
    return { payload };
  }
  if (
    !['link', 'dismiss'].includes(action) ||
    linked(row) ||
    !Array.isArray(sources) ||
    !sources.length ||
    sources.length > 4 ||
    new Set(sources.map((s) => s?.id)).size !== sources.length
  )
    throw new Error('来源操作无效，请先撤销已有人工关联或选择 1–4 条不同的原始事实');
  const sameBank = records.filter((r) => r.bank === row.bank);
  const states = factStates(sameBank);
  const verified = [];
  for (const source of sources) {
    const fact = sameBank.find((r) => r.id === source?.id && r.kind === 'memory' && r.msgId && r.id !== row.id);
    if (!fact || states.has(String(fact.id)) || recordRevision(fact) !== source.revision)
      throw new Error('来源无效、已变更或已失效，请在同库中重新选择原始事实');
    await checkLive(fact, source.revision);
    verified.push({ id: String(fact.id), revision: source.revision, editedAt: fact.metadata?.editedAt || 0 });
  }
  if (action === 'dismiss') {
    payload.dismissedEvidence = [...(payload.dismissedEvidence || []), ...verified].slice(-12);
    return { payload };
  }
  metadata.observationOrigin = 'linked';
  return {
    sourceMemoryIds: verified.map((f) => f.id),
    proofCount: verified.length,
    payload: { ...payload, sourceFacts: verified, consolidatedAt: new Date().toISOString() },
  };
}
