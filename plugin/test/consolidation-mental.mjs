import assert from 'node:assert/strict';
import { scopeVariants, scopeKey, reconcileObservation, consolidateExactDuplicates, observationsAreStale, validateObservationDecision } from '../lib/consolidation.js';
import { createMentalModel, isMentalModelStale, refreshMentalModel, applyMentalModelDelta, knowledgePageProjection, splitMentalModelContent, groupMentalModels, mentalModelDocumentId } from '../lib/mental-models.js';

assert.deepEqual(scopeVariants(['#b', '#a']), [['#a', '#b']]);
assert.deepEqual(scopeVariants([], 'shared'), [[]]);
assert.equal(scopeVariants(['#a', '#b', '#c'], 'all_combinations').length, 7);
assert.equal(scopeKey(['#b', '#a']), scopeKey(['#a', '#b']));
console.log('✓ observation scope combined/per_tag/all/shared');

const facts = [
  { id: 'f1', bank: 'default', text: '用户喜欢 React', tags: ['#pref'], occurredStart: '2026-01-01T00:00:00Z', mentionedAt: '2026-01-02T00:00:00Z', ts: 1000 },
  { id: 'f2', bank: 'default', text: '用户现在喜欢 Vue', tags: ['#pref'], occurredStart: '2026-02-01T00:00:00Z', mentionedAt: '2026-02-02T00:00:00Z', ts: 2000 },
];
const created = reconcileObservation({ facts, decision: { action: 'create', text: '用户曾偏好 React', sourceMemoryIds: ['f1'], scope: ['#pref'] }, now: 1500 });
assert.equal(created.observation.proofCount, 1);
const refined = reconcileObservation({ observation: created.observation, facts, decision: { action: 'update', effect: 'changes', text: '用户此前偏好 React，现在偏好 Vue', sourceMemoryIds: ['f2'] }, now: 2500 });
assert.equal(refined.observation.proofCount, 2);
assert.equal(refined.observation.sourceMemoryIds.length, 2);
assert.equal(Date.parse(refined.observation.occurredStart), Date.parse(facts[0].occurredStart));
assert.equal(refined.observation.payload.history.length, 1);
assert.equal(facts[0].text, '用户喜欢 React', 'raw fact 不得改写');
assert.throws(() => validateObservationDecision({ action: 'create', text: '伪造', sourceMemoryIds: ['not-seen'] }, facts), /未输入/);
console.log('✓ create/update 证据并集、双时间、历史保留、raw facts 不变');

const exact = consolidateExactDuplicates({ observations: [refined.observation], facts });
assert.equal(exact[0].action, 'skip');
assert.equal(observationsAreStale(refined.observation, facts), false);
console.log('✓ 无 LLM 仅精确去重，不做相似/矛盾自动判断');

let model = createMentalModel({ bank: 'default', modelId: 'prefs', sourceQuery: '用户偏好', tags: ['#pref'] }, 1000);
assert.equal(isMentalModelStale(model, facts), true);
const failed = refreshMentalModel(model, { content: '', sourceMemories: facts, now: 3000 });
assert.equal(failed.refreshed, false);
assert.equal(failed.model.text, model.text);
assert.equal(failed.model.payload.lastMemorySeenAt, 0, '失败不得推进水位');
model = refreshMentalModel(model, { content: '<!-- mm:summary -->用户偏好 Vue\n<!-- mm:history -->此前偏好 React\n', sourceMemories: facts, now: 3000 }).model;
assert.equal(model.payload.lastMemorySeenAt, 2000);
const manyEvidence = Array.from({ length: 60 }, (_, index) => ({ id: `evidence-${index}`, ts: index }));
const cappedEvidence = refreshMentalModel(model, { content: '证据上限', sourceMemories: manyEvidence, now: 4000 });
assert.equal(cappedEvidence.model.payload.basedOn.length, 5);
assert.ok(cappedEvidence.model.payload.history.length <= 2);
assert.ok(cappedEvidence.model.payload.history[0].text.length <= 40);
assert.equal(isMentalModelStale(model, facts), false);
const ownArtifacts = [
  { ...model, kind: 'mental_model', ts: 9000 },
  { ...model, kind: 'document', documentId: mentalModelDocumentId(model.modelId), ts: 9001 },
];
assert.equal(isMentalModelStale(model, [...facts, ...ownArtifacts]), false, '画像自身及分块不得反向触发 stale');
assert.equal(isMentalModelStale(model, ownArtifacts), true, '来源缺失时画像需要刷新');
assert.equal(isMentalModelStale(model, [...ownArtifacts, { ...facts[1], kind: 'memory', ts: 9002 }]), true, '更新的原始记忆仍应触发 stale');
console.log('✓ mental model watermark/stale/失败保旧文，自身写入不循环');

const before = model.text;
const delta = applyMentalModelDelta(before, [{ action: 'replace', id: 'summary', text: '用户当前偏好 Vue 与 Vite\n' }]);
assert.ok(delta.includes('Vue 与 Vite'));
assert.ok(delta.endsWith('<!-- mm:history -->此前偏好 React'), '未触及块必须逐字保留');
assert.ok(!applyMentalModelDelta(delta, []).includes('undefined'));
const normalized = applyMentalModelDelta('<!-- mm:interval -->\n6 小时\n', [{ action: 'replace', id: 'mm:interval', text: '8 小时' }]);
assert.equal((normalized.match(/<!-- mm:/g) || []).length, 1);
assert.ok(!normalized.includes('mm:mm:'));
assert.ok(!normalized.includes('6 小时'));
assert.ok(normalized.includes('8 小时'));
assert.equal(knowledgePageProjection([model])[0].path, 'default/prefs.md');
console.log('✓ 块级增量编辑与 knowledge page 投影');

const longModelText = ' Mental Model 正文'.repeat(200);
const modelChunks = splitMentalModelContent(longModelText, 400);
assert.ok(modelChunks.length > 1);
const grouped = groupMentalModels([{ kind: 'mental_model', modelId: 'long', documentId: mentalModelDocumentId('long'), text: modelChunks[0], payload: {} },
  ...modelChunks.slice(1).map((text, index) => ({ kind: 'document', modelId: 'long', documentId: mentalModelDocumentId('long'), chunkId: `chunk-${index + 1}`, text }))]);
assert.equal(grouped.length, 1);
assert.equal(grouped[0].text, longModelText);
console.log('✓ Mental Model 分块发送与读取重组');
