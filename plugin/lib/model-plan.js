import { createHash } from 'node:crypto';
import { factStates, selectView } from './fact-state.js';
import { groupMentalModels, isMentalModelStale } from './mental-models.js';
import { deviceRows } from './devices.js';
import { lowValueAutoFactReason, normalizeFactText } from './capture-quality.js';
import { detectPromptInjection, redactSecrets } from './defense.js';

const idOf = (row) => String(row.id || row.msgId);
const generic =
  /^#(?:fact|exp|experience|world|auto-capture|observation|mental-model|opinion|document|project|topic|default|general|other|项目|其他|通用)$/iu;

// Report reasons, never evidence bodies or dangling IDs. Count only the
// current bank, and do not infer that an absent source was deleted.
export function modelPlan(rows, bank = 'default', now = Date.now()) {
  const scoped = rows.filter((r) => (r.bank || 'default') === bank);
  const models = groupMentalModels(scoped);
  const states = factStates(scoped, now);
  const active = selectView(deviceRows(scoped), { view: 'current', now, forAnswer: true });
  const facts = active.filter((r) => r.kind === 'memory');
  const byId = new Map(active.map((r) => [idOf(r), r]));
  const known = new Set(scoped.map(idOf));
  const coveredTags = new Set();
  const coveredGroups = [];
  const documentOf = (row) => String(row.documentId || row.contentHash || idOf(row));
  const existing = models.map((model) => {
    const scope = model.scope || model.tags || [];
    const refs = model.payload?.basedOn || [];
    const reasons = {};
    const increment = (key) => {
      reasons[key] = (reasons[key] || 0) + 1;
    };
    const seen = Number(model.payload?.lastMemorySeenAt || 0);
    if (model.text === '（尚未生成）') increment('notGenerated');
    for (const ref of refs) {
      const row = byId.get(ref);
      if (!row) increment(states.get(ref) || (known.has(ref) ? 'restricted' : 'missing'));
      else if (Number(row.metadata?.editedAt) > seen) increment('edited');
    }
    const included = facts.filter((f) => !scope.length || f.tags?.some((t) => scope.includes(t)));
    for (const f of included) if (Math.max(f.ts || 0, f.metadata?.editedAt || 0) > seen) increment('newFacts');
    for (const t of scope) coveredTags.add(t);
    if (scope.length) coveredGroups.push(new Set(included.map(documentOf)));
    return {
      modelId: model.modelId,
      scoped: !!scope.length,
      scopeFacts: included.length,
      references: refs.length,
      stale: isMentalModelStale(model, active),
      reasons,
    };
  });
  const groups = new Map();
  for (const row of facts) {
    if (
      row.metadata?.extractionFallback ||
      lowValueAutoFactReason(row.text) ||
      detectPromptInjection(row.text).length ||
      redactSecrets(row.text).hits.length
    )
      continue;
    for (const tag of new Set(row.tags || [])) {
      // Scope selection currently matches public tags exactly. Private
      // hints or entity names must never be promoted to public labels.
      if (
        generic.test(tag) ||
        coveredTags.has(tag) ||
        !/^#[\p{L}\p{N}_.-]{2,48}$/u.test(tag) ||
        redactSecrets(tag).hits.length ||
        detectPromptInjection(tag).length
      )
        continue;
      if (!groups.has(tag)) groups.set(tag, { tag, documents: new Set(), texts: new Set(), facts: 0 });
      const group = groups.get(tag);
      group.documents.add(documentOf(row));
      group.texts.add(normalizeFactText(row.text));
      group.facts++;
    }
  }
  const chosen = [];
  for (const group of [...groups.values()].sort(
    (a, b) => b.documents.size - a.documents.size || a.tag.localeCompare(b.tag),
  )) {
    if (group.documents.size < 3 || group.texts.size < 3) continue;
    if (
      coveredGroups.some((documents) => {
        let common = 0;
        for (const doc of group.documents) if (documents.has(doc)) common++;
        return common >= group.documents.size * 0.8;
      })
    )
      continue;
    chosen.push(group);
    coveredGroups.push(group.documents);
    if (chosen.length === 5) break;
  }
  const proposals = chosen
    .map(({ tag, facts, documents }) => {
      const name = tag.slice(1);
      const modelId =
        'topic-' +
        createHash('sha256')
          .update(JSON.stringify([bank, tag]))
          .digest('hex')
          .slice(0, 12);
      return {
        tag,
        facts,
        documents: documents.size,
        modelId,
        name,
        scope: [tag],
        sourceQuery: `${name} 有哪些仍有效的决策、约束和待确认事项？请区分历史变化，标明证据不足之处。`,
      };
    })
    .filter((p) => !models.some((m) => m.modelId === p.modelId));
  const observations = scoped.filter((r) => r.kind === 'observation');
  const summary = {
    models: models.length,
    ready: existing.filter((m) => !m.stale).length,
    sharedFacts: facts.length,
    observations: observations.length,
    activeObservations: active.filter((r) => r.kind === 'observation').length,
    unverified: observations.filter((r) => states.get(idOf(r)) === 'unverified').length,
    staleObservations: observations.filter((r) => states.get(idOf(r)) === 'stale').length,
  };
  return { ok: true, action: 'plan', bank, preview: true, summary, existing, proposals };
}
