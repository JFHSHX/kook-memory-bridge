import {
  button,
  empty,
  icon,
  esc,
  num,
  time,
  options,
  types,
  typeOf,
  typeLabel,
  stateBadge,
  stateLabels,
  tags,
  tagsOf,
  entitiesOf,
  memoryRow,
} from './ui.js';
import { graphView } from './graph.js';

export const pages = {
  graph: ['记忆图谱', 'waypoints'],
  library: ['全部记忆', 'layers'],
  timeline: ['时间线', 'rotate-ccw-clock'],
  entities: ['实体与标签', 'tags'],
  recall: ['召回调试', 'scan-search'],
  reflect: ['记忆问答', 'messages-square'],
  models: ['心智模型', 'brain-circuit'],
  sync: ['数据同步', 'cloud-sync'],
  settings: ['记忆库设置', 'settings'],
};

const formFooter = (text, glyph = 'check') =>
  `<div class="actions"><button type="button" class="secondary" data-action="close">取消</button><button class="primary">${icon(glyph, 16)}${text}</button></div>`;
export const brand = `<div class="brand"><img src="mark.svg" width="34" height="34" alt=""><strong>KOOK <span>Memory</span></strong></div>`;
const fields = [
  ['verbatim', '原文保存'],
  ['chunks', '按段落切块'],
  ['concise', '精简抽取'],
  ['verbose', '详细抽取'],
  ['custom', '自定义抽取'],
];

export function shell({ data: d, page, theme, collapsed }) {
  const nav = (...items) =>
    items
      .map((id) => {
        const [label, glyph] = pages[id];
        return `<a href="#${id}" title="${label}" class="nav-item" ${page === id ? 'aria-current="page"' : ''}>
      ${icon(glyph, 19)}<span>${label}</span>${id === 'library' ? `<small>${num(d.memories.length)}</small>` : ''}
    </a>`;
      })
      .join('');
  const hotkey = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  return `<div class="frame ${collapsed ? 'narrow' : ''}">
    <aside id="sidebar">
      ${brand}
      <button id="bank" title="切换记忆库" data-action="banks">
        <span class="bank-icon">${icon('database', 17)}</span>
        <span class="bank-title">${esc(d.bank)}</span>${icon('chevrons-up-down', 15)}
      </button>
      <nav><div class="nav-caption">工作空间</div>${nav('graph', 'library', 'timeline', 'entities')}
        <div class="nav-caption">智能工具</div>${nav('recall', 'reflect', 'models')}</nav>
      <div class="side-end">${nav('sync', 'settings')}
        <div class="status-line"><button data-action="reload" title="重新读取本地索引"><i class="status-light"></i><span>${d.demo ? '本地演示' : '服务已连接'}</span></button><small>v${esc(d.version)}</small></div>
      </div>
    </aside>
    <button type="button" class="scrim" data-action="menu" aria-label="关闭侧栏"></button>
    <div class="workspace">
      <header>
        ${button('menu', 'panel-left', '切换侧栏')}<i class="divider"></i>
        <h1>${pages[page][0]}</h1>${page === 'graph' ? '<span id="map-stats"></span>' : ''}
        <div class="header-actions">
          <button data-action="search" id="search" title="搜索记忆" aria-label="搜索记忆">
            ${icon('search', 17)}<span>搜索记忆或实体</span><kbd>${hotkey}</kbd>
          </button>
          ${button('theme', theme === 'dark' ? 'sun' : 'moon', '切换明暗主题')}
          ${d.readOnly ? '<span class="chip">只读</span>' : `<button data-action="add" class="primary add" aria-label="新建记忆">${icon('plus', 18)}<span>新建记忆</span></button>`}
        </div>
      </header>
      <main></main>
    </div>
  </div>`;
}

function evidencePanel(row) {
  const action = (name, label, id) =>
    button(
      'evidence',
      name === 'link' ? 'check' : 'refresh-cw',
      label,
      'secondary',
      JSON.stringify([name, row.id, id]),
    );
  if (row.origin === 'linked')
    return `<h3>已核对的来源修订</h3>
    ${(row.sourceRevisions || []).map((s) => `<small>${esc(s.id)} · ${esc(s.revision)}</small>`).join('')}
    ${action('undo', '撤销来源关联')}`;
  if (!row.evidenceCandidates) return '';
  const split = new Intl.Segmenter('zh', { granularity: 'word' });
  const terms = new Set([...split.segment(row.text)].map((t) => t.segment.toLowerCase()));
  const diff = (text) =>
    [...split.segment(text)]
      .map(({ segment, isWordLike }) =>
        isWordLike && !terms.has(segment.toLowerCase()) ? `<mark>${esc(segment)}</mark>` : esc(segment),
      )
      .join('');
  return `<h3>核对原始事实</h3><small>仅推荐同库的有效事实。高亮词只出现在候选原文中，请核对时间和语义。</small>
    ${
      row.evidenceCandidates
        .map(
          (source) => `<article class="evidence-card">
    <small>${time(source.ts, true)} · ${esc(source.id)}</small>
    <div>${diff(source.text)}</div>
    <small>${esc(source.reasons.join(' · '))}</small>
    <div class="toolbar">${action('link', '关联为来源', source.id)}${action('dismiss', '驳回', source.id)}</div></article>`,
        )
        .join('') || '<p>暂无匹配的原始事实。可以保留待核实状态。</p>'
    }
    ${row.dismissed ? action('reset', '恢复候选') : ''}`;
}

