import { canonicalTag, cleanAliases, cleanTerm, containsTerm, fold, genericTerms, versionTokens } from './retrieval-hints.js';
import { conceptQuestion, requestedField } from './question-cues.js';

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const vocabulary = {
  '缓存': ['cache'], '审核失败': ['审核未通过', '未通过审核', '没通过审核', '审核不通过', '审核被拒'],
  '抽取': ['提取'], '切分': ['拆分', '拆开', '拆成', '分割', '切成小段', '分成小段', '切成几段', '分成几段', '分块', '分段'],
  '空抽取': ['空提取', '提取为空', '抽取为空', '抽取结果为空', '提取结果为空', '未抽取到', '未提取到', '提取不到', '抽取不到'],
  '短文本': ['短消息', '短内容', '短记忆'],
  '旧记录': ['旧记忆', '老记录'], '跳过': ['略过'], '隔离': [],
  '重试': ['再次尝试', '重新尝试', '退避重试'],
  '调整到': ['调整至', '调到', '调至', '改至'], '单条': ['一条'],
  '超限': ['超过上限', '超出上限', '超过字数上限', '超出字数限制', '超过长度限制'],
  embedding: ['向量模型', '向量检索', '嵌入模型', '向量服务', '向量化'],
  nvidia: ['英伟达'], '响应慢': ['延迟高', '响应速度慢'],
  '关闭': ['关掉', '停用', '禁用', '不用', '停掉', '关了'],
  '启用': ['打开', '开启'], '负责人': ['谁负责', '谁管', '负责'],
  '回复': ['答复', '回答'], '偏好': ['喜欢', '爱用', '首选'],
  '演练': ['演习'], '切换到': ['切到', '改用', '换用'], '批准': ['同意', '核准'],
  '到期': ['过期'],
};
// These answer types only contribute when a different subject is supported.
// A date or count alone is not relevance evidence.
const answerTypes = [
  ['时间', ['时间','什么时候','何时','周几','哪天','几点'], /(?:星期|周|礼拜)[一二三四五六日天]|(?:今天|明天|昨天|后天|今晚|明早)|\d{1,2}:\d{2}|\d{1,2}月\d{1,2}日|[一二两三四五六七八九十百千\d]+(?:点|分钟|小时|秒|天)|20\d\d-\d\d-\d\d/u],
  ['人数', ['人数','几人','几个人','几位','几名','多少人'], /[一二两三四五六七八九十百千\d]+(?:个?人|位|名)/u],
  ['顺序', ['顺序','先后顺序'], /先.{1,60}(?:再|随后|然后)|首先.{1,60}其次/u],
];
const filler = new Set(['我的', '我们', '自己', '曾经', '有没有', '告诉', '说过', '提到', '记录', '修改', '发生', '当初', '决定', '原因', '为何', '多少', '情况']);
const actions = new Set(['关闭', '启用']);
const weak = new Set(['服务', '模型', '语言', '回复', '负责人', '测试', '部署', '性能', '技术', '时间', '配置', '人数', '顺序', '工具', '单条', '时长', '数量']);
const negated = (text, term) => ['没有', '不能', '不想', '不要', '没', '未', '不', '别'].some(prefix => text.includes(prefix + term));
const projectNames = row => [...(row.tags || []), ...(row.privateTags || [])].map(canonicalTag)
  .filter(tag => tag.startsWith('project/')).map(tag => tag.split('/')[1]);

// Match a count next to its noun. A timestamp or a release number elsewhere
// in the same record does not answer a request for a quantity.
function countSignal(entries, query) {
  const match = query.match(/([\p{Script=Han}]{2,10}?)(?:有|的)?(数量|多少[个件条项份种])(?:有|为|是)?(?:多少|几个)?(?:呢|吗)?[?？。]?$/u);
  const phrase = match?.[1].split('的').at(-1);
  if (!phrase || phrase.length < 2) return;
  const n = '(?:[一二两三四五六七八九十百千]+|(?<![.0-9])\\d+(?![.0-9]))';
  // The captured noun only contains Han characters. Prefer the longest
  // attested suffix, e.g. 北极星探头数量 → 北极星有十二个探头.
  for (let len = Math.min(6, phrase.length); len >= 2; len--) {
    const noun = phrase.slice(-len);
    const pattern = new RegExp(`(?:${n}\\s*[个件条项名份种]?\\s*${noun}|${noun}\\s*(?:数量|共计|合计|共有|共|有|为|是|:){1,3}\\s*${n}(?!\\s*[年月日]))`, 'u');
    if (len === 2 || entries.some(row => pattern.test(fold(row.text)))) return { noun, pattern, surface: match[2] };
  }
}

