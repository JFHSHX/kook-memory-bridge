#!/usr/bin/env node
'use strict';
// CLI 与 DSH/MCP 共用 plugin/lib 的同一引擎；src/ 仅保留早期兼容实现。
const path = require('path');
const os = require('os');

const USAGE = `用法:
  node cli.js codex install|status|preview|sync|uninstall    Codex 任务摘要与启动同步
  node cli.js dsh status|preview|sync|scan|pause|resume     DSH 会话自动保存（MCP 模式会话存储监视）
  node cli.js version | status [--local] | rebuild [--incremental] [--dry-run | --expected-preview ID] [--allow-empty]
  node cli.js recovery-list | recovery-verify <编号> | recovery-restore <编号> <新目录>
  node cli.js recovery-prune --days N [--apply]    清理到期的索引和单条备份，默认仅预览
  node cli.js recovery-export <备份编号> <新文件路径>    离线解密，绝不覆盖已有文件
  node cli.js explain "待检验的问题" [bank]    仅使用本地关键词，输出注入诊断
  node cli.js evaluate <用例.jsonl> [bank] [--compare-local]    离线回放标注问题，只输出汇总
  node cli.js tags [bank]                    统计本地标签，含私有标签
  node cli.js enrich [bank] [--local] [--limit 20] [--apply]  仅预览。--local 全程离线，省略时 --apply 将选定正文发送给已配置的 LLM
  node cli.js retain "内容" [公开标签1,公开标签2] [chunks|verbatim|concise|verbose|custom] [--private-tags "标签1,标签2"] [--bank NAME]
  node cli.js recall "关键词" [bank] [--relevant-only] [--view current|history] [--as-of ISO]
  node cli.js forget <id> [--bank NAME] [--if-revision REV]
  node cli.js edit <id> ["新内容"] [--private-tags "标签1,标签2"] [--bank NAME] [--if-revision REV]
  node cli.js pin|unpin <id> [--bank NAME] | peek "<完整消息或密文>"
  node cli.js bank list|get|set [bank] [JSON配置]
  node cli.js reflect "问题" [bank] | consolidate [bank]
  node cli.js mental list|plan|get|create|refresh|delete [modelId] [sourceQuery]
  node cli.js mental audit [bank] [--template 文件 | --manifest 文件 [--expected-plan ID]]    核查历史来源页
  node cli.js mental maintain [bank] [--expected-plan ID]    预览共享主题，指定预览编号后执行
  node cli.js mental plan [bank]           本地检查模型覆盖范围，不刷新或创建模型
  node cli.js retain "本机工作目录" --device-scope device
  node cli.js recall "工作目录" --all-devices

配置: ~/.dsh/kook-memory/config.json（可用 KOOK_MEMORY_HOME 覆盖）
MCP: node plugin/bin/mcp-stdio.js`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd) { console.log(USAGE); return; }
  if (['version','-v','--version'].includes(cmd)) {
    console.log('kook-memory-bridge v' + require('./plugin/package.json').version);
    return;
  }
  const dataDir = process.env.KOOK_MEMORY_HOME || path.join(os.homedir(), '.dsh', 'kook-memory');
  if (cmd === 'codex') {
    if (rest.length !== 1) throw new Error('用法：node cli.js codex install|status|preview|sync|uninstall');
    const { codexCommand } = await import('./plugin/lib/codex-autosave.js');
    const { registeredDataDir } = await import('./plugin/lib/codex-config.js');
    const target = process.env.KOOK_MEMORY_HOME || registeredDataDir() || dataDir;
    const result = await codexCommand(path.resolve(target), rest[0]);
    console.log(JSON.stringify(result, null, 2));
    if (result.error || ['review', 'retry', 'configuration-error', 'disabled'].includes(result.status)) process.exitCode = 1;
    return;
  }
  if (cmd === 'dsh') {
    if (rest.length !== 1) throw new Error('用法：node cli.js dsh status|preview|sync|scan|pause|resume');
    const { dshCommand } = await import('./plugin/lib/dsh-autosave.js');
    const result = await dshCommand(dataDir, rest[0]);
    console.log(JSON.stringify(result, null, 2));
    if (result.ok === false || result.error || ['review', 'retry', 'configuration-error', 'disabled'].includes(result.status)) process.exitCode = 1;
    return;
  }
  const { __internals } = await import('./plugin/lib/index.js');
  if (cmd === 'mental' && rest[0] === 'audit') {
    const { legacyAudit } = await import('./standalone/legacy-audit.mjs');
    console.log(JSON.stringify(await legacyAudit(dataDir,rest.slice(1),__internals.buildTools),null,2));
    return;
  }
  if (cmd.startsWith('recovery-')) {
    const { manageRecovery } = await import('./standalone/recovery.mjs');
    console.log(JSON.stringify(manageRecovery(dataDir, cmd, rest), null, 2));
    return;
  }
  if (cmd === 'tags' || cmd === 'enrich') {
    const { cacheExists, loadConfig, readMemory } = await import('./plugin/lib/core.js');
    const { enrichHints, tagInventory, withCachedHints } = await import('./plugin/lib/hint-cache.js');
    if (!cacheExists(dataDir)) throw new Error('没有本地索引，请先完成重建');
    const cfg = loadConfig({ dataDir }, dataDir, { initialize: false });
    const bank = rest[0] && !rest[0].startsWith('--') ? rest.shift() : cfg.bank || 'default';
    const rows = readMemory(dataDir);
    if (cmd === 'tags') {
      if (rest.length) throw new Error('tags 只接收 bank');
      console.log(JSON.stringify(tagInventory(withCachedHints(dataDir, rows, bank), bank), null, 2));
      return;
    }
    const options = { bank };
    while (rest.length) {
      const arg = rest.shift();
      if (arg === '--limit') options.limit = Number(rest.shift());
      else if (arg === '--local') options.local = true;
      else if (arg === '--apply') options.apply = true;
      else throw new Error('enrich 参数无效');
    }
    console.log(JSON.stringify(await enrichHints(cfg, dataDir, rows, options), null, 2));
    return;
  }
  if (cmd === 'explain' || cmd === 'evaluate') {
    if (!rest[0]?.trim()) throw new Error(cmd === 'evaluate' ? 'evaluate 需要用例文件' : 'explain 需要问题');
    const { cacheExists, loadConfig } = await import('./plugin/lib/core.js');
    if (!cacheExists(dataDir)) throw new Error('没有本地索引，请先完成重建');
    const cfg = loadConfig({ dataDir }, dataDir, { initialize: false });
    const compareLocal=cmd==='evaluate'&&rest.includes('--compare-local');
    if(compareLocal) rest.splice(rest.indexOf('--compare-local'),1);
    if(rest.length>2 || rest[1]?.startsWith('--')) throw new Error('参数无效');
    const bank = rest[1] || cfg.bank || 'default';
    if (cmd === 'evaluate') {
      const { evaluateFile } = await import('./standalone/evaluate.mjs');
      console.log(JSON.stringify(await evaluateFile(rest[0], dataDir, cfg, bank, {compareLocal}), null, 2));
      return;
    }
    const { meta } = await __internals.buildInjectionDetails(dataDir, rest[0], {
      ...cfg, bank, embeddingProvider: 'none', rerankerProvider: 'none', queryPlanner: 'off', llmRerank: false,
    });
    console.log(JSON.stringify({ mode: 'offline', bank, ...meta }, null, 2));
    return;
  }
  let bank = 'default';
  if (['retain', 'edit', 'forget', 'pin', 'unpin'].includes(cmd) && rest.includes('--bank')) {
    const i = rest.indexOf('--bank');
    if (!rest[i + 1]) throw new Error('--bank 需要库名');
    bank = rest.splice(i, 2)[1];
  }
  let privateTags;
  let deviceScope;
  if (cmd === 'retain' && rest.includes('--device-scope')) {
    const i = rest.indexOf('--device-scope');
    if (!rest[i+1]) throw new Error('--device-scope 需要 auto、device 或 shared');
    deviceScope = rest.splice(i, 2)[1];
  }
  if (['retain', 'edit'].includes(cmd) && rest.includes('--private-tags')) {
    const index = rest.indexOf('--private-tags');
    if (rest[index + 1] === undefined) throw new Error('--private-tags 需要标签值，可用空字符串清空');
    const list = rest.splice(index, 2)[1];
    privateTags = list ? list.split(',') : [];
  }
  let expectedRevision;
  if (['edit','forget'].includes(cmd) && rest.includes('--if-revision')) {
    const i = rest.indexOf('--if-revision');
    if (!/^[0-9a-f]{32}$/.test(rest[i+1] || '')) throw new Error('--if-revision 需要召回结果中的 revision');
    expectedRevision = rest.splice(i,2)[1];
  }
  const defs = Object.fromEntries(__internals.buildClientTools({ dataDir }).map(d => [d.name, d]));
  async function run(name, args) {
    const def = defs[name];
    const value = await def.execute(args);
    const rendered = def.output?.render?.(args, value);
    if (rendered) console.log(rendered.map(x => x.text || JSON.stringify(x)).join('\n'));
    else console.log(JSON.stringify(value, null, 2));
    if (value?.ok === false) process.exitCode = 1;
  }
  switch (cmd) {
    case 'status': return run('kook_status', { localOnly: rest.includes('--local') });
    case 'rebuild': {
      const incremental = rest.includes('--incremental');
      if (incremental) rest.splice(rest.indexOf('--incremental'), 1);
      const allowEmpty = rest.includes('--allow-empty');
      if (allowEmpty) rest.splice(rest.indexOf('--allow-empty'), 1);
      if (rest[0] === '--expected-preview' && rest.length === 2 && /^[a-f0-9]{64}$/.test(rest[1])) {
        return run('kook_rebuild', { incremental, allowEmpty, expectedPreview: rest[1] });
      }
      if (rest.some(value => value !== '--dry-run')) throw new Error('未知 rebuild 参数');
      return run('kook_rebuild', { incremental, dryRun: rest.includes('--dry-run'), allowEmpty });
    }
    case 'retain': return run('kook_retain', {
      bank, privateTags, deviceScope,
      text: rest[0] || '', tags: rest[1] ? rest[1].split(',') : undefined, mode: rest[2] || undefined,
    });
    case 'recall':
    case 'search': {
      const relevantOnly = rest.includes('--relevant-only');
      const deviceView = rest.includes('--all-devices') ? 'all' : 'here';
      if (deviceView === 'all') rest.splice(rest.indexOf('--all-devices'), 1);
      const option = key => {
        const i = rest.indexOf(key);
        if (i < 0) return;
        if (!rest[i+1] || rest[i+1].startsWith('--')) throw new Error(key + ' 缺少参数');
        return rest.splice(i, 2)[1];
      };
      const view = option('--view'), asOf = option('--as-of');
      const [query = '', bank = 'default'] = rest.filter(arg => arg !== '--relevant-only');
      return run('kook_recall', { query, bank, relevantOnly, view, asOf, deviceView });
    }
    case 'edit': return run('kook_edit', { bank, id: rest[0], text: rest.length > 1 ? rest.slice(1).join(' ') : undefined, privateTags, expectedRevision });
    case 'forget': return run('kook_forget', { bank, id: rest[0], expectedRevision });
    case 'pin': return run('kook_pin', { bank, id: rest[0] });
    case 'unpin': return run('kook_pin', { bank, id: rest[0], unpin: true });
    case 'bank': return run('kook_bank', { action: rest[0] || 'list', bank: rest[1], config: rest[2] ? JSON.parse(rest[2]) : undefined });
    case 'reflect': return run('kook_reflect', { question: rest[0] || '', bank: rest[1] || 'default' });
    case 'consolidate': return run('kook_consolidate', { bank: rest[0] || 'default' });
    case 'mental':
      if (rest[0] === 'maintain') {
        rest.shift();
        const bank = rest[0] && !rest[0].startsWith('--') ? rest.shift() : 'default';
        if (!rest.length) return run('kook_mental_model', {action:'maintain',bank,dryRun:true});
        if (rest.length !== 2 || rest[0] !== '--expected-plan' || !/^[a-f0-9]{64}$/.test(rest[1])) throw new Error('请使用 --expected-plan 和本次预览的 planId');
        return run('kook_mental_model', {action:'maintain',bank,dryRun:false,expectedPlan:rest[1]});
      }
      if (rest[0] === 'plan') return run('kook_mental_model', { action:'plan', bank:rest[1] || 'default' });
      return run('kook_mental_model', {
      action: rest[0] || 'list', modelId: rest[1], sourceQuery: rest.slice(2).join(' ') || undefined,
    });
    case 'peek': {
      const core = await import('./plugin/lib/core.js');
      const cfg = core.loadConfig({ dataDir }, dataDir);
      console.log(core.parseMemoryMessage(rest[0] || '', core.resolveKey(cfg)).text);
      return;
    }
    default:
      console.error(`未知命令: ${cmd}\n\n${USAGE}`);
      process.exitCode = 1;
  }
}

main().catch(error => { console.error(`失败: ${error?.message || error}`); process.exitCode = 1; });