function listToolbar(state) {
  return `<div class="list-tools">
    <label class="input-icon">${icon('search', 17)}<input id="query" type="search" aria-label="在当前页面搜索" placeholder="搜索正文、实体或标签" value="${esc(state.query)}"></label>
    ${
      state.page === 'entities'
        ? `<div class="segment">${[
            ['entity', '实体'],
            ['tag', '标签'],
          ]
            .map(
              ([key, title]) =>
                `<button data-action="tab" data-value="${key}" aria-pressed="${state.tab === key}">${title}</button>`,
            )
            .join('')}</div>`
        : `<label class="control">${icon('list-filter', 16)}<select id="type" aria-label="记忆类型或状态">${options([['all', '全部类型'], ...Object.entries(types).map(([k, [v]]) => [k, v]), ...Object.entries(stateLabels).slice(0, 6)], state.type)}</select>${icon('chevron-down', 14)}</label>
    <label class="control">${icon('arrow-up-down', 16)}<select id="sort" aria-label="记忆排序">${options(
      [
        ['desc', '最新优先'],
        ['asc', '最早优先'],
      ],
      state.sort,
    )}</select>${icon('chevron-down', 14)}</label>`
    }
  </div>`;
}
export function directory(rows, tab) {
  const items = new Map();
  for (const row of rows) {
    for (const value of tab === 'tag' ? tagsOf(row) : entitiesOf(row)) {
      const key = value.normalize('NFKC').toLowerCase();
      if (!items.has(key)) items.set(key, { value, rows: [] });
      const item = items.get(key);
      if (item.rows.at(-1) !== row) item.rows.push(row);
    }
  }
  return [...items.values()].sort((a, b) => b.rows.length - a.rows.length);
}

