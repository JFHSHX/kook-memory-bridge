import { fold, isInactive, isoInstant, stateKey, versionTokens } from './retrieval-hints.js';
import { observationsAreStale } from './consolidation.js';
import { deviceKey } from './devices.js';

export const viewFields = {
  view: {
    type: 'string',
    enum: ['auto', 'current', 'history'],
    description: '当前有效事实或历史原文。自动注入默认当前，普通检索默认可查历史。',
  },
  asOf: { type: 'string', description: '按生效时间回看某一时点，ISO 时间须带时区，例如 2026-12-01T00:00:00Z' },
};

export function validateState(hints) {
  if (hints === undefined) return;
  if (!hints || typeof hints !== 'object' || Array.isArray(hints)) throw new Error('retrieval 必须是对象');
  if (hints.stateKey !== undefined && !stateKey(hints.stateKey))
    throw new Error('stateKey 应为 项目/属性，例如 atlas/database');
  for (const key of ['validFrom', 'validUntil']) {
    if (hints[key] !== undefined && !isoInstant(hints[key])) throw new Error(key + ' 需要带时区的 ISO 时间');
  }
  if (Date.parse(hints.validUntil) <= Date.parse(hints.validFrom))
    throw new Error('validUntil 必须晚于 validFrom');
  if (hints.status !== undefined && !['ended', 'superseded'].includes(hints.status))
    throw new Error('无效的状态，请使用 ended 或 superseded');
}

export function queryView(args = {}) {
  if (args.view !== undefined && !viewFields.view.enum.includes(args.view)) throw new Error('未知检索视图');
  if (args.asOf !== undefined) {
    if (!isoInstant(args.asOf) || args.view === 'history')
      throw new Error('asOf 需要带时区的 ISO 时间，不能与 history 同用');
    return 'asOf';
  }
  if (args.view && args.view !== 'auto') return args.view;
  const q = fold(args.query);
  if (/历史|曾经|当时|过去|上个版本|发布记录|以前|当初|变更记录|\bhistory\b/.test(q)) return 'history';
  if (/目前|现在|当前|现用|仍然|还在用|\b(?:currently|current)\b/.test(q)) return 'current';
  return args.injection || args.forAnswer ? 'current' : 'history';
}

const idOf = (row) => String(row.id || row.msgId);
const lacksEvidence = (row) =>
  row.kind === 'observation' &&
  !row.sourceMemoryIds?.length &&
  !['manual', 'reviewed'].includes(row.metadata?.observationOrigin);
const start = (row) => {
  const timestamp = Date.parse(row.retrieval?.validFrom || row.occurredStart || row.mentionedAt);
  return Number.isFinite(timestamp) ? timestamp : Number(row.ts || 0);
};
export function nextFactBoundary(rows, now) {
  let next = Infinity;
  for (const row of rows) {
    const hints = row.retrieval;
    if (!hints) continue;
    for (const date of [
      hints.stateKey ? start(row) : Date.parse(hints.validFrom),
      Date.parse(hints.validUntil),
    ])
      if (date > now && date < next) next = date;
  }
  return next;
}
const release = (row) =>
  /(?:发布|发行|release[sd]?|releases\/tag)/i.test(row.text) && /\bv?\d+\.\d+/.test(row.text);

// Resolve before querying, tagging or ranking. A match on an old value must never
// resurrect it just because its replacement did not match the query.
export function factStates(rows, at = Date.now(), { snapshot = false } = {}) {
  const states = new Map();
  const heads = new Map();
  const facts = new Map();
  for (const row of rows) {
    const id = idOf(row);
    const hints = row.retrieval || {};
    const when = start(row);
    if (
      snapshot &&
      (when > at ||
        Number(row.metadata?.editedAt) > at ||
        Date.parse(row.payload?.consolidatedAt || row.payload?.lastRefreshedAt) > at)
    ) {
      states.set(id, 'outside');
      continue;
    }
    const beforeEnd = snapshot && Date.parse(hints.validUntil) > at;
    if (!beforeEnd && isInactive(row, at))
      states.set(id, Date.parse(hints.validFrom) > at ? 'future' : 'inactive');
    if ((row.kind || 'memory') !== 'memory') continue;
    facts.set(id, row);
    if (!hints.stateKey) continue;
    if (when > at) {
      states.set(id, 'future');
      continue;
    }
    const slot = JSON.stringify([row.bank || 'default', deviceKey(row), hints.stateKey]);
    const head = heads.get(slot);
    if (!head || when > head.when) {
      for (const old of head?.rows || []) states.set(idOf(old), 'superseded');
      heads.set(slot, { when, rows: [row] });
    } else if (when === head.when) head.rows.push(row);
    else states.set(id, 'superseded');
  }
  for (const { rows: latest } of heads.values()) {
    if (latest.length < 2) continue;
    const values = new Set(
      latest.map((r) => JSON.stringify([r.text.trim(), r.retrieval.status, r.retrieval.validUntil])),
    );
    if (values.size > 1) for (const row of latest) states.set(idOf(row), 'conflict');
  }
  for (const row of rows) {
    if (row.kind !== 'observation' || states.has(idOf(row))) continue;
    const ids = row.sourceMemoryIds || [];
    if (!ids.length) {
      if (lacksEvidence(row)) states.set(idOf(row), 'unverified');
    } else if (observationsAreStale(row, facts) || ids.some((id) => states.has(String(id)))) {
      states.set(idOf(row), 'stale');
    }
  }
  return states;
}

export function selectView(rows, args) {
  const view = queryView(args);
  const current = view !== 'history';
  const at = args.asOf ? Date.parse(args.asOf) : (args.now ?? Date.now());
  const states = factStates(rows, at, { snapshot: view === 'asOf' });
  const versionRequest =
    current &&
    /版本|version/i.test(args.query || '') &&
    (!versionTokens(args.query).size ||
      /当前|目前|现在|安装|运行中|\b(?:current|running|installed)\b/i.test(args.query));
  const stats = args.viewStats;
  if (stats) {
    stats.view = view;
    stats.omitted = {};
  }
  return rows.filter((row) => {
    const reason = states.get(idOf(row));
    let omit = current && reason;
    if (!omit && (args.injection || args.forAnswer) && lacksEvidence(row)) omit = 'unverified';
    if (!omit && versionRequest && (release(row) || row.retrieval?.purpose === 'event')) omit = 'release';
    if (!omit) return true;
    if (stats) stats.omitted[omit] = (stats.omitted[omit] || 0) + 1;
    return false;
  });
}
