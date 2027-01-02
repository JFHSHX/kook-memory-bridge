import fs from 'node:fs';
import { assertBankId } from '../plugin/lib/banks.js';
import { cacheExists, readMemory, rebuildCache, loadConfig } from '../plugin/lib/core.js';
import { bridgeClient } from '../plugin/lib/bridge-client.js';
import { legacyPages } from '../plugin/lib/integrity.js';
import { factStates } from '../plugin/lib/fact-state.js';
import { recordRevision } from '../plugin/lib/reconcile.js';
import { digest } from '../plugin/lib/topic-evidence.js';
import { updateEvidence } from '../plugin/lib/evidence.js';
import { deviceKey } from '../plugin/lib/devices.js';

// This local-only mapping uses reviewed KOOK facts, not raw Hindsight
// page IDs as evidence. Do not expose the private manifest over HTTP.
export async function legacyAudit(dir, options, buildTools) {
  const args = [...options];
  const bank = assertBankId(args[0] && !args[0].startsWith('--') ? args.shift() : 'default');
  const [mode, file, apply, confirmation] = args;
  if (
    args.length &&
    !(args.length === 2 && file && ['--template', '--manifest'].includes(mode)) &&
    !(
      args.length === 4 &&
      mode === '--manifest' &&
      apply === '--expected-plan' &&
      /^[0-9a-f]{64}$/.test(confirmation)
    )
  )
    throw new Error(
      '参数无效，请用 mental audit [bank] [--template 文件 | --manifest 文件 [--expected-plan 编号]]',
    );
  if (!cacheExists(dir)) throw new Error('需要同一写入端的本地索引');
  const rows = readMemory(dir).filter((r) => r.bank === bank);
  const states = factStates(rows);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const pages = legacyPages(rows);
  const referenced = new Set(
    rows.filter((r) => r.kind === 'mental_model').flatMap((m) => m.payload?.basedOn || []),
  );
  const ref = (r) => digest([bank, r.metadata.sourcePageId, r.documentId]).slice(0, 12);
  const summary = pages.map((p) => ({
    page: ref(p.parts[0]),
    blocks: p.parts.length,
    unverified: p.parts.filter((r) => states.get(r.id) === 'unverified').length,
    references: p.parts.filter((r) => referenced.has(r.id)).length,
    duplicates: p.duplicates,
    invalid: p.invalid,
    ambiguous: p.ambiguous,
    gaps: p.gaps,
    missingSample: p.missing,
  }));
  const report = { ok: true, bank, pages: summary };
  if (!mode) return report;
  const format = 'kmb-hindsight-review-v1';
  const eligible = pages
    .filter((p) => !p.ambiguous && !p.duplicates && !p.invalid)
    .flatMap((p) => p.parts)
    .filter((r) => r.id && r.msgId && states.get(r.id) === 'unverified');
  const chunk = (r) => r.metadata.chunkIndex ?? Number(r.chunkId.split('-')[1]);
  if (mode === '--template') {
    const entries = eligible
      .map((r) => ({
        page: ref(r),
        sourcePageId: r.metadata.sourcePageId,
        chunkIndex: chunk(r),
        id: r.id,
        expectedRevision: recordRevision(r),
        referenced: referenced.has(r.id),
        reviewed: false,
        sources: [],
      }))
      .sort(
        (a, b) =>
          Number(b.referenced) - Number(a.referenced) ||
          a.page.localeCompare(b.page) ||
          a.chunkIndex - b.chunkIndex,
      );
    fs.writeFileSync(file, JSON.stringify({ format, bank, entries }, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
    return { ...report, exported: entries.length };
  }
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (manifest?.format !== format || manifest.bank !== bank || !Array.isArray(manifest.entries))
    throw new Error('清单格式或所属库不匹配');
  const selected = [],
    seen = new Set();
  for (const entry of manifest.entries) {
    if (entry?.reviewed === false && Array.isArray(entry.sources) && !entry.sources.length) continue;
    const row = byId.get(entry?.id);
    if (
      entry?.reviewed !== true ||
      !row ||
      !eligible.includes(row) ||
      seen.has(entry.id) ||
      entry.sourcePageId !== row.metadata.sourcePageId ||
      entry.page !== ref(row) ||
      entry.chunkIndex !== chunk(row) ||
      entry.expectedRevision !== recordRevision(row)
    )
      throw new Error('请核对来源页、分块号、观察修订与人工审核标记，不可重复关联');
    seen.add(row.id);
    const evidence = {
      action: 'link',
      sources: entry.sources?.map((s) => ({ id: s.id, revision: s.revision })),
    };
    await updateEvidence(row, { ...row.metadata }, evidence, rows, async (fact) => {
      if (deviceKey(fact) || deviceKey(row)) throw new Error('跨设备历史导入只允许关联共享事实');
    });
    selected.push({ bank, id: row.id, expectedRevision: entry.expectedRevision, evidence });
  }
  const planId = digest([format, bank, selected]);
  if (!apply) return { ...report, preview: true, selected: selected.length, planId };
  if (confirmation !== planId || !selected.length)
    throw new Error('请先核对非空的来源清单并使用返回的 planId');
  const cfg = loadConfig({ dataDir: dir }, dir, { initialize: false });
  if (bridgeClient(cfg)) throw new Error('请在持有本地索引的写入服务端核对来源清单');
  const check = await rebuildCache(cfg, dir, { dryRun: true });
  const diff = check.diff;
  if (
    !check.ok ||
    !diff ||
    diff.duplicateLocalIds ||
    diff.added.count ||
    diff.localOnly.count ||
    diff.updated.count
  )
    throw new Error('频道或本地索引发生变化，请全量预检并核对');
  const edit = buildTools({ dataDir: dir }, { initialize: false }).find((t) => t.name === 'kook_edit');
  let applied = 0;
  for (const args of selected) {
    try {
      const result = await edit.execute(args);
      if (!result.ok || !result.index_updated) throw new Error('缓存需要核对');
      applied++;
    } catch (error) {
      throw new Error('来源关联中止，已确认 ' + applied + ' 项，请核对频道并重新导出待核实项', {
        cause: error,
      });
    }
  }
  return { ok: true, bank, applied };
}
