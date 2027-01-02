import { lowValueAutoFactReason, normalizeFactText } from './capture-quality.js';
import { detectPromptInjection, redactSecrets } from './defense.js';
import { localContext } from './devices.js';

// Explicit opt-outs apply to the whole turn. Never concatenate input into the retained text.
const optOut =
  /(?:不要|不用|别|禁止|勿|无需|不想|请勿)(?:把|将)?[^。！？\n]{0,16}(?:记住|记录|保存|留存|上传|写[进入]记忆|存[入到]记忆|存档|入库)|不(?:自动)?(?:记住|记录|保存|上传|入库)|无痕(?:模式|对话)|\b(?:no[-_ ]?memory|off[ -]the[ -]record|(?:do not|don['’]t|never)\s+(?:save|store|remember|record|upload|log))\b/i;
const sensitive =
  /(?:密码|口令|令牌|密钥|私钥|验证码|凭据|身份证|手机号|银行卡|助记词)|(?:secret|passw(?:or)?d|passwd|api[-_ ]?key|token|auth(?:orization)?|cookie|bearer)\s*['"]?\s*(?:[=:：]|\s+\S{5})|[\w.+-]+@[\w.-]+\.\w+|(?:\d{1,3}\.){3}\d{1,3}|\d{11,}|:\/\/[^\s]*[?@]|-----BEGIN /i;
function unsafe(value) {
  // Skip rather than redact a turn containing credentials. Plain download links
  // are removed later and should not cause a long archive filename to trip this rule.
  const text = value.normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g, '');
  return (
    sensitive.test(text) ||
    /[a-z0-9_+/=-]{32,}/i.test(text.replace(/(?:https?:\/\/|sandbox:)\S+/gi, '')) ||
    redactSecrets(text).hits.length > 0 ||
    detectPromptInjection(text).length > 0
  );
}
const action =
  /做完|完成|实现|支持|修复|解决|修正|更正|修好|修了|改成|改为|新增|添加|增加|接入|接上|加入|启用|加上|补上|补齐|补充|调整|更新|升级|优化|迁移|移除|关闭|禁用|合并|提交|部署|安装|发布|推送|上线|打包|验证|决定|采用|改好|配置|写入/;
const completed =
  /(?:^|[，。 ])(?:完成了|实现了|修复了?|新增了?|补齐了?|调整了|移除了|更新了|改成了|决定采用)|(?:修复|部署|发布|安装|升级|迁移|合并|实现|改造|开发|接入)(?:工作)?(?:完成|成功)|\b(?:implemented|fixed|merged|committed|deployed|released|shipped|added|updated|migrated|enabled|disabled|installed|resolved|decided to)\b/i;
const uncertain =
  /[?？]|(?:建议|计划|准备|预计|下一步|假设|例如|示例|如果|稍后|待办|可能|推断)|我(?:接下来|会|将|打算)|\b(?:would|should|could|if|example|hypothetical|plan to|will|not yet|not (?:fixed|implemented|released))\b/i;

function outcome(part) {
  // A negative qualifier may follow a completed action. It cannot establish completion by itself.
  const first = part.split(
    /(?:还没|并未|尚未|未能|没有|无法|未)(?:完成|实现|解决|修复|提交|部署|发布|推送|确认|验证)/u,
    1,
  )[0];
  const marker = first.match(/(?:已(?:经)?|成功|刚刚|我(?:把|在|给|将|为))(.{0,64})/u);
  return completed.test(first) || (marker && action.test(marker[1]));
}
const evidence =
  /(?:尚未|还没|暂未|未)(?:提交|推送|发布|部署)|(?:测试|回归|用例|检查|验证).{0,18}(?:通过|失败)|(?:提交|commit)\s*[a-f0-9]{7,12}\b|\b\d+ (?:tests? )?(?:passed|failed)\b/i;
const local =
  /未(?:提交|同步|推送|发布)|没(?:有)?(?:提交|推送|发布)|只在本地|本地(?:已|构建|修改|改动|提交|版本|测试|部署)|当前(?:会话|进程)|工作树|安装到|已(?:经)?安装|已(?:经)?启用|未合并|暂存区|工作区|分支|\b(?:uncommitted|unpushed|local(?:ly)? (?:build|install|commit)|not pushed|working tree)\b/i;

function linesOf(text) {
  let fence = '';
  const result = [];
  for (let line of text.split(/\r?\n/)) {
    if (line.length > 4096 && !fence) continue;
    const mark = line.trimStart().match(/^(~{3,}|```+)/)?.[1];
    if (fence) {
      if (mark?.startsWith(fence)) fence = '';
      continue;
    }
    if (mark) {
      fence = mark;
      continue;
    }
    if (/^\s*(?:>|[|$]|\/\/)|^(?: {4}|\t)|<[^>]+>/.test(line)) continue;
    line = line
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/(?:https?:\/\/|sandbox:)\S+/gi, '')
      .replace(/^\s*(?:#+|[-*+]|\d+[.)、])\s*/, '')
      .replace(/[*`]/g, '')
      .trim();
    for (const sentence of line.split(/(?<=[。！？]|[.!?](?=\s))\s*/u)) {
      const part = sentence.replace(/\s+/g, ' ').trim();
      if (part.length < 4 || part.length > 240 || lowValueAutoFactReason(part) || uncertain.test(part))
        continue;
      if (
        /(?:^|\s)(?:sudo |curl |export |node |npm |git (?:push|add|commit|checkout) |ssh )|[{}]|=>|(?:^|\s)[$#]\s/i.test(
          part,
        )
      )
        continue;
      result.push(part);
    }
  }
  return result;
}

export function summarizeCodex(event) {
  const answer = event?.['last-assistant-message'];
  const prompts = event?.['input-messages'];
  if (
    event?.type !== 'agent-turn-complete' ||
    typeof answer !== 'string' ||
    !Array.isArray(prompts) ||
    !prompts.every((x) => typeof x === 'string')
  )
    return { skipped: 'unsupported' };
  const input = prompts.join('\n');
  if (optOut.test(input.normalize('NFKC').replace(/\s/g, '')) || optOut.test(input))
    return { skipped: 'opt-out' };
  if (
    input.length + answer.length > 128000 ||
    [input, answer].some(unsafe) ||
    /<\/?(?:kook[_-]memory|system|tool_result|developer)\b/i.test(answer)
  )
    return { skipped: 'sensitive' };
  const lines = linesOf(answer);
  const seen = new Set(prompts.map(normalizeFactText));
  const prompt = normalizeFactText(input);
  const chosen = [];
  // A test count or a version by itself is rarely a useful handoff.
  for (const part of lines) {
    const key = normalizeFactText(part);
    if (
      seen.has(key) ||
      (key.length >= 12 && prompt.includes(key)) ||
      !(outcome(part) || (chosen.length && evidence.test(part)))
    )
      continue;
    if (!chosen.length && key.length < 12) continue;
    if (chosen.join(' ').length + part.length + 1 > 380) continue;
    seen.add(key);
    chosen.push(part);
    if (chosen.length === 3) break;
  }
  if (!chosen.length) return { skipped: 'no-outcome' };
  const text = chosen.join(' ');
  if (unsafe(text)) return { skipped: 'sensitive' };
  // A separate caveat like “尚未推送” applies to the whole handoff.
  const deviceScope = localContext(answer) || local.test(answer) ? 'device' : 'shared';
  return { text, deviceScope };
}
