import { canonicalTag, cleanAliases, cleanTerm, containsTerm, fold, genericTerms } from './retrieval-hints.js';

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const vocabulary = {
  embedding: ['向量模型', '向量检索', '嵌入模型', '向量服务', '向量化'],
  nvidia: ['英伟达'], '响应慢': ['延迟高', '响应速度慢'],
  '关闭': ['关掉', '停用', '禁用', '不用', '停掉', '关了'],
  '启用': ['打开', '开启'], '负责人': ['谁负责', '谁管'],
  '回复': ['答复', '回答'], '偏好': ['喜欢', '爱用', '首选'],
};
const filler = new Set(['我的', '我们', '自己', '曾经', '有没有', '告诉', '说过', '提到', '记录', '修改', '发生', '当初', '决定', '原因']);
const actions = new Set(['关闭', '启用']);
const weak = new Set(['服务', '模型', '语言', '回复', '负责人', '测试', '部署', '性能', '技术', '时间', '配置']);
const negated = (text, term) => ['没有', '不能', '不想', '不要', '没', '未', '不', '别'].some(prefix => text.includes(prefix + term));
const projectNames = row => [...(row.tags || []), ...(row.privateTags || [])].map(canonicalTag)
  .filter(tag => tag.startsWith('project/')).map(tag => tag.split('/')[1]);

// 仅查看本次允许检索的事实。单条别名只对该条有效；跨文档复用要求同义关系唯一且有两份独立支持。
function dictionary(entries, query, configured, plan) {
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
  if (/回复|回答|答复|喜欢|偏好/.test(query)) register('语言', { key: '语言', variants: ['语言', '中文', '英文', '汉语'], origin: 'category' });
  synonyms(cleanAliases(configured, undefined, 128), 'configured');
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
    if (isWordLike && /^[\p{Script=Han}]$/u.test(segment) && !'的了呢是我谁有用在做把你哪和跟为去过要吗与该'.includes(segment)) {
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
  const query = fold(input).slice(0, 1024);
  if (!entries.length || !query) return new Map();
  const groups = concepts(query, dictionary(entries, query, keywordAliases, plan));
  const structured = groups.some(g => g.origin);
  if (!structured && groups.length < 2) return new Map();
  const signals = new Map();
  const frequencies = new Map();
  const records = entries.map(entry => {
    const body = fold(entry.text);
    const projects = projectNames(entry);
    const entities = new Set((entry.entities || []).map(e => fold(e.name || e)));
    const hits = [];
    for (const group of groups) {
      const terms = [group.surface, ...group.variants].filter(t => t === group.surface || !group.local || group.local.has(entry));
      const literal = terms.find(t => containsTerm(body, t));
      // 手工项目名可限定主体。只命中项目标签而正文没有佐证，仍然拒绝注入。
      const term = literal || terms.find(t => projects.includes(t));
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
    const missingAttribute = groups.length >= 3 && query.includes('的') && missing.some(g =>
      focal(g) && query.replace(/[?？。!！]+$/u, '').endsWith(g.surface));
    const partial = hits.filter(h => focal(h.group)).length < 2;
    if (!structured) {
      // 无提示时保留原 BM25，只拦截同名主体但缺少本库其他记录明确包含的主题。
      if (hits.length === 1 && missing.some(g => focal(g) && frequencies.has(g))) {
        signals.set(entry, { conflict: true, bonus: 0, terms: [] });
      }
      continue;
    }
    const conflict = missingAttribute || missing.some(g => actions.has(g.key) || g.key === '偏好' || (focal(g) &&
      ['alias', 'configured', 'entity', 'project'].includes(g.origin)))
      || (partial && missing.some(focal))
      || (groups.some(focal) && !hits.some(h => focal(h.group)));
    const anchored = hits.some(({ group, term }) => group.origin && (focal(group) || hits.length >= 2)
      && !(group.origin === 'query' && term !== group.surface && hits.length < 2));
    const qualified = !conflict && anchored && hits.some(hit => hit.literal) && coverage >= 0.65
      && (hits.length >= 2 || groups.length === 1);
    const intent = plan.intent === 'reason' ? 'decision' : plan.intent;
    const bonus = hits.reduce((s, { group, weight }) =>
      s + weight * Math.log(1 + (entries.length + 1) / (frequencies.get(group) + 0.5)), 0);
    signals.set(entry, {
      conflict, qualified, coverage, matched: hits.length, terms: hits.map(h => h.term),
      bonus: bonus * coverage * (intent && intent === entry.retrieval?.purpose ? 1.3 : 1),
    });
  }
  return signals;
}