export function resultsView(state) {
  const { page, tab, query, type, data, sort, limit } = state;
  const counter = (count, unit) => `<div class="summary-line">共 ${num(count)} ${unit}</div>`;
  const more = (length) =>
    length > limit
      ? `<button data-action="more" class="secondary load">加载更多 · 剩余 ${length - limit} 条</button>`
      : '';
  const blank = empty(
    'search',
    '没有匹配结果',
    '可以换一个关键词，或清除筛选条件。',
    button('reset-list', 'rotate-ccw', '清除筛选', 'secondary'),
  );
  if (page === 'entities') {
    const items = directory(data.memories, tab).filter((item) =>
      item.value.toLowerCase().includes(query.trim().toLowerCase()),
    );
    if (!items.length)
      return query
        ? blank
        : empty('tags', '这里还没有记录', '写入记忆时添加实体或标签，就能在这里查看关联原文。');
    const rows = items
      .slice(0, limit)
      .map(({ value, rows }) => {
        const hidden = tab === 'tag' && rows.every((m) => !m.tags.includes(value));
        const glyph = tab === 'entity' ? 'box' : hidden ? 'lock-keyhole' : 'hash';
        return `<button class="directory-item panel" data-action="${tab}" data-value="${esc(value)}">
        <span class="badge-icon">${icon(glyph)}</span><span><strong>${esc(value)}</strong>
        <small>${num(rows.length)} 条记忆${hidden ? ' · 私有' : ''}</small></span>${icon('chevron-right', 16)}
      </button>`;
      })
      .join('');
    return (
      counter(items.length, tab === 'tag' ? '个标签' : '个实体') +
      `<div class="directory">${rows}</div>` +
      more(items.length)
    );
  }
  if (query.trim() && !state.found) return '<p class="muted">正在搜索完整正文…</p>';
  const ids = query.trim() && new Set(state.found.ids);
  const filtered = data.memories.filter((m) =>
    ids ? ids.has(m.id) : type === 'all' || type === typeOf(m) || type === m.state,
  );
  const total = ids ? state.found.total : filtered.length;
  if (!filtered.length)
    return data.memories.length
      ? blank
      : empty(
          'layers',
          '当前库还没有记忆',
          '可通过右上角新建记忆，或从频道恢复已有索引。',
          button('goto', 'cloud-sync', '数据同步', 'secondary', 'sync'),
        );
  if (sort === 'asc') filtered.reverse();
  const grouped = page === 'library' && type === 'unverified' && !query.trim();
  if (grouped) filtered.sort((a, b) => (a.reviewGroup || '').localeCompare(b.reviewGroup || '', 'zh'));
  let prev = '';
  return (
    counter(total, '条记忆') +
    `<div class="${page === 'timeline' ? 'timeline-path' : 'memory-list'}">` +
    filtered
      .slice(0, limit)
      .map((m) => {
        const date = time(m.ts, true).split(' ')[0];
        const label = grouped ? m.reviewGroup : page === 'timeline' ? date : '';
        const title = label && label !== prev ? `<h3>${esc(label)}</h3>` : '';
        prev = label;
        return title + memoryRow(m);
      })
      .join('') +
    '</div>' +
    more(total)
  );
}
function queryView(state) {
  if (state.data.readOnly)
    return empty('lock-keyhole', '本次连接为只读', '可在全部记忆里搜索原文。调用检索与模型需要管理员令牌。');
  if (!state.data.index.present || state.data.index.error) {
    return empty(
      'hard-drive',
      '需要本地索引',
      state.data.index.error || '先预检频道并重建本地索引，或新建第一条记忆。',
      button('goto', 'cloud-sync', '数据同步', 'secondary', 'sync'),
    );
  }
  const recall = state.page === 'recall';
  const features = state.data.features;
  const remote = features.llm || features.embedding !== 'none' || features.externalRerank;
  const label = recall ? '测试一次召回' : '向记忆库提问';
  return `<section class="query-panel panel">
    <h2>${icon(recall ? 'scan-search' : 'sparkles', 22)}${label}</h2>
    <form id="ask">
      <textarea name="query" required autofocus maxlength="4000" rows="3" placeholder="${recall ? '输入一句对话，查看哪些记忆会通过相关性门槛…' : '例如，我之前为什么关闭了 Embedding？'}">${esc(state.ask?.query)}</textarea>
      <div class="time-controls">
        <label class="control">${icon('calendar-days', 16)}<select name="view" aria-label="事实范围">${options(
          [
            ['auto', '自动判断'],
            ['current', '当前有效'],
            ['history', '历史记录'],
            ['asOf', '指定时点'],
          ],
          state.ask?.view,
        )}</select>${icon('chevron-down', 14)}</label>
        <label class="as-of" ${state.ask?.view === 'asOf' ? '' : 'hidden'}>本地时间<input name="asOf" type="datetime-local" value="${esc(state.ask?.asOf)}"></label>
      </div>
      <div class="query-footer">
      ${
        recall
          ? `<label class="control"><select name="mode" aria-label="检索方式">${options(
              [
                ['related', '相关性筛选'],
                ['simulate', '模拟 DSH 注入'],
                ['all', '普通召回'],
                ['devices', '跨设备查原文'],
              ],
              state.ask?.mode,
            )}</select>${icon('chevron-down', 14)}</label>
      <label>上限 <input name="limit" type="number" min="1" max="10" required value="${state.ask?.limit || features.limit}" ${state.ask?.mode === 'simulate' ? 'disabled' : ''}></label>`
          : `<small>${features.llm ? '生成带有来源的回答' : '证据模式 · 显示关联原文'}</small>`
      }
      <button class="primary">${icon(recall ? 'search' : 'send', 16)}${recall ? '开始测试' : '提问'}</button></div>
    </form>
    <p class="muted">${remote ? '检索会按服务端配置调用模型，可能发送问题或候选记忆。' : '当前使用本地关键词和标签检索。'}${recall ? '手动筛选跳过画像与自动拒绝。DSH 模拟沿用本服务配置，在当前页面比较上一次模拟结果。' : ''}</p>
  </section><div id="answers">${state.answer || ''}</div>`;
}
function traceView(result, find) {
  const d = result.diagnostics;
  if (!d?.excluded && !result.preview) return '';
  const reasons = {
    conflict: '检索线索冲突',
    version: '版本号与问题不符',
    attribute: '正文缺少问题所问的属性',
    unreleased: '记录仅提到尚未发布的版本',
    'less-specific': '已有记录覆盖更多提问线索',
    name: '名称未匹配',
    weak: '相关证据不足',
    terms: '长问题匹配词不足',
    keyword: '关键词分数过低',
    relative: '与最佳匹配分差过大',
    coverage: '关键词覆盖率不足',
    partial: '有完整原句，仅局部匹配',
    reranker: '未通过重排与证据门槛',
    duplicate: '重复正文或同源证据',
    limit: '已达条数上限',
    budget: '文本预算不足',
    llm: '语言模型重排移除',
  };
  const excluded = (d.excluded || [])
    .map(({ id, reason }) => {
      const row = find(id);
      const label = reasons[reason] || reason;
      if (!row) return `<p class="muted">${esc(id)} · ${esc(label)}</p>`;
      return `<button class="trace-row" data-action="${row.modelId ? 'model' : 'memory'}" data-value="${esc(row.modelId || row.id)}">
      <small>${esc(label)}</small><span>${esc(row.name || row.text)}</span>${icon('chevron-right', 15)}</button>`;
    })
    .join('');
  return `<div class="trace">
    ${excluded ? `<details class="panel"><summary>未返回的候选 · ${d.excluded.length}</summary>${excluded}</details>` : ''}
    ${
      result.preview
        ? `<details class="panel"><summary>注入预览 · 约 ${num(d.tokens)} tokens</summary>
      <pre>${esc(result.preview)}</pre></details>`
        : ''
    }
  </div>`;
}
export function answerView(result, state) {
  if (result.mode === 'runtime') {
    return `<section class="panel settings-panel"><h3>${icon('server')}当前运行版本 · v${esc(result.version)}</h3>
      <p>${esc(result.answer)}</p><small>来源为运行中的服务，未查询历史记忆或外部模型。</small></section>`;
  }
  const d = result.diagnostics;
  const find = (id) =>
    state.data.memories.find((m) => m.id === id) || state.data.models.find((m) => m.id === id);
  let label = '';
  if (result.previewMode === 'dsh') {
    let reason;
    if (result.repeated) reason = '与本页上次模拟的内容相同，本轮不重复注入。';
    else if (d.fallback === 'disabled') reason = '该服务已关闭自动注入。';
    else if (d.abstained) reason = '规划器判断本轮无须取用记忆。';
    else if (d.runtime) reason = '直接使用服务的运行版本。';
    else if (d.cardIncluded) reason = '已按配置加入匹配的画像片段。';
    else reason = result.preview ? '本轮有可注入的记忆。' : '本轮没有通过筛选的记忆。';
    const count = result.repeated ? 0 : d.returned;
    label = `<div class="scope-info">DSH 模拟 · HTTP 服务 v${esc(result.version)} · 本轮 ${count} 条记忆<br>${reason}</div>`;
    if (result.repeated || d.runtime || !result.hits.length)
      return label + (result.repeated ? '' : traceView(result, find));
  }
  const selection = d?.viewStats || result.viewStats;
  const skipped = Object.entries(selection?.omitted || {}).map(
    ([why, n]) => esc(stateLabels[why] || why) + ' ' + num(n),
  );
  const scope = selection
    ? `<div class="scope-info">${{ current: '当前有效', history: '历史检索', asOf: '时点回查' }[selection.view]}${skipped.length ? ' · 全库预筛排除　' + skipped.join('　') : ''}</div>`
    : '';
  const reason = {
    keyword: '关键词',
    lexical: '关键词与别名',
    semantic: '语义',
    tag: '标签',
    cause: '直接原因',
    reranker: '重排',
  };
  const rows =
    result.hits ||
    (result.evidence
      ? Object.values(result.evidence).flat()
      : (result.basedOn || []).map(find).filter(Boolean));
  const stats = d
    ? [
        ['候选', d.candidates],
        ['相关性过滤', (d.rejected ?? 0) + (d.partial ?? 0) + (d.lessSpecific ?? 0)],
        ['去重', d.duplicates],
        ['超出预算', d.overBudget],
        ['最终返回', result.count],
      ]
    : [];
  const metrics = stats
    .map(([label, count]) => `<div><small>${label}</small><strong>${count ?? '—'}</strong></div>`)
    .join('');
  const planner = { local: '本地', llm: '语言模型', cache: '缓存', timeout: '已超时', error: '调用失败' };
  const overview = d
    ? `<div class="panel metrics">${metrics}</div><div class="muted">用时 ${Number(d.durationMs)} ms · 查询规划 ${esc(planner[d.planner] || d.planner)} · 向量 ${d.embedding === 'disabled' ? '关闭' : esc(d.embedding)} · 排序 ${esc(d.reranker?.toUpperCase())}${d.fallback ? ' · 回退原因 ' + esc(d.fallback) : ''}</div>`
    : '';
  return (
    label +
    scope +
    overview +
    (result.deviceNotice ? `<p class="muted">${esc(result.deviceNotice)}</p>` : '') +
    (result.answer ? `<article class="panel prose">${esc(result.answer)}</article>` : '') +
    (rows.length
      ? `<h3>${state.page === 'recall' ? '召回结果' : '检索证据'} · ${rows.length}</h3><div class="memory-list">` +
        rows
          .map((row) => {
            const badge = result.basedOn?.includes(row.id)
              ? '回答已引用'
              : row.reason
                ? reason[row.reason] || row.reason
                : Number.isFinite(row.score)
                  ? '得分 ' + row.score.toFixed(4)
                  : '';
            const full = find(row.id);
            if (full?.modelId) return button('model', 'brain-circuit', full.name, 'secondary', full.modelId);
            const source = row.device ? row.device.source + (row.device.scope === 'device' ? ' · 设备相关' : ' · 共享') : '';
            const note = [source, badge].filter(Boolean).join(' · ');
            return memoryRow({ ...full, ...row }, note ? `<small>${esc(note)}</small>` : '', true);
          })
          .join('') +
        '</div>'
      : result.answer
        ? ''
        : empty('scan-search', '没有命中相关记忆', '换一个更具体的项目名、实体或标签再试。')) +
    traceView(result, find)
  );
}

