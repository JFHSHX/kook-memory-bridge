import {
  readMemory, rebuildCache, cacheExists,
} from './core.js';
import { resolveBankConfig, makeDirectiveUnit } from './banks.js';
import { searchKookMemory } from './search.js';
import {
  createLLMClient, completeObservationDecisions,
  buildMentalModelDeltaPrompt, buildReflectPrompt,
} from './llm.js';
import { reconcileObservation, scopeVariants, scopeKey, observationsAreStale } from './consolidation.js';
import {
  createMentalModel, isMentalModelStale, refreshMentalModel, applyMentalModelDelta,
  groupMentalModels, splitMentalModelContent, mentalModelDocumentId,
} from './mental-models.js';
import { persistNewUnit, persistExistingUnit, deletePersistedUnit } from './retain.js';
import { runReflectAgent } from './reflect-agent.js';
import { ConsolidationRunner } from './consolidation-state.js';
import { runtimeQuestion, runtimeReply } from './identity.js';
import { queryView, viewFields, selectView } from './fact-state.js';
import { validateCron } from './cron.mjs';
import { withMessageLock } from './retain-lock.js';
import { recordRevision } from './reconcile.js';
import { clientDevice, deviceRows } from './devices.js';
import { maintainTopics } from './topic-maintenance.js';
import { managedTopic } from './topic-evidence.js';
import { modelPlan } from './model-plan.js';

const output = render => ({ schema: { type: 'object' }, render });
const text = value => [{ type: 'text', text: value }];
const idOf = e => String(e.id || e.msgId);
const scheduleFields = {
  refresh_cron: { type: 'string' }, full_refresh_cron: { type: 'string' },
  refresh_after_consolidation: { type: 'boolean' },
  min_refresh_interval_seconds: { type: 'integer', minimum: 0 },
};

function validateSchedule(schedule) {
  if (schedule === undefined) return 'manual';
  if (!schedule || typeof schedule !== 'object' || Array.isArray(schedule)) throw new Error('schedule 必须是对象');
  for (const [key, value] of Object.entries(schedule)) {
    if (!Object.hasOwn(scheduleFields, key)) throw new Error('未知调度字段 ' + key);
    if (key.endsWith('_cron')) validateCron(value);
    else if (key === 'min_refresh_interval_seconds') {
      if (!Number.isSafeInteger(value) || value < 0) throw new Error('刷新间隔必须为非负整数');
    } else if (typeof value !== 'boolean') throw new Error('refresh_after_consolidation 必须为布尔值');
  }
  return schedule;
}