// 仅查看本次允许检索的事实。单条别名只对该条有效；跨文档复用要求同义关系唯一且有两份独立支持。
function dictionary(entries, query, configured, plan, versions) {
  const terms = new Map();
  const learned = new Map();
  function register(key, group) {
    if (containsTerm(query, key)) terms.set(key, group);
  }
  function synonyms(source, origin) {
    for (const [key, values] of Object.entries(source)) {
      const variants = [key, ...values];
      for (const name of variants) register(name, { key, variants, origin });
    }
  }
  for (const row of entries) {
    const hints = row.retrieval;
    for (const key of projectNames(row)) {
      if (key.length >= 2) register(key, { key, variants: [key], origin: 'project' });
    }
    for (const key of hints?.keywords || []) register(key, { key, variants: [key], origin: 'keyword' });
    const pairs = Object.entries(hints?.aliases || {});
    for (const entity of row.entities || []) {
      const name = cleanTerm(entity.name || entity);
      const canonical = cleanTerm(entity.canonical);
      if (name && containsTerm(fold(row.text), name)) {
        register(name, { key: name, variants: [name], origin: 'entity' });
        if (canonical && name !== canonical) pairs.push([name, [canonical]]);
      }
    }
    for (const [key, aliases] of pairs) {
      for (const alias of aliases) {
        if (!containsTerm(query, alias)) continue;
        if (!learned.has(alias)) learned.set(alias, new Map());
        const meanings = learned.get(alias);
        if (!meanings.has(key)) meanings.set(key, { rows: new Set(), docs: new Set(), texts: new Set() });
        const support = meanings.get(key);
        support.rows.add(row);
        support.docs.add(row.documentId || row.id || row.msgId);
        support.texts.add(fold(row.text));
      }
    }
  }
  for (const [alias, meanings] of learned) {
    if (meanings.size !== 1) continue;
    const [[key, { rows, docs, texts }]] = meanings;
    const shared = docs.size >= 2 && texts.size >= 2;
    register(alias, { key, variants: [alias, key], local: shared ? null : rows, origin: 'alias' });
  }
  for (const key of plan.keywords || []) {
    if (!terms.has(key)) register(key, { key, variants: [key], origin: 'query' });
  }
  synonyms(plan.aliases || {}, 'query');
  synonyms(vocabulary, 'builtin');
  if (/重复|去重/.test(query) && /抓取|重试|写入|文档|脚本|执行|运行|同步|导入|保存|上传|发送/.test(query)) {
    register('重复', { key: '重复', variants: ['重复', '幂等', '去重'], origin: 'builtin' });
  }
  if (query.includes('发送失败')) register('发送失败', {
    key: '发送失败', variants: ['发送失败', '上传失败', '传输失败', '发送受限', '发不出去', '传不上去'], origin: 'builtin',
    pattern: /传输预算(?:不足|超限|溢出)|超出传输预算/u,
  });
  if (/切分|拆分|切成|分成|分段|分块/.test(query)) {
    synonyms({ '过长': ['太长', '超长', '长度超限', '超限', '字数上限'] }, 'builtin');
  }
  const operation = query.match(/自动[\p{Script=Han}]{2,4}(?=失败)/u)?.[0];
  if (operation) register(operation, { key: operation, variants: [operation], origin: 'operation' });
  const field = requestedField(query);
  if (field) register(field.surface, { key: field.variants[0], variants: field.variants, origin: 'field' });
  if (containsTerm(query, 'kook')) register('记忆桥', { key: '记忆桥', variants: ['记忆桥', 'memory-bridge'], origin: 'builtin' });
  const count = countSignal(entries, query);
  if (count) {
    if (!terms.has(count.noun)) register(count.noun, { key: count.noun, variants: [count.noun] });
    register(count.surface, { key: '数量', variants: [], pattern: count.pattern, origin: 'attribute', requireValue: true });
  }
  // Only require a duration for a direct request. A question about a
  // retry policy may have a useful non-numeric answer such as backoff.
  const duration = query.match(/(多久|多长时间|多少天|多少小时)(?:呢|吗)?[?？。]?$/u)?.[1];
  if (duration) {
    const pattern = /(?<![\d.])(?!(?:19|20)\d\d\s*年)(?:[一二两三四五六七八九十百千\d]+|半)\s*(?:个?小时|分钟|毫秒|秒|天|周|个月|年)|永久|长期有效/u;
    register(duration, { key: '时长', variants: [], pattern, origin: 'attribute', requireValue: true });
  }
  for(const [key,names,pattern] of answerTypes) {
    for(const name of names) {
      register(name,{key, variants:[key],pattern,origin:'attribute'});
      if (key==='时间' && name!=='时间') register(name+'开始',{key, variants:['开始'],pattern,origin:'attribute',start:true});
    }
  }
  if (/回复|回答|答复|喜欢|偏好/.test(query)) register('语言', { key: '语言', variants: ['语言', '中文', '英文', '汉语'], origin: 'category' });
  synonyms(cleanAliases(configured, undefined, 128), 'configured');
  // A comparison can be answered by separate records, one per version.
  if (versions.size) {
    const variants = [...versions].flatMap(version => [version, 'v' + version]);
    for (const name of variants) register(name, { key: variants[0], variants, origin: 'version' });
  }
  return terms;
}