const metric = (label, value) =>
  `<div><small>${esc(label)}</small><strong>${value == null ? '—' : num(value)}</strong></div>`;

export function diagnosticCounts({ channels, models, legacy, evidence }) {
  const group = (title, values, labels) =>
    values ? `<section class="diagnostic-group"><h3>${title}</h3><div class="metrics">${Object.entries(labels)
      .map(([key, label]) => metric(label, values[key])).join('')}</div></section>` : '';
  return [
    group('模型分块', models, {
      total: '模型总数', incomplete: '分块不全', orphanChunks: '无对应模型的分块',
      ...(channels ? { split: '跨频道模型' } : {}),
    }),
    group('旧版记录', legacy, {
      pages: 'Hindsight 页', observations: '旧观察', unverified: '旧观察待核实', issues: '有问题的页面',
      gaps: '缺失分块编号', duplicates: '重复分块编号',
    }),
    group('观察证据', evidence, { unverified: '待核实', stale: '证据变动' }),
  ].join('');
}

function channelDiagnostics(diagnostics) {
  const roles = { memory: '主频道', mental: '心智频道', exp: '经验频道' };
  const kinds = { memory: '原始记忆', observation: '观察', mental_model: '心智模型', document: '文档分块', directive: '指令' };
  return `<section class="sync-diagnostics" aria-label="全量预检诊断">
    <h3>按频道核对</h3>
    ${diagnostics.channels?.length ? `<ul class="diagnostic-list">${diagnostics.channels.map(channel => `<li>
      <strong>${esc((channel.roles || []).map(role => roles[role] || role).join(' / ') || '已配置频道')}</strong>
      <div class="metrics">${metric('扫描', channel.scanned)}${metric('可导入', channel.imported)}${metric('失败', channel.failed)}${metric('普通消息', channel.nonMemory)}${metric('与当前路由不同', channel.offRoute)}</div>
      <small>${Object.entries(channel.byKind || {}).map(([kind, count]) => esc(kinds[kind] || kind) + ' ' + num(count)).join(' · ') || '没有可归类的记录。'}</small>
    </li>`).join('')}</ul>` : '<p>没有可显示的频道统计。</p>'}
    <p class="muted">与当前路由不同表示消息存放在当前写入规则指定的频道之外。这个数字本身无法说明记录是否损坏。</p>
    ${diagnosticCounts(diagnostics)}
    <p class="muted">分块断号可能来自旧版分页或索引缺口，仅凭页号无法判断消息是否被删除。观察的来源可在详情中核对。</p>
    <div class="toolbar">${button('inspect-state', 'eye', '核对观察', 'secondary', 'unverified')}</div>
  </section>`;
}

