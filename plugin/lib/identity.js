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
  capabilities: Object.freeze(['relevantOnly', 'explain', 'privateTags', 'asOf', 'stateKey', 'syncDiff']),
});
export const versionText = `当前进程运行 KOOK Memory Bridge v${version}。支持相关性筛选、召回解释、私有标签和历史时点查询。此版本仅代表本进程，不能据此判断 GitHub 最新发布或 KOOK 客户端版本。`;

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
    /#|发布|历史|当时|之前|上次|旧版|曾经|以前|昨天|上周|哪天|升级|变更|对比|区别|兼容|文档|依赖|客户端|游戏|机器人|sdk|api\b|github|release|changelog|previous|history|when|<kook_memory>|<tg_memory>/.test(
      q,
    )
  )
    return false;
  if (/\d+\.\d+/.test(q) && !/现在|当前|运行|安装|本地|是|吗|current|installed|running/.test(q)) return false;
  const target =
    /(?:\bkook(?:[ _-]?memory(?:[ _-]?bridge)?|\s*(?:记忆库|记忆桥|记忆|插件|mcp))?|记忆库|记忆桥)/.exec(q);
  if (!target) return false;
  const prefix = q.slice(0, target.index);
  const after = q.slice(target.index + target[0].length).trim();
  if (/\bversion (?:of )?$/.test(prefix) && /^[?？]?$/.test(after)) return true;
  const tail = after.replace(
    /^(?:的|当前|现在|正在|运行中?|已安装|安装|本地|是|还|什么|哪个|多少|current\b|installed\b|running\b|\s)+/,
    '',
  );
  if (/^(?:版本|version\b|ver\b)/.test(tail)) return true;
  return /现在|当前|运行|安装|本地/.test(q) && /^v?\d+\.\d+\.\d+[\w.-]*\s*(?:吗|么|对吗)?[?？]?$/.test(tail);
}

export function runtimeReply() {
  return {
    ok: true,
    mode: 'runtime',
    runtime,
    version,
    answer: versionText,
    basedOn: [],
    hits: [],
    count: 0,
    rebuilt: false,
  };
}