export function createAdvancedTools(cfg, dir) {
  async function ensureCache() { if (!cacheExists(dir)) await rebuildCache(cfg, dir); }

  const reflectTool = {
    name: 'kook_reflect',
    description: 'Hindsight 风格分层反思：mental models（stale 回查）→ observations → raw facts，应用 bank disposition/directives；无 LLM 时只返回证据。',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string' }, bank: { type: 'string' },
        ...viewFields,
        limit: { type: 'integer', description: '每层证据上限，默认 6' },
        maxTokens: { type: 'integer' }, tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['question'], additionalProperties: false,
    },
    output: output((_a, v) => text(v.answer
      ? `${v.answer}\n\n依据: ${v.basedOn.join(', ') || '(无引用)'}`
      : `证据模式（未配置 LLM）：mental=${v.evidence?.mentalModels.length || 0} observation=${v.evidence?.observations.length || 0} raw=${v.evidence?.memories.length || 0}\n${v.note || ''}`)),
    timeoutMs: 180000,
    isConcurrencySafe: false,
    execute: async args => {
      if (!String(args.question || '').trim()) throw new Error('kook_reflect: question 不能为空');
      queryView(args);
      if (runtimeQuestion(args.question, args)) return runtimeReply(args.question);
      await ensureCache();
      const bank = args.bank || 'default';
      const client = createLLMClient(cfg);
      const limit = Math.max(1, Math.min(20, Number(args.limit) || 6));
      const result = await runReflectAgent({
        cfg: { ...cfg, [clientDevice]: args[clientDevice] }, dir, question: args.question, bank, limit, maxTokens: args.maxTokens || 6000, view: args.view, asOf: args.asOf,
        tags: args.tags || [], client, maxIterations: args.maxIterations || cfg.reflectMaxIterations || 10,
        decisionModel: args.decisionModel ?? cfg.decisionModel ?? true,
      });
      return { ok: true, ...result };
    },
  };

  const consolidationRunner = new ConsolidationRunner(dir);
  const consolidateTool = {
    name: 'kook_consolidate',
    description: '整合 observations：scope 隔离、证据并集、重复强化、纠正保留历史；无 LLM 时 append-only＋精确去重，raw facts 永不改。',
    parameters: {
      type: 'object',
      properties: {
        bank: { type: 'string' }, scopeMode: { type: 'string', enum: ['combined', 'per_tag', 'all_combinations', 'shared'] },
        factIds: { type: 'array', items: { type: 'string' }, description: '只整合指定 raw fact ids' },
        full: { type: 'boolean', description: '重新处理全部被观察覆盖的 facts' },
      },
      additionalProperties: false,
    },
    output: output((_a, v) => text(`观察整合（${v.mode}）：创建 ${v.created}，更新 ${v.updated}，删除 ${v.deleted}，跳过 ${v.skipped}${v.note ? `\n${v.note}` : ''}`)),
    timeoutMs: 300000,
    isConcurrencySafe: false,
    execute: async (args = {}) => {
      await ensureCache();
      const bank = args.bank || 'default';
      return consolidationRunner.run(bank, async () => {
      const rows = readMemory(dir);
      const wanted = args.factIds ? new Set(args.factIds.map(String)) : null;
      const bankConfig = resolveBankConfig(rows, bank);
      if (!bankConfig.enableObservations) {
        return { ok: true, mode: 'disabled', created: 0, updated: 0, deleted: 0, skipped: 0, note: '当前 bank 已关闭 observations' };
      }
      const active = selectView(deviceRows(rows.filter(e => e.bank === bank)), { view: 'current' });
      const raw = active.filter(e => e.kind === 'memory');
      const rawById = new Map(raw.map(f => [idOf(f), f]));
      const observations = active.filter(e => e.kind === 'observation' && e.metadata?.observationOrigin !== 'linked' && !observationsAreStale(e, rawById));
      const groups = new Map();
      for (const fact of raw) {
        if (wanted && !wanted.has(idOf(fact))) continue;
        const scopes = args.scopeMode ? scopeVariants(fact.tags, args.scopeMode) : [fact.scope || fact.tags || []];
        for (const scope of scopes) {
          const key = scopeKey(scope);
          if (!groups.has(key)) {
            const existing = observations.filter(o => scopeKey(o.scope || o.tags) === key);
            const covered = new Set(existing.flatMap(o => o.sourceMemoryIds || []));
            groups.set(key, { scope, facts: [], existing, covered });
          }
          const group = groups.get(key);
          if (args.full || wanted || !group.covered.has(idOf(fact))) group.facts.push(fact);
        }
      }
      if (![...groups.values()].some(g => g.facts.length)) return { ok: true, mode: 'noop', created: 0, updated: 0, deleted: 0, skipped: 0, note: '没有待整合的新事实' };
      const client = createLLMClient(cfg);
      const counts = { created: 0, updated: 0, deleted: 0, skipped: 0 };
      const apply = async (group, groupFacts, decision, existing) => {
        const result = reconcileObservation({
          observation: existing, facts: groupFacts,
          decision: { ...decision, scope: group.scope, bank }, now: Date.now(),
        });
        if (result.action === 'skip') { counts.skipped++; return; }
        if (existing) {
          // A human may have edited or deleted the observation while the model was processing it.
          return withMessageLock(dir, existing.msgId, async () => {
            const current = readMemory(dir).find(row => row.msgId === existing.msgId && row.bank === bank);
            if (!current || recordRevision(current) !== recordRevision(existing)) {
              throw new Error('观察已变化，请重新执行整合');
            }
            if (result.action === 'delete') {
              await deletePersistedUnit(cfg, dir, existing.msgId);
              group.existing.splice(group.existing.indexOf(existing), 1);
              counts.deleted++;
            } else {
              const saved = await persistExistingUnit(cfg, dir, existing, result.observation);
              group.existing[group.existing.indexOf(existing)] = saved;
              counts.updated++;
            }
          });
        }
        if (result.action === 'delete') throw new Error('找不到当前作用域中的 observation');
        const saved = await persistNewUnit(cfg, dir, result.observation, { enrich: false });
        group.existing.push(saved.entry);
        counts.created++;
      };

      if (!client.enabled) {
        const normalize = text => String(text).toLocaleLowerCase().replace(/\s+/g, ' ').trim();
        for (const group of groups.values()) {
          for (const fact of group.facts) {
            const existing = group.existing.find(o => normalize(o.text) === normalize(fact.text));
            if (existing?.sourceMemoryIds.includes(idOf(fact))) { counts.skipped++; continue; }
            await apply(group, [fact], {
              action: existing ? 'update' : 'create', effect: existing ? 'repeats' : 'adds',
              text: fact.text, sourceMemoryIds: [idOf(fact)],
            }, existing);
          }
        }
        return { ok: true, mode: 'append-only', ...counts, note: '未配置 LLM，仅新增及精确去重' };
      }

      for (const group of groups.values()) {
        for (let offset = 0; offset < group.facts.length; offset += 50) {
          const groupFacts = group.facts.slice(offset, offset + 50);
          const decisions = await completeObservationDecisions(client, {
            observations: group.existing.map(o => ({ id: idOf(o), text: o.text, sourceMemoryIds: o.sourceMemoryIds, scope: o.scope })),
            facts: groupFacts.map(f => ({ id: idOf(f), text: f.text, occurredStart: f.occurredStart, occurredEnd: f.occurredEnd, mentionedAt: f.mentionedAt })),
            mission: bankConfig.observationsMission,
          }, { maxTokens: 4000 });
          for (const decision of decisions) {
            const target = ['new', 'create'].includes(decision.action) ? null
              : group.existing.find(o => idOf(o) === String(decision.observationId || decision.id));
            await apply(group, groupFacts, decision, target);
          }
        }
      }
      return { ok: true, mode: 'llm-reconcile', ...counts, note: '' };
      }, { facts: () => readMemory(dir).filter(e => e.bank === bank && e.kind === 'memory') });
    },
  };

  async function persistChunkedMentalModel(previous, refreshed) {
    const chunks = splitMentalModelContent(refreshed.text, 400);
    const documentId = mentalModelDocumentId(previous.modelId);
    const previousDocuments = readMemory(dir).filter(e => e.bank === previous.bank && e.kind === 'document' && e.modelId === previous.modelId && e.documentId === documentId);
    const created = [];
    let mainUpdated = false;
    try {
      const entry = await persistExistingUnit(cfg, dir, previous, {
        ...refreshed, documentId, chunkId: 'chunk-0', text: chunks[0],
        metadata: { ...refreshed.metadata, chunkIndex: 0, chunkCount: chunks.length },
      });
      mainUpdated = true;
      for (let index = 1; index < chunks.length; index++) {
        const document = await persistNewUnit(cfg, dir, {
          ...refreshed, kind: 'document', documentId, chunkId: `chunk-${index}`, text: chunks[index],
          payload: { partOf: previous.modelId, sourceQuery: refreshed.payload?.sourceQuery },
          metadata: { chunkIndex: index, chunkCount: chunks.length },
        }, { enrich: false });
        created.push(document.entry);
      }
      for (const old of previousDocuments) await deletePersistedUnit(cfg, dir, old.msgId);
      return entry;
    } catch (error) {
      for (const document of created) {
        try { await deletePersistedUnit(cfg, dir, document.msgId); } catch {}
      }
      if (mainUpdated) {
        try { await persistExistingUnit(cfg, dir, previous, previous); } catch {}
      }
      throw error;
    }
  }

  const mentalModelTool = {
    name: 'kook_mental_model',
    description: '心智模型。plan 离线诊断引用和主题候选。maintain 默认只预览，传 dryRun=false 和预览的 expectedPlan 才按共享事实维护摘录。list/get 读取，create 建立，refresh 需要 LLM，delete 删除。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'plan', 'maintain', 'get', 'create', 'refresh', 'delete'] },
        bank: { type: 'string' }, modelId: { type: 'string' }, msgId: { type: 'string' },
        name: { type: 'string' }, sourceQuery: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } }, scope: { type: 'array', items: { type: 'string' } },
        dryRun: { type:'boolean', description:'maintain 默认仅预览' }, expectedPlan:{type:'string', description:'本次维护预览的 planId'},
        force: { type: 'boolean' }, full: { type: 'boolean' },
        schedule: { type: 'object', properties: scheduleFields, additionalProperties: false, description: '创建时指定，cron 使用 UTC' },
      },
      required: ['action'], additionalProperties: false,
    },
    output: output((_a, v) => text(v.ok
      ? (['plan','maintain'].includes(v.action) ? JSON.stringify(v, null, 2)
        : v.action === 'list' ? `mental models: ${v.models.map(m => `${m.modelId}${m.stale ? '(stale)' : ''}`).join(', ') || '(空)'}`
        : `${v.action} ${v.modelId || ''}${v.refreshed === false ? '：无需刷新' : ''}\n${v.content || ''}`)
      : `失败: ${v.error || ''}`)),
    timeoutMs: 300000,
    isConcurrencySafe: false,
    execute: async (args = {}) => {
      const action = args.action;
      const bank = args.bank || 'default';
      if (action === 'maintain') return maintainTopics(cfg,dir,args);
      if (action === 'plan') {
        if (!cacheExists(dir)) throw new Error('没有本地索引，无法生成主题建议');
        return modelPlan(readMemory(dir), bank);
      }
      await ensureCache();
      const rows = readMemory(dir);
      const models = groupMentalModels(rows.filter(e => e.bank === bank));
      const portable = deviceRows(rows.filter(e => e.bank === bank));
      const active = selectView(portable, { view: 'current', forAnswer: true });
      if (action === 'list') {
        return { ok: true, action, models: models.map(m => ({
          modelId: m.modelId, managed: managedTopic(m), msgId: m.msgId, name: m.payload?.name, stale: isMentalModelStale(m, active),
          lastMemorySeenAt: m.payload?.lastMemorySeenAt, schedule: m.payload?.schedule || {},
        })) };
      }
      if (action === 'create') {
        const modelId = args.modelId || args.name;
        if (models.some(m => m.modelId === modelId)) throw new Error(`mental model 已存在: ${modelId}`);
        const model = createMentalModel({ bank, modelId, name: args.name, sourceQuery: args.sourceQuery, tags: args.tags || ['#mental-model'], scope: args.scope || [], trigger: validateSchedule(args.schedule) });
        const entry = (await persistNewUnit(cfg, dir, model, { enrich: false })).entry;
        return { ok: true, action, modelId, msgId: entry.msgId, content: entry.text };
      }
      const model = models.find(m => m.modelId === args.modelId || m.msgId === args.msgId);
      if (!model) throw new Error('找不到 mental model；先 list 或 create');
      if (action === 'get') return { ok: true, action, modelId: model.modelId, msgId: model.msgId, content: model.text, stale: isMentalModelStale(model, active), model };
      if (action === 'delete') {
        if (models.filter(m=>m.modelId===model.modelId).length!==1) throw new Error('模型主记录重复，请先核对频道');
        for (const target of rows.filter(e => e.bank === bank && e.modelId === model.modelId && (e.kind === 'mental_model' || (e.kind === 'document' && e.documentId === model.documentId)))) {
          await deletePersistedUnit(cfg, dir, target.msgId);
        }
        return { ok: true, action, modelId: model.modelId, msgId: model.msgId };
      }
      if (action !== 'refresh') throw new Error(`未知 action: ${action}`);
      if (managedTopic(model)) throw new Error('摘录模型只允许使用 maintain 维护');
      if (model.incomplete) throw new Error('模型主记录重复或分块异常，请先核对频道');
      if (!args.force && !isMentalModelStale(model, active)) return { ok: true, action, modelId: model.modelId, refreshed: false, content: model.text };
      const client = createLLMClient(cfg);
      if (!client.enabled) throw new Error('refresh 需要 LLM；list/get 可直接读取现有模型，未配置时不伪造刷新');
      const configuredTimeout = Number(cfg.mentalModelTimeoutMs);
      const mentalModelTimeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : 120000;
      const search = await searchKookMemory(cfg, dir, {
        query: model.payload?.sourceQuery || model.question, bank, entries: portable, scope: model.scope,
        limit: 20, maxTokens: 10000, preferObservations: true, forAnswer: true, view: 'current',
      });
      const sourceMemories = search.results.map(x => x.entry);
      if (!sourceMemories.length) return { ok: true, action, modelId: model.modelId, refreshed: false, note: '未命中当前范围内的证据，保留旧模型' };
      const scope = new Set(model.scope || []);
      const facts = active.filter(e => e.kind === 'memory' && (!scope.size || e.tags.some(t => scope.has(t))));
      const seenAt = facts.reduce((max, f) => Math.max(max, f.ts || 0, f.metadata?.editedAt || 0), 0);
      const invalidSource = model.payload?.basedOn?.some(id => {
        const row = active.find(e => idOf(e) === id);
        return !row || row.metadata?.editedAt > model.payload.lastMemorySeenAt
          || (row.kind === 'observation' && observationsAreStale(row, facts));
      });
      const full = args.full || invalidSource || !portable.some(r => idOf(r) === idOf(model)) || !model.text.includes('<!-- mm:');
      let content;
      if (full) {
        content = await client.complete(buildReflectPrompt({
          question: model.payload?.sourceQuery || model.question,
          mentalModels: [], observations: [], memories: sourceMemories,
          directives: [], bankConfig: resolveBankConfig(rows, bank), toolTrace: ['recall'],
        }), { maxTokens: 5000, timeoutMs: mentalModelTimeoutMs });
      } else {
        const raw = await client.completeJson(buildMentalModelDeltaPrompt({ model, newMemories: sourceMemories }), { maxTokens: 4000, timeoutMs: mentalModelTimeoutMs });
        content = applyMentalModelDelta(model.text, raw.operations || []);
      }
      const refreshed = refreshMentalModel(model, { content, sourceMemories, now: Date.now(), trigger: full ? 'full' : 'delta' });

      if (!refreshed.refreshed) throw new Error('LLM 返回空内容，已保留旧模型且水位未推进');
      refreshed.model.payload.lastMemorySeenAt = Math.max(seenAt, refreshed.model.payload.lastMemorySeenAt);
      const entry = await persistChunkedMentalModel(model, refreshed.model);
      return { ok: true, action, modelId: model.modelId, msgId: model.msgId, refreshed: true, content: refreshed.model.text, basedOn: entry.payload.basedOn };
    },
  };

  const directiveTool = {
    name: 'kook_directive',
    description: '管理 bank 硬规则：list/create/update/delete，支持 tags scope、priority、isActive；reflect 按优先级注入并返回 applied ids。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'update', 'delete'] }, bank: { type: 'string' },
        msgId: { type: 'string' }, text: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } },
        priority: { type: 'integer' }, enabled: { type: 'boolean' },
      },
      required: ['action'], additionalProperties: false,
    },
    output: output((_a, v) => text(v.ok ? `${v.action} ${v.msgId || ''}\n${v.text || v.directives?.map(d => `${d.msgId}: ${d.text}`).join('\n') || ''}` : `失败: ${v.error || ''}`)),
    timeoutMs: 60000,
    isConcurrencySafe: false,
    execute: async (args = {}) => {
      await ensureCache();
      const bank = args.bank || 'default';
      const rows = readMemory(dir);
      const existing = rows.filter(e => e.bank === bank && e.kind === 'directive');
      if (args.action === 'list') return { ok: true, action: 'list', directives: existing.map(d => ({ msgId: d.msgId, text: d.text, priority: d.payload?.priority, enabled: d.payload?.enabled, tags: d.tags })) };
      if (args.action === 'create') {
        const unit = makeDirectiveUnit({ bank, text: args.text, tags: args.tags || ['#directive'], priority: args.priority ?? 100, enabled: args.enabled ?? true });
        const entry = (await persistNewUnit(cfg, dir, unit, { enrich: false })).entry;
        return { ok: true, action: 'create', msgId: entry.msgId, text: entry.text };
      }
      const target = existing.find(d => d.msgId === args.msgId);
      if (!target) throw new Error('找不到 directive msgId');
      if (args.action === 'delete') {
        await deletePersistedUnit(cfg, dir, target.msgId);
        return { ok: true, action: 'delete', msgId: target.msgId };
      }
      if (args.action !== 'update') throw new Error(`未知 action: ${args.action}`);
      const unit = makeDirectiveUnit({
        bank, text: args.text ?? target.text, tags: args.tags || target.tags,
        priority: args.priority ?? target.payload?.priority ?? 100,
        enabled: args.enabled ?? target.payload?.enabled ?? true,
      });
      const entry = await persistExistingUnit(cfg, dir, target, unit);
      return { ok: true, action: 'update', msgId: entry.msgId, text: entry.text };
    },
  };

  return [reflectTool, consolidateTool, mentalModelTool, directiveTool];
}