function syncView(state) {
  const { data: d, preview } = state;
  const ready = preview?.ok && preview.previewId && preview.failed === 0 && preview.imported > 0;
  const diff = preview?.diff;
  const q = d.quality;
  return `<h2>索引与频道</h2><p class="muted">${d.demo ? '演示使用临时模拟频道，退出服务后清空。' : '预检读取所有已配置频道，验证消息能否用当前密钥解密。'}</p>
  <section class="panel settings-panel">
    <h3>${icon('hard-drive')}本地索引</h3>
    <div class="metrics">${metric(d.index.scoped ? '授权库 · 索引行' : '全部库 · 索引行', d.index.present ? d.index.total : null)}${metric('当前库 · 原始记忆', d.memories.filter((m) => m.kind === 'memory').length)}${metric('当前库 · 观察', d.memories.filter((m) => m.kind === 'observation').length)}${metric('当前库 · 心智模型', d.models.length)}</div>
    <p>上次重建　${time(d.index.lastRebuildAt, true)}　${d.index.lastRebuildEntries != null ? num(d.index.lastRebuildEntries) + ' 行' : ''}</p>
    <p>最近完整对账　${time(d.index.lastFullRebuildAt, true)}</p>
    <p>索引行数包含可见库的记忆、观察、模型、文档分块与配置。${esc(d.index.error)}</p>
  </section>
  <section class="panel settings-panel">
    <h3>${icon('scan-search')}当前库 · 记忆质量</h3>
    <div class="metrics">${metric('有关键词的事实', q.keywords)}${metric('有私有标签的事实', q.privateTags)}${metric('待核实观察', q.unverified)}${metric('证据变动', q.stale)}${metric('状态冲突', q.conflicts)}</div>
    <p>待核实的观察保留原文，默认不参与自动注入。可在全部记忆中按状态筛选。</p>
    <div class="toolbar">${button('inspect-state', 'eye', '核对观察', 'secondary', 'unverified')}${button('inspect-state', 'list-filter', '检查冲突', 'secondary', 'conflict')}</div>
  </section>
  <section class="panel settings-panel">
    <h3>${icon('cloud')}KOOK 频道</h3>
    ${
      d.readOnly
        ? '<p>请使用管理员令牌预检频道或重建索引。</p></section>'
        : `
    ${!d.features.bot || !d.features.channel ? '<p class="problem">请在数据目录的 config.json 中配置 botToken 和频道，并确认使用原加密密钥。重启服务后再预检。</p>' : ''}
    ${
      preview
        ? `<div class="metrics">${metric('扫描消息', preview.scanned)}${metric('可导入', preview.imported)}${metric('普通消息', preview.non_memory)}${metric('失败', preview.failed)}</div>
    <p>${preview.syncMode === 'incremental' ? '近期合并 · ' + esc(preview.warning) : '完整对账'}${preview.retries ? ' · 已重试 ' + preview.retries + ' 次' : ''}</p>
    <p>${preview.ok ? '预检完成 · ' + time(preview.at) : esc(preview.error)} ${esc(preview.diffError)}</p>
    ${
      diff
        ? `<div class="metrics diff">${metric('仅云端', diff.added.count)}${metric('仅本地', diff.localOnly.count)}${metric('同 ID 更新', diff.updated.count)}${metric('未改变', diff.unchanged)}</div>
    <p>其中 ${num(diff.replacedChunks)} 个本地模型分块在频道有新版。确认后会先加密备份已有索引。${diff.duplicateLocalIds ? '本地重复 ID 数量为 ' + num(diff.duplicateLocalIds) : ''}</p>`
        : ''
    }
    ${preview.diagnostics && preview.syncMode !== 'incremental' ? channelDiagnostics(preview.diagnostics) : ''}`
        : '<p>先预检，核对可导入数量后再重建。重建将替换所有记忆库的本地索引。</p>'
    }
    <div class="toolbar">${button('preview', 'scan-search', '预检频道', 'secondary')}${button('preview-recent', 'refresh-cw', '预检近期消息', 'secondary')}<button class="primary" data-action="rebuild" ${ready ? '' : 'disabled'}>${icon('refresh-cw', 16)}${preview?.syncMode === 'incremental' ? '合并近期消息' : '重建本地索引'}</button></div>
  </section>`
    }`;
}

