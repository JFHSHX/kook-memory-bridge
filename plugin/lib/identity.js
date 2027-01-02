import { createRequire } from 'node:module';
import { fold } from './retrieval-hints.js';

// Capture the loaded build once. A running MCP process must not claim the version
// of a different checkout installed on disk after it started.
const pkg = createRequire(import.meta.url)('../package.json');
export const version = pkg.version;
export const runtime = Object.freeze({
  name: pkg.name,
  version,
  source: 'running-process',
  capabilities: Object.freeze([
    'relevantOnly',
    'explain',
    'privateTags',
    'asOf',
    'stateKey',
    'syncDiff',
    'coordinatedWrites',
    'incrementalSync',
    'scopedReaders',
    'observationEvidence',
    'deviceScope',
    'mentalModelPlan',
    'channelDiagnostics',
    'topicMaintenance',
    'codexAutoSave',
    'dshAutoSave',
  ]),
});
export const versionText = `当前进程运行 KOOK Memory Bridge v${version}。支持相关性筛选、召回解释、私有标签和历史时点查询。此版本仅代表本进程，不能据此判断 GitHub 最新发布或 KOOK 客户端版本。`;

const publication = /发布|github|release|最新|最新版|latest\b/;
const localContext = /本机|当前|现在|目前|运行|加载|安装|本地|重启|current|installed|running/;
function compareRelease(q) {
  return (
    publication.test(q) &&
    localContext.test(q) &&
    /一致|对比|相同|相比|一样|落后|差几|同步|match|compare/.test(q)
  );
}

export function runtimeQuestion(query, args = {}) {
  const q = fold(query);
  if (
    args.view === 'history' ||
    args.asOf ||
    args.window ||
    args.tag ||
    args.tags?.length ||
    args.factTypes?.length
  )
    return false;
  if (
    q.length > 180 ||
    (publication.test(q) && !compareRelease(q)) ||
    /#|历史|当时|之前|上次|旧版|曾经|以前|昨天|上周|哪天|升级|变更|区别|兼容|文档|依赖|客户端|游戏|机器人|sdk|api\b|changelog|previous|history|when|<kook_memory>|<tg_memory>/.test(
      q,
    )
  )
    return false;
  if (
    /\d+\.\d+/.test(q) &&
    (/修复|修了|改了|新增|更新(?:了什么|了哪些|内容)|特性|变化|对比|差异|fixes|changes|features/.test(q) ||
      !/现在|当前|运行|安装|本地|是|吗|current|installed|running/.test(q))
  )
    return false;
  const target =
    /\bkook(?:[ _-]?memory(?:[ _-]?bridge)?|\s*(?:的\s*)?(?:记忆库|记忆桥|记忆|插件|mcp))?(?![a-z])/.exec(q) ||
    /记忆库|记忆桥/.exec(q);
  if (!target) return false;
  const prefix = q.slice(0, target.index);
  if (
    !target[0].startsWith('kook') &&
    prefix.replace(
      /请问|检查|查看|告诉我|帮我|我们|这个|现在|当前|运行|安装|重启|加载|之后|本地|本机|目前|一下|使用|我的|的|了|后|[，,。\s]/g,
      '',
    )
  )
    return false;
  const after = q.slice(target.index + target[0].length).trim();
  if (/\bversion (?:of )?$/.test(prefix) && /^[?？]?$/.test(after)) return true;
  const tail = after.replace(
    /^(?:的|当前|现在|目前|正在|运行中?|已|安装|本地|本机|加载|使用|用|跑|插件|重启|之后|以后|后|是|还|什么|哪一?个|多少|current\b|installed\b|running\b|\s|，|,)+/,
    '',
  );
  if (/^(?:版本|version\b|ver\b)/.test(tail)) return true;
  return localContext.test(q) && /^v?\d+\.\d+\.\d+[\w.-]*\s*(?:吗|么|对吗)?[?？]?$/.test(tail);
}

export function runtimeReply(query = '') {
  const compare = compareRelease(fold(query));
  return {
    ok: true,
    mode: 'runtime',
    runtime,
    version,
    ...(compare && { releaseVerified: false }),
    answer: compare ? versionText + ' 与发布版是否一致还需核对 GitHub Releases。' : versionText,
    basedOn: [],
    hits: [],
    count: 0,
    rebuilt: false,
  };
}
