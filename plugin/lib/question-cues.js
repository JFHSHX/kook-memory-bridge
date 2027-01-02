import { fold, versionTokens } from './retrieval-hints.js';

// Only the local concept matcher sees these rewrites. The original question
// still drives BM25, exclusions, time windows, literal matches and the planner.
export function conceptQuestion(input) {
  return fold(input)
    .slice(0, 1024)
    .replace(/(?:时会|后会|时|后)?(?:怎么|如何|怎样)(?:处理|解决|应对|处置|操作)(?:呢)?[?？]?$/u, '')
    .replace(/(?:叫啥|是啥|是什么|叫什么)(?:名字)?(?:呢|呀|啊)?[?？]?$/u, '')
    .replace(/啥时候/gu, '什么时候')
    .replace(/(?:抽取|提取)(?:不出|不到)(?:任何|一个|一条)?/gu, '空抽取')
    .replace(/(?:没有|没|未)(?:抽取|提取|抽|提)(?:到|出)(?:任何|一个|一条)?/gu, '空抽取')
    .replace(/(?:很|特别|这么|那么|非常)?短的(?:文本|消息|内容|记忆|记录)/gu, '短文本')
    .replace(/(?:也)?(?:可能|还是|仍然)?(?:发不出去|发不上去|传不上去|上传不了|发送不了)/gu, '发送失败')
    .replace(
      /(?:再|重新)?(抓|写|发|跑|存|传)(?:一遍|一次|一回)/gu,
      (_, verb) =>
        ({
          抓: '抓取',
          写: '写入',
          发: '发送',
          跑: '运行',
          存: '保存',
          传: '上传',
        })[verb],
    )
    .replace(/同一(?:个|份|条|张)(?=.{1,30}(?:重复|幂等|去重))/gu, ' ')
    .replace(/(?:要|会|是否会)?重复(?:吗|么|嘛)[?？]?$/u, '重复');
}

// These are concrete fields, not global aliases. For example, "门槛" may
// mean something different outside a request for a threshold.
const fields = [
  ['邮编', '邮政编码', '邮递区号'],
  ['电话', '联系电话', '电话号码', '联系电话号码', '热线'],
  ['邮箱', '电子邮箱', '邮件地址', '电子邮件地址'],
  ['地址', '联系地址', '详细地址'],
  ['网址', '网站链接', '官网地址'],
  ['保修期', '质保期', '保修时长'],
  ['票价', '门票价格'],
  ['阈值', '门槛', '门限', '触发阈值', '触发门槛'],
  ['标题', '题目'],
];

export function requestedField(query) {
  const stem = query
    .replace(/[?？。!！]+$/u, '')
    .replace(/(?:是|为|有)?(?:多少(?:钱)?|多久|多长|什么|啥|哪个|哪里|呢|吗)$/u, '')
    .trim();
  let result;
  for (const variants of fields) {
    for (const name of variants) {
      if (stem.endsWith(name) && stem !== name && name.length > (result?.surface.length || 0)) {
        result = { surface: name, variants };
      }
    }
  }
  return result;
}

// An unpublished draft can answer a status question. It cannot establish
// the contents of a specific release. Avoid discarding mixed histories.
export function asksReleaseContents(query) {
  return (
    /(?:release|发布|发行)(?:版|的|\s)*(?:说明|主题|标题|内容|日志|了什么|了哪些)|更新日志/u.test(query) &&
    !/还没|未发布|尚未|草稿|计划|预计|是否|有没有|为什么|为何/u.test(query)
  );
}

export function onlyUnpublished(text, versions) {
  let negative = false;
  for (const clause of String(text || '').split(/[。！？!?\n;；]/u)) {
    if (![...versionTokens(clause)].some((v) => versions.has(v))) continue;
    const rest = clause.replace(/(?:还没(?:有)?|尚未|未|没有|暂不|不再)(?:正式|对外)?(?:发布|发行)/gu, '');
    if (/发布|发行/u.test(rest)) return false;
    if (rest !== clause) negative = true;
  }
  return negative;
}