function settingsView({ data: d }) {
  const c = d.config,
    f = d.features;
  const info = [
    ['运行版本', 'v' + d.version],
    ['访问权限', d.readOnly ? '只读' : '管理'],
    ['服务模式', d.demo ? '本地演示' : 'KOOK Memory Bridge'],
    ['机器人凭据', f.bot ? '已配置' : '待配置'],
    ['频道', f.channel ? '已配置' : '待配置'],
    ['语言模型', f.llm ? '已配置' : '待配置'],
    ['Embedding', f.embedding === 'none' ? '关闭' : f.embedding],
    ['注入上限', f.limit + ' 条'],
    ['DSH 自动注入', f.autoInject ? '开启' : '关闭'],
    ['固定画像', f.profile ? '开启' : '关闭'],
    ['去重模式', f.dedup],
  ];
  const labels = {
    'zstd-unavailable': '缺少 Zstd 解码器', 'sessions-unavailable': '会话目录不可用',
    'session-unreadable': '会话暂不可读', unreadable: '读取失败', paused: '暂停',
    synced: '已同步', current: '已是最新', coordinated: '集中服务', retry: '等待重试',
    saved: '已保存', duplicate: '内容重复', 'no-outcome': '未发现任务成果', 'opt-out': '用户要求跳过',
    sensitive: '隐私过滤', unsupported: '事件格式不支持', queued: '等待重试', 'queue-full': '队列已满',
    review: '需核对索引', mismatch: '需核对原设备和目标库', 'configuration-error': '配置异常',
  };
  if (f.codex) {
    const { error, conflict, enabled, installed, device, lastTurn, lastSync, lastSavedAt, pending } = f.codex;
    const state = error ? '读取失败' : conflict ? '通知配置冲突' : enabled ? '已配置' : installed ? '暂停' : '未安装';
    info.push(['Codex 自动保存', state]);
    if (installed || pending) {
      info.push(['服务端设备', device || '未初始化'],
        ['最近一次通知', labels[lastTurn?.status] || '尚未收到'],
        ['上次同步', labels[lastSync?.status] || '暂无'],
        ['上次保存', lastSavedAt ? time(lastSavedAt, true) : '暂无'],
        ['本机待发送', pending + ' 条']);
    }
  }
  if (f.dsh) {
    const { enabled, configured, paused, error, watch, lastTurn, lastSync, lastSavedAt, pending } = f.dsh;
    const state = labels[error] || (paused ? '暂停' : enabled ? '已配置' : configured ? '已禁用' : '未启用');
    info.push(['DSH 自动保存', state]);
    if (configured || pending) {
      info.push(
        ['DSH 最近扫描', watch ? time(watch.lastScanAt, true) : '尚未扫描'],
        ['DSH 扫描结果', watch ? (labels[watch.status] || '待检查') + ' · ' + watch.sessions + ' 个会话' : '暂无'],
        ['DSH 最近一轮', labels[lastTurn?.status] || '暂无'],
        ['DSH 上次同步', labels[lastSync?.status] || '暂无'],
        ['DSH 上次保存', lastSavedAt ? time(lastSavedAt, true) : '暂无'],
        ['DSH 待发送', pending + ' 条'],
      );
    }
  }
  return `<section class="panel settings-panel">
    <h3>${icon('server')}服务配置</h3>
    <dl>${info.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    <p>${d.demo ? '演示使用独立的临时记忆库。要连接真实数据，请在服务端指定 KOOK_MEMORY_HOME 并启动 standalone/http.mjs。' : '凭据、向量与模型选项由服务端 config.json 管理。'}</p>
    <div class="toolbar">${button('reload', 'refresh-cw', '刷新索引视图', 'secondary')}${d.authenticated ? button('logout', 'log-out', '断开会话', 'secondary') : ''}</div>
  </section>
  <form class="panel settings-panel" id="bank-config"><h3>${icon('database')}${esc(d.bank)}</h3>
    <label>默认写入模式<select name="retainExtractionMode">${options(fields, c.retainExtractionMode)}</select></label>
    <label class="checkline">启用观察<input type="checkbox" class="switch" name="enableObservations" ${c.enableObservations ? 'checked' : ''}></label>
    <label class="checkline">优先召回观察<input type="checkbox" class="switch" name="recallPreferObservations" ${c.recallPreferObservations ? 'checked' : ''}></label>
    <label>记忆抽取要求<textarea rows="2" name="retainMission">${esc(c.retainMission)}</textarea></label>
    <label>问答要求<textarea rows="2" name="reflectMission">${esc(c.reflectMission)}</textarea></label>
    ${d.readOnly ? '' : `<button class="primary">${icon('save', 16)}保存到当前记忆库</button>`}
  </form>`;
}
export function pageView(state) {
  if (state.page === 'graph') return graphView(state);
  let body;
  const d = state.data;
  if (['library', 'timeline', 'entities'].includes(state.page)) {
    body = listToolbar(state) + `<div id="results">${resultsView(state)}</div>`;
  } else if (state.page === 'models') {
    body =
      `<div class="toolbar"><p class="muted">共 ${d.models.length} 个模型</p>${d.readOnly ? '' : button('model-plan', 'scan-search', '检查覆盖范围', 'secondary') + button('maintain-models', 'refresh-cw', '维护主题', 'secondary') + button('new-model', 'plus', '新建模型', 'secondary')}</div>` +
      (d.models.length
        ? d.models
            .map(
              (m) => `<button class="panel model" data-action="model" data-value="${esc(m.modelId)}">
        <span class="badge-icon">${icon('brain-circuit', 22)}</span><span><strong>${esc(m.name)}</strong>
        <small>${esc(m.question)}</small></span><small>${m.managed ? '自动摘要 · ' : ''}${m.stale ? '待更新' : '已就绪'}</small>${icon('chevron-right')}</button>`,
            )
            .join('')
        : empty(
            'brain-circuit',
            '还没有心智模型',
            '可维护公开标签下的主题，或新建一个关注长期问题的模型。手动模型刷新需要配置 LLM。',
          ));
  } else if (state.page === 'sync') body = syncView(state);
  else if (state.page === 'settings') body = settingsView(state);
  else body = queryView(state);
  return `<section class="content ${state.page}">${body}</section>`;
}