// 优先最长短语；一个概念即使出现多种说法也只贡献一次分数。
function concepts(query, dictionary) {
  let rest = query;
  const groups = new Map();
  for (const [surface, group] of [...dictionary].sort(([a], [b]) => b.length - a.length)) {
    if (!containsTerm(rest, surface)) continue;
    rest = rest.replaceAll(surface, ' ');
    if (!groups.has(group.key)) groups.set(group.key, { ...group, surface });
  }
  // ICU 可能把“缓存”切成两个单字，合并连续的非助词单字后再过滤。
  let singles = '';
  const add = term => {
    if (term.length >= 2 && !genericTerms.has(term) && !filler.has(term) && !groups.has(term)) {
      groups.set(term, { key: term, surface: term, variants: [term] });
    }
  };
  for (const { segment, isWordLike } of segmenter.segment(rest)) {
    if (isWordLike && /^[\p{Script=Han}]$/u.test(segment) && !'的了呢是我谁有用在做把你哪和跟为去过要吗与该能再'.includes(segment)) {
      singles += segment;
      continue;
    }
    add(singles);
    singles = '';
    if (isWordLike) add(segment);
    if (groups.size >= 16) break;
  }
  add(singles);
  return [...groups.values()].slice(0, 16);
}

export function lexicalSignals(entries, input, { keywordAliases, plan = {} } = {}) {
  let query = conceptQuestion(input);
  const versions = versionTokens(query);
  if (versions.size) query = query.replace(/发布(?:的)?主题(?=[是吗?？]|$)/u, '发布')
    .replace(/版本(?:号)?|有哪些变化|有什么变化|(?<![\w.-])versions?\b/gu, ' ');
  if (versions.size > 1) query = query.replace(/对比|比较|差异|区别|不同|变化|(?<![\w.-])(?:compare|vs|diff)\b/gu, ' ');
  if (!entries.length || !query) return new Map();
  const groups = concepts(query, dictionary(entries, query, keywordAliases, plan, versions));
  const structured = groups.some(g => g.origin);
  const fieldQuery = groups.some(g => g.origin === 'field');
  if (!structured && groups.length < 2) return new Map();
  const signals = new Map();
  // A question asking for a particular property cannot be answered by the
  // subject alone, even if it happens to have a high BM25 score.
  const requested = query.replace(/[?？。!！]+$/u, '')
    .replace(/(?:是|要|有|为)?(?:多少(?:钱|年|天|人)?|多久|多长|几天|几年|在哪里|哪里|在哪|是什么|是谁|怎么算|吗|呢)$/u, '');
  const property = requested.match(/的(?:历史|当前|原先|过去|最近|以前|当时|之前)?([\p{Script=Han}]{2,6})$/u)?.[1];
  const asksProperty = query.includes('的') || /多少|多久|多长|几天|几年|哪里|是谁|在哪/.test(query);
  const frequencies = new Map();
  const records = entries.map(entry => {
    const body = fold(entry.text);
    const projects = projectNames(entry);
    const entities = new Set((entry.entities || []).map(e => fold(e.name || e)));
    const hits = [];
    for (const group of groups) {
      const terms = [group.surface, ...group.variants].filter(t => t === group.surface || !group.local || group.local.has(entry));
      if (group.start && /截止|结束|终止|到期/.test(body) && !body.includes('开始')) continue;
      let literal;
      if (group.origin === 'version') literal = [...versionTokens(body)].find(v => versions.has(v));
      else literal = (!group.requireValue && terms.find(t => containsTerm(body, t))) || group.pattern?.exec(body)?.[0];
      // 手工项目名可限定主体。只命中项目标签而正文没有佐证，仍然拒绝注入。
      const term = literal || (group.origin !== 'attribute' && terms.find(t => projects.includes(t)));
      if (!term) continue;
      if ((actions.has(group.key) || group.key === '偏好') && negated(body, term) !== negated(query, group.surface)) continue;
      const direct = term === group.surface;
      const field = entities.has(term) ? 1.4 : entry.retrieval?.keywords?.includes(term) ? 1.25 : 1;
      hits.push({ group, term, literal, weight: field * (direct ? 1 : group.origin === 'query' ? 0.6 : 0.85) });
      frequencies.set(group, (frequencies.get(group) || 0) + 1);
    }
    return { entry, hits };
  });
  for (const { entry, hits } of records) {
    const missing = groups.filter(g => !hits.some(h => h.group === g));
    const coverage = hits.length / groups.length;
    const focal = ({ key }) => !actions.has(key) && !weak.has(key);
    // “门锁的电池品牌”里，主题与部件同时命中也不能替代最后询问的属性。
    const missingAttribute = groups.length >= 2 && asksProperty && missing.some(g =>
      focal(g) && (requested.endsWith(g.surface) || property?.includes(g.surface)));
    // Mask positions refer to this query only. No query words are stored in the mask.
    const conceptMask = hits.reduce((mask, hit) => mask | (1 << groups.indexOf(hit.group)), 0);
    const partial = hits.filter(h => focal(h.group)).length < 2;
    if (!structured) {
      const conflict = missingAttribute || (hits.length === 1 && missing.some(g => focal(g) && frequencies.has(g)));
      if (hits.length || conflict) signals.set(entry, { conflict, bonus: 0, conceptMask, terms: [] });
      continue;
    }
    const conflict = missingAttribute || groups.every(g => g.origin==='attribute' || g.origin==='field') ||
      (fieldQuery && missing.some(g => focal(g) && g.origin !== 'query')) ||
      missing.some(g => g.key === '空抽取' || g.key === '发送失败' || g.origin === 'operation') ||
      missing.some(g => g.origin==='attribute' || actions.has(g.key) || g.key === '偏好' || (focal(g) &&
      ['alias', 'configured', 'entity', 'project', 'field'].includes(g.origin)))
      || (partial && missing.some(focal))
      || (groups.some(focal) && !hits.some(h => focal(h.group)));
    const anchored = hits.some(({ group, term }) => group.origin && (focal(group) || hits.length >= 2)
      && (group.origin!=='attribute'||hits.some(h=>focal(h.group)))
      && !(group.origin === 'query' && term !== group.surface && hits.length < 2));
    const qualified = !conflict && anchored && hits.some(hit => hit.literal) && coverage >= 0.65
      && (hits.length >= 2 || groups.length === 1);
    const intent = plan.intent === 'reason' ? 'decision' : plan.intent;
    const bonus = hits.reduce((s, { group, weight }) =>
      s + weight * Math.log(1 + (entries.length + 1) / (frequencies.get(group) + 0.5)), 0);
    signals.set(entry, {
      conflict, qualified, coverage, conceptMask, matched: hits.length, terms: hits.map(h => h.term),
      bonus: bonus * coverage * (intent && intent === entry.retrieval?.purpose ? 1.3 : 1),
    });
  }
  return signals;
}
