import { assertBankId } from './banks.js';
import { cacheExists, diag, formatUnitMessage, readMemory, rebuildCache, resolveKey } from './core.js';
import { deviceRows } from './devices.js';
import { selectView } from './fact-state.js';
import { groupMentalModels, createMentalModel } from './mental-models.js';
import { modelPlan } from './model-plan.js';
import { recordRevision } from './reconcile.js';
import { persistExistingUnit, persistNewUnit } from './retain.js';
import { withRetainLock, withMessageLock } from './retain-lock.js';
import { TOPIC_MODE, digest, managedTopic, topicEvidence, topicState } from './topic-evidence.js';

import { automaticBanks } from './topic-scheduler.js';

const LIMIT = 3;
const conflict = (message) => Object.assign(new Error(message), { code: 'REVISION_CONFLICT' });

export function planTopics(rows, bank, now = Date.now()) {
  const scoped = rows.filter((r) => (r.bank || 'default') === bank);
  const active = selectView(deviceRows(scoped), { view: 'current', forAnswer: true, now });
  const { proposals } = modelPlan(scoped, bank, now);
  const items = [],
    changes = [];
  function inspect(modelId, tag, model) {
    const support = topicEvidence(active, bank, tag);
    let reason = model ? topicState(model, active) : support.sufficient ? 'new' : 'insufficient';
    if (!model && scoped.some((r) => r.kind === 'document' && r.modelId === modelId)) reason = 'conflict';
    let action = 'skip';
    if (reason === 'new' || reason === 'changed') {
      if (changes.length >= LIMIT) reason = 'budget';
      else {
        action = model ? 'refresh' : 'create';
        changes.push({ modelId, tag, model, support });
      }
    }
    items.push({ modelId, tag, action, reason, documents: support.documents, facts: support.facts });
  }
  for (const m of groupMentalModels(scoped).filter(managedTopic)) inspect(m.modelId, m.scope?.[0], m);
  for (const p of proposals) inspect(p.modelId, p.tag);
  // Include the version of every input, even an edit which keeps counts unchanged.
  const planId = digest([
    TOPIC_MODE,
    bank,
    items,
    changes.map((c) => [c.support.revision, c.support.text]),
    scoped.map((r) => [r.id, r.msgId, r.ts, recordRevision(r)]),
  ]);
  return { planId, items, changes };
}

function materialize({ modelId, tag, support }, bank, now) {
  const name = tag.slice(1);
  const model = createMentalModel(
    {
      bank,
      modelId,
      name,
      sourceQuery: name + ' 的近期共享事实有哪些？',
      scope: [tag],
      tags: ['#mental-model', tag],
      trigger: 'topic',
    },
    now,
  );
  return {
    ...model,
    text: support.text,
    payload: {
      ...model.payload,
      managedBy: TOPIC_MODE,
      lastRefreshMode: 'extractive',
      lastRefreshedAt: new Date(now).toISOString(),
      lastMemorySeenAt: support.lastMemorySeenAt,
      basedOn: support.basedOn,
      topicRevision: support.revision,
    },
  };
}

// A one-message replacement leaves no placeholder or half-written model.
// Only already-managed records can be updated. No LLM or embedding call.
export async function maintainTopics(cfg, dir, args) {
  const bank = assertBankId(args.bank);
  const automatic = automaticBanks(cfg).includes(bank);
  function prepare() {
    if (!cacheExists(dir)) throw new Error('没有本地索引，请先预检并同步频道');
    return planTopics(readMemory(dir), bank);
  }
  if (args.dryRun !== false) {
    const { planId, items } = prepare();
    return { ok: true, action: 'maintain', bank, automatic, preview: true, planId, items };
  }
  if (!/^[a-f0-9]{64}$/.test(args.expectedPlan || '')) throw new Error('维护主题需要预览返回的 expectedPlan');
  return withRetainLock(dir, async () => {
    const plan = prepare();
    if (args.expectedPlan !== plan.planId) throw conflict('主题或证据已变化，请重新预览');
    const result = {
      ok: true,
      action: 'maintain',
      bank,
      automatic,
      preview: false,
      items: plan.items,
      created: 0,
      refreshed: 0,
    };
    if (!plan.changes.length) return result;
    const check = await rebuildCache(cfg, dir, { dryRun: true });
    const d = check.diff;
    if (!check.ok || !d || d.duplicateLocalIds || d.added.count || d.localOnly.count || d.updated.count)
      throw conflict('索引与频道尚未对齐，请在数据同步中全量预检并核对后重新预览');
    if (prepare().planId !== plan.planId) throw conflict('预检期间证据已变化，请重新预览');
    const now = Date.now();
    const key = resolveKey(cfg);
    const ready = plan.changes.map((change) => {
      const unit = materialize(change, bank, now);
      formatUnitMessage(unit, key);
      return { ...change, unit };
    });
    try {
      for (const { model, modelId, unit, support, tag } of ready) {
        await withMessageLock(dir, model?.msgId || 'topic:' + modelId, async () => {
          // A second local edit or time boundary during the batch invalidates this item.
          const current = planTopics(readMemory(dir), bank).changes.find((c) => c.modelId === modelId);
          if (
            !current ||
            current.tag !== tag ||
            current.support.revision !== support.revision ||
            current.support.text !== support.text ||
            current.model?.msgId !== model?.msgId ||
            (model && recordRevision(current.model) !== recordRevision(model))
          )
            throw conflict('维护期间证据或模型已变化');
          if (model) {
            await persistExistingUnit(cfg, dir, model, unit);
            result.refreshed++;
          } else {
            const saved = await persistNewUnit(cfg, dir, unit, { enrich: false });
            if (!saved.entry || saved.note) throw new Error('主题的本地登记未确认');
            result.created++;
          }
        });
      }
    } catch (error) {
      const message =
        '主题维护中断，已确认 ' + (result.created + result.refreshed) + ' 项。请先全量预检，核对频道后再试';
      diag(dir, 'topic_interrupted', { created: result.created, refreshed: result.refreshed });
      if (error.code === 'REVISION_CONFLICT') throw conflict(message);
      throw new Error(message, { cause: error });
    }
    diag(dir, 'topic_maintenance', { created: result.created, refreshed: result.refreshed });
    return { ...result, note: '已新建 ' + result.created + ' 个主题，更新 ' + result.refreshed + ' 个主题' };
  });
}