export function memoryForm(state, row) {
  const hints = row?.retrieval || {};
  return `<form id="write" data-id="${esc(row?.id)}">
    <div class="form-body">
      <label>记忆正文<textarea autofocus name="text" rows="5" maxlength="${row ? 3500 : 100000}" placeholder="记录一个事实、偏好或决定…" required>${esc(row?.text)}</textarea></label>
      ${
        row
          ? ''
          : `<div class="fields"><label>记忆类型<select name="factType">${options(
              Object.entries(types).map(([id, [name]]) => [id, name]),
              'world',
            )}</select></label>
      <label>写入方式<select name="mode">${options([['verbatim', '原文保存'], ['chunks', '自动分块'], ...(state.data.features.llm ? fields.slice(2, 4) : [])], 'verbatim')}</select></label></div>
      <label id="entity-field">关联实体<input name="entities" placeholder="例如 KOOK, Hindsight"></label>
      <label>设备范围<select name="deviceScope"><option value="auto">自动判断</option><option value="shared">跨设备共享</option><option value="device">仅本机上下文</option></select></label>
      <small>网页中的本机指运行服务的设备。此设置只控制检索，持有库权限的设备仍可查看原文。</small>`
      }
      <label>私有标签 <small>仅密文可见，逗号分隔</small><input name="privateTags" value="${esc(row?.privateTags?.join(', '))}" placeholder="#project/银杉, #topic/检索"></label>
      <label>公开标签 <small>在 KOOK 频道明文显示</small><input name="tags" value="${esc(row?.tags?.join(', '))}" placeholder="#fact"></label>
      <details class="validity" ${hints.stateKey || hints.validFrom || hints.validUntil || hints.status ? 'open' : ''}>
        <summary>事实时效与替换关系</summary>
        <div class="time-form">
          <label>状态标识<input name="stateKey" maxlength="96" value="${esc(hints.stateKey)}" placeholder="例如 atlas/database"></label>
          <small>同库同标识的最新生效值用于当前回答。请用原文保存，普通事件可留空。</small>
          <label>生效时间<input name="validFrom" value="${esc(hints.validFrom)}" placeholder="2026-12-01T09:00:00+08:00"></label>
          <label>失效时间<input name="validUntil" value="${esc(hints.validUntil)}" placeholder="可选，带时区的 ISO 时间"></label>
          <label>手动状态<select name="status">${options(
            [
              ['', '按时间判断'],
              ['ended', '已终止'],
              ['superseded', '已替换'],
            ],
            hints.status,
          )}</select></label>
        </div>
      </details>
      <small>${state.data.demo ? '操作只影响本次演示。' : '保存至 ' + esc(state.data.bank) + '，请勿写入密钥。'}</small>
    </div>${formFooter(row ? '保存修改' : '写入记忆', 'check')}
  </form>`;
}

export function detail(row, state) {
  const data = state.data;
  const links = new Map(
    data.memories.flatMap((m) => [
      [m.id, m],
      [m.msgId, m],
    ]),
  );
  const relations = {
    temporal: '时间',
    semantic: '语义',
    entity: '共享实体',
    causes: '引发',
    caused_by: '源自',
    enables: '促成',
    prevents: '阻止',
  };
  const sources = new Map();
  function associate(id, reason) {
    const related = links.get(String(id));
    if (!related || related === row) return;
    if (!sources.has(related)) sources.set(related, new Set());
    sources.get(related).add(reason);
  }
  for (const id of row.sourceMemoryIds || []) associate(id, '原始证据');
  for (const l of row.links) associate(l.target, relations[l.type] || l.type);
  for (const m of data.memories) {
    if (m.sourceMemoryIds?.includes(row.id)) associate(m, '引用此记忆');
    for (const link of m.links)
      if (link.target === row.id || link.target === row.msgId) {
        associate(m, '入链 · ' + (relations[link.type] || link.type));
      }
  }
  const info = [
    ['写入时间', time(row.ts, true)],
    ['来源设备', row.device?.source],
    ['使用范围', row.device && (row.device.scope === 'device' ? '设备相关 · 请核实当前工作区' : '共享')],
    ['发生时间', row.occurredStart && time(row.occurredStart, true)],
    ['提及时间', row.mentionedAt && time(row.mentionedAt, true)],
    ['编辑时间', row.editedAt && time(row.editedAt, true)],
    ['状态标识', row.retrieval?.stateKey],
    ['生效时间', row.retrieval?.validFrom && time(row.retrieval.validFrom, true)],
    ['失效时间', row.retrieval?.validUntil && time(row.retrieval.validUntil, true)],
    [
      '观察来源',
      {
        manual: '直接记录',
        derived: '原始事实',
        reviewed: '人工核实',
        linked: '人工关联来源',
        unknown: '缺少证据 ID',
      }[row.origin],
    ],
    ['关键词', row.retrieval?.keywords?.join('、')],
    ['上下文', row.context],
    ['文档 ID', row.documentId],
    ['分片', row.splitTotal && row.splitIndex + 1 + ' / ' + row.splitTotal],
    ['分块', row.chunkTotal && row.chunkIndex + 1 + ' / ' + row.chunkTotal],
    ['记忆 ID', row.id],
  ];
  return `<div class="form-body details">
    <div class="meta">${typeLabel(row)}${stateBadge(row)}<time>${time(row.ts, true)}</time></div>
    <div class="prose">${esc(row.text)}</div><div class="chips">${tags(row)}</div>
    <div class="toolbar">${button('locate', 'waypoints', '图谱定位', 'secondary', row.id)}
      ${button('copy', 'copy', '复制原文', 'icon-btn', row.id)}
      ${data.readOnly ? '' : button('edit', 'pencil', '编辑', 'secondary', row.id) + button('delete', 'trash', '删除', 'icon-btn danger', row.id)}</div>
    ${!data.readOnly && (row.state === 'unverified' || row.origin === 'reviewed') ? button('review', 'check', row.origin === 'reviewed' ? '撤销核实' : '人工核实此观察', 'secondary', row.id) : ''}
    ${!data.readOnly ? evidencePanel(row) : ''}
    ${
      row.entities.length
        ? `<h3>关联实体</h3><div class="chips">${entitiesOf(row)
            .map((name) => button('entity', 'box', name, 'chip', name))
            .join('')}</div>`
        : ''
    }
    <dl>${info
      .filter(([, value]) => value)
      .map(([key, value]) => `<dt>${key}</dt><dd>${esc(value)}</dd>`)
      .join('')}</dl>
    ${sources.size ? `<h3>关联记忆 · ${sources.size}</h3>${[...sources].map(([m, labels]) => memoryRow(m, '<small>' + esc([...labels].join(' · ')) + '</small>', true)).join('')}` : ''}
  </div>`;
}
export { formFooter };
