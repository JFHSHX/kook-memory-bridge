import {
  $,
  esc,
  icon,
  button,
  empty,
  memoryRow,
  notice,
  dialog,
  closeDialog,
  splitFields,
  time,
  num,
} from './ui.js';
import {
  pages,
  brand,
  shell,
  pageView,
  resultsView,
  answerView,
  directory,
  memoryForm,
  detail,
  formFooter,
  diagnosticCounts,
} from './views.js';
import { mountGraph } from './graph.js';

const defaultFilters = () => ({ type: 'all', days: 0, temporal: false, labels: true, glow: true });
const state = {
  theme: localStorage.getItem('kook.theme') === 'light' ? 'light' : 'dark',
  collapsed: false,
  filters: defaultFilters(),
  tab: 'entity',
  query: '',
  type: 'all',
  sort: 'desc',
  limit: 40,
};
const narrow = matchMedia('(max-width: 810px)');
let token = '';
let graph;
let loading = 0;
let session = 0;
let writing = false;
let trail = [];
let inspection = 0;
let listRequest = 0;
let maintenance;
document.documentElement.dataset.theme = state.theme;

function showLogin(message = '') {
  token = '';
  session++;
  graph?.destroy();
  graph = null;
  closeDialog();
  trail = [];
  maintenance = null;
  state.data = state.answer = state.ask = state.preview = state.lastSimulation = null;
  $('#notifications').replaceChildren();
  $('#app').innerHTML = `<section class="gate"><form id="login" class="panel">
    ${brand}<h2>连接记忆库</h2><label>HTTP 访问令牌<input name="token" autofocus type="password" required autocomplete="off" placeholder="KOOK_HTTP_TOKEN"></label>
    ${message ? `<small class="problem">${esc(message)}</small>` : '<small>使用已配置的 HTTP 令牌，或读取数据目录下的 studio-admin.token。令牌只保留在当前页面。</small>'}
    <button class="primary">连接</button></form></section>`;
  $('#login input').focus();
}

async function api(path, body, { acceptFailure = false } = {}) {
  const headers = {};
  const id = session;
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch('/v1/' + path, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      redirect: 'error',
    });
  } catch {
    $('.status-light')?.classList.add('offline');
    throw new Error('无法连接本地服务，请检查服务状态后重试。');
  }
  const data = await response.json();
  if (id !== session) throw new DOMException('会话已结束', 'AbortError');
  if (response.status === 401) {
    showLogin(token ? '令牌无效，请重新输入。' : '');
    throw new DOMException('请登录', 'AbortError');
  }
  if (!response.ok || data.ok === false) {
    if (acceptFailure && response.status === 422) return data;
    throw new Error(data.error || '请求失败，请重试。');
  }
  $('.status-light')?.classList.remove('offline');
  return data;
}
const report = (e) => {
  if (e.name !== 'AbortError') notice(e.message, true);
};

function resetList() {
  listRequest++;
  Object.assign(state, { query: '', type: 'all', sort: 'desc', limit: 40, found: null });
}
function render() {
  inspection++;
  maintenance = null;
  graph?.destroy();
  graph = null;
  if (!state.data) return;
  closeDialog();
  trail = [];
  state.page = Object.hasOwn(pages, location.hash.slice(1)) ? location.hash.slice(1) : 'graph';
  document.title = pages[state.page][0] + ' · KOOK Memory';
  $('#app').innerHTML = shell(state);
  $('main').innerHTML = pageView(state);
  if (state.data.readOnly) {
    document
      .querySelectorAll('#bank-config input, #bank-config textarea, #bank-config select')
      .forEach((el) => {
        el.disabled = true;
      });
  }
  if (state.page === 'graph') graph = mountGraph(state, (...args) => inspect(...args).catch(report));
  if (['library', 'timeline'].includes(state.page) && state.query.trim()) {
    state.limit = 40;
    updateResults();
  }
}
async function load(bank = state.data?.bank) {
  const seq = ++loading;
  const data = await api('workspace?projection=graph' + (bank ? '&bank=' + encodeURIComponent(bank) : ''));
  if (seq !== loading) return;
  if (state.data?.bank !== data.bank) {
    resetList();
    state.pin = null;
    state.filters = defaultFilters();
  }
  data.authenticated = Boolean(token);
  state.found = null;
  state.limit = 40;
  state.data = data;
  state.answer = state.ask = state.lastSimulation = null;
  render();
}
async function connect() {
  try {
    await load();
  } catch (error) {
    if (error.name !== 'AbortError')
      $('#app').innerHTML = empty(
        'cloud',
        '连接失败',
        error.message,
        button('connect', 'refresh-cw', '重试', 'secondary'),
      );
  }
}
window.addEventListener('hashchange', () => {
  resetList();
  state.ask = state.answer = state.lastSimulation = null;
  render();
});

async function updateResults(append = false) {
  const ticket = ++listRequest;
  const { data, query, sort, type, page } = state;
  const result = $('#results');
  if (page === 'entities' || !query.trim()) {
    state.found = null;
    result.innerHTML = resultsView(state);
    return;
  }
  if (!append) {
    state.found = null;
    result.innerHTML = resultsView(state);
    await new Promise((resolve) => setTimeout(resolve, 140));
  }
  const valid = () => ticket === listRequest && state.data === data && result === $('#results');
  if (!valid()) return;
  try {
    const prior = append ? state.found?.ids || [] : [];
    const part = await api('workspace/page', {
      bank: data.bank,
      query,
      type,
      sort,
      offset: prior.length,
      limit: 40,
    });
    if (!valid()) return;
    state.found = { total: part.total, ids: [...prior, ...part.ids] };
    state.limit = state.found.ids.length;
    result.innerHTML = resultsView(state);
  } catch (error) {
    if (valid()) {
      result.innerHTML = empty('search', '检索失败', error.message);
      report(error);
    }
  }
}

async function search(query = '') {
  const q = query.trim();
  const field = $('#find');
  const data = state.data;
  const valid = () => field === $('#find') && field.value === query && data === state.data;
  let rows = data.memories;
  let total = rows.length;
  if (q) {
    await new Promise((resolve) => setTimeout(resolve, 140));
    if (!valid()) return;
    const page = await api('workspace/page', { bank: data.bank, query: q, limit: 8 });
    if (!valid()) return;
    rows = rows.filter((row) => page.ids.includes(row.id));
    total = page.total;
  }
  const subjects =
    q &&
    directory(rows, 'entity')
      .filter((e) => e.value.toLowerCase().includes(q.toLowerCase()))
      .slice(0, 6);
  $('#search-results').innerHTML =
    `${subjects.length ? `<div class="chips">${subjects.map((e) => button('entity', 'box', e.value, 'chip', e.value)).join('')}</div>` : ''}
    <small>${q ? '匹配 ' + total + ' 条记忆' : '最近记忆'}</small>
    ${rows
      .slice(0, 8)
      .map((row) => memoryRow(row, '', true))
      .join('')}
    ${total > 8 ? button('all-results', 'arrow-right', '查看全部结果', 'secondary', query) : ''}
    ${!rows.length ? '<p>试试其他项目名或标签。</p>' : ''}`;
}
async function inspect(type, value, back = false) {
  const ticket = ++inspection;
  const d = state.data;
  if (type === 'memory' || type === 'model') {
    const key = type === 'memory' ? 'id' : 'modelId';
    const item = (type === 'memory' ? d.memories : d.models).find((m) => m[key] === value);
    if (!item) return notice('未找到本地记录，请刷新索引视图。', true);
    const params = new URLSearchParams({ projection: 'detail', bank: d.bank, [key]: value });
    const full = await api('workspace?' + params);
    if (ticket !== inspection || d !== state.data) return;
    Object.assign(item, full[type]);
  }
  if (!back) trail.push({ type, value });
  const title = { memory: '记忆详情', entity: '实体详情', tag: '标签详情', model: '心智模型' };
  let html;
  if (type === 'memory') {
    const row = d.memories.find((m) => m.id === value);
    if (!row) return notice('未找到本地记录，请刷新索引视图。', true);
    html = detail(row, state);
  } else if (type === 'model') {
    const m = d.models.find((m) => m.modelId === value);
    const basedOn = m.basedOn.map((id) => d.memories.find((row) => row.id === id)).filter(Boolean);
    html = `<div class="form-body details">
      <h2>${esc(m.name)}</h2><p class="muted">${esc(m.question)}</p>
      <div class="prose">${esc(m.text)}</div><small>最近刷新　${time(m.lastRefreshedAt, true)}</small>
      ${m.managed ? '<small>自动摘要由「维护主题」更新。删除后，符合条件的主题可在维护时重新创建。</small>' : ''}
      ${d.readOnly ? '' : `<div class="toolbar">${m.managed
        ? ''
        : d.features.llm ? button('refresh-model', 'refresh-cw', '刷新模型', 'secondary', value) : '<small>配置语言模型后可刷新摘要。</small>'}
      ${button('delete-model', 'trash', '删除模型', 'secondary', value)}</div>`}
      <h3>引用证据 · ${basedOn.length}</h3>${basedOn.map((row) => memoryRow(row, '', true)).join('')}</div>`;
  } else {
    const item = directory(d.memories, type).find(
      (m) => m.value.normalize('NFKC').toLowerCase() === value.normalize('NFKC').toLowerCase(),
    );
    if (!item) return notice('没有匹配的记录。', true);
    html = `<div class="form-body details"><h2>${icon(type === 'entity' ? 'box' : 'hash', 22)}${esc(value)}</h2>
      <small>${item.rows.length} 条关联记忆</small>${item.rows.map((row) => memoryRow(row, '', true)).join('')}</div>`;
  }
  dialog(title[type], html, 'drawer');
  if (trail.length > 1)
    $('.dialog-header').insertAdjacentHTML('afterbegin', button('back', 'arrow-left', '返回上一级'));
}

function showBanks() {
  const d = state.data;
  dialog(
    '切换记忆库',
    `<section class="form-body bank-list">
    ${d.banks
      .map(
        (b) => `<button class="bank-option" data-action="bank" data-value="${esc(b.id)}">
      ${icon('database')}${esc(b.id)} <small>${b.count} 条</small>${b.id === d.bank ? icon('check') : ''}</button>`,
      )
      .join('')}
    ${
      d.readOnly
        ? ''
        : `<form id="new-bank"><label>新建记忆库<input name="name" maxlength="64" required placeholder="输入名称"></label><button class="secondary">创建</button></form>
    <small>创建后会在当前 KOOK 频道保存一条加密配置。</small>`
    }
  </section>`,
  );
}
function confirmAction(title, desc, action, caption, value = '') {
  const destructive = ['forget', 'apply-delete-model'].includes(action);
  dialog(
    title,
    `<div class="form-body"><p class="prose">${esc(desc)}</p></div>
    ${action === 'forget' ? '<label class="backup-choice"><input id="backup" type="checkbox" checked> 删除前保存本机加密副本</label>' : ''}
    <div class="actions"><button class="secondary" data-action="close">取消</button>
    <button class="${destructive ? 'destructive' : 'primary'}" data-action="${action}" data-value="${esc(value)}">${caption}</button></div>`,
  );
}

async function runAction(name, el, value) {
  const d = state.data;
  switch (name) {
    case 'connect':
      return connect();
    case 'close':
      inspection++;
      maintenance = null;
      return closeDialog();
    case 'back': {
      trail.pop();
      const prev = trail.at(-1);
      return inspect(prev.type, prev.value, true);
    }
    case 'menu':
      if (narrow.matches) $('.frame').classList.toggle('mobile-open');
      else $('.frame').classList.toggle('narrow', (state.collapsed = !state.collapsed));
      break;
    case 'goto':
      if (location.hash === '#' + value) render();
      else location.hash = value;
      break;
    case 'theme':
      state.theme = state.theme === 'light' ? 'dark' : 'light';
      document.documentElement.dataset.theme = state.theme;
      localStorage.setItem('kook.theme', state.theme);
      el.innerHTML = icon(state.theme === 'light' ? 'moon' : 'sun');
      graph?.action('draw');
      break;
    case 'reload':
      state.preview = null;
      await load();
      notice('已重新读取本地索引');
      break;
    case 'logout':
      showLogin();
      break;
    case 'banks':
      showBanks();
      break;
    case 'bank':
      await load(value);
      break;
    case 'expand': {
      const active = $('.frame').classList.toggle('focus');
      el.innerHTML = icon(active ? 'minimize' : 'maximize');
      el.title = active ? '退出专注模式' : '专注模式';
      break;
    }
    case 'graph-options':
      $('.map-options').hidden = !$('.map-options').hidden;
      break;
    case 'reset-graph':
      state.filters = defaultFilters();
      render();
      break;
    case 'reset-list':
      resetList();
      render();
      break;
    case 'inspect-state':
      location.hash = 'library';
      window.addEventListener(
        'hashchange',
        () => {
          state.type = value;
          render();
        },
        { once: true },
      );
      break;
    case 'more':
      if (state.found) return updateResults(true);
      state.limit += 40;
      $('#results').innerHTML = resultsView(state);
      break;
    case 'tab':
      state.tab = value;
      resetList();
      render();
      break;
    case 'search':
      dialog(
        '搜索当前记忆库',
        `<div class="form-body"><label class="input-icon">${icon('search')}<input type="search" autofocus autocomplete="off" placeholder="输入关键词、实体、标签或 ID" id="find"></label>
        <div id="search-results"></div></div>`,
        'search-dialog',
      );
      return search();
    case 'all-results':
      closeDialog();
      if (state.page !== 'library') {
        location.hash = 'library';
        window.addEventListener(
          'hashchange',
          () => {
            state.query = value;
            render();
          },
          { once: true },
        );
      } else {
        resetList();
        state.query = value;
        render();
      }
      break;
    case 'memory':
    case 'model':
    case 'tag':
    case 'entity':
      return inspect(name, value);
    case 'copy': {
      await navigator.clipboard.writeText(d.memories.find((m) => m.id === value).text);
      el.innerHTML = icon('check');
      setTimeout(() => {
        el.innerHTML = icon('copy');
      }, 1400);
      break;
    }
    case 'locate':
      state.pin = value;
      state.filters = defaultFilters();
      if (state.page === 'graph') render();
      else location.hash = 'graph';
      break;
    case 'unpin':
      state.pin = null;
      render();
      break;
    case 'add':
      dialog('新建记忆', memoryForm(state));
      break;
    case 'edit':
      dialog(
        '编辑记忆',
        memoryForm(
          state,
          d.memories.find((m) => m.id === value),
        ),
      );
      break;
    case 'evidence':
    case 'apply-evidence': {
      const [action, id, sourceId] = JSON.parse(value);
      const row = d.memories.find((r) => r.id === id);
      const source = row.evidenceCandidates?.find((f) => f.id === sourceId);
      const title = {
        link: '确认原文支持这条观察',
        dismiss: '驳回该候选修订',
        reset: '恢复全部候选',
        undo: '撤销人工关联',
      }[action];
      if (name === 'evidence')
        return confirmAction(
          title + '？',
          action === 'link'
            ? '将记录来源及修订号，允许该观察参与自动注入。来源变化后需重新核对。'
            : action === 'undo'
              ? '观察将回到待核实列表，退出自动注入。'
              : '只更新候选列表，观察仍待核实。',
          'apply-evidence',
          title,
          value,
        );
      const evidence = { action };
      if (source) evidence.sources = [{ id: source.id, revision: source.revision }];
      return commit('tools/kook_edit', { id, expectedRevision: row.revision, evidence }, '已更新来源核实状态');
    }
    case 'review': {
      const undo = d.memories.find((m) => m.id === value).origin === 'reviewed';
      return confirmAction(
        undo ? '撤销人工核实？' : '确认观察仍然准确？',
        undo
          ? '将保留原文并退出自动注入候选。'
          : '核实后此观察可参与自动注入。只在频道中更新人工标记，不会补造来源。',
        'apply-review',
        undo ? '撤销核实' : '确认准确',
        value,
      );
    }
    case 'apply-review': {
      const row = d.memories.find((m) => m.id === value);
      return commit(
        'tools/kook_edit',
        { id: value, expectedRevision: row.revision, reviewObservation: row.origin !== 'reviewed' },
        '已更新核实状态',
      );
    }
    case 'delete': {
      const text = d.memories.find((m) => m.id === value).text;
      confirmAction(
        '删除这条记忆？',
        '将从当前频道和本地索引删除。备份可离线导出，不能恢复原频道消息 ID。\n\n' + text.slice(0, 180),
        'forget',
        '确认删除',
        value,
      );
      break;
    }
    case 'forget':
      return commit(
        'tools/kook_forget',
        {
          id: value,
          backup: $('#backup').checked,
          expectedRevision: d.memories.find((m) => m.id === value).revision,
        },
        '已删除记忆',
      );
    case 'model-plan': {
      const ticket = ++inspection;
      const plan = await api('tools/kook_mental_model', { action: 'plan', bank: d.bank });
      if (ticket !== inspection || d !== state.data || state.page !== 'models') return;
      d.proposals = plan.proposals;
      const s = plan.summary;
      const labels = {
        missing: '缺少来源',
        unverified: '来源未核实',
        stale: '来源过期',
        restricted: '设备范围受限',
        newFacts: '有新事实',
        edited: '已编辑',
        inactive: '已失效',
        notGenerated: '尚未生成',
        superseded: '已被替换',
        conflict: '有冲突',
        future: '尚未生效',
        incomplete: '分块不全',
        changed: '支持事实已变化',
        insufficient: '支持事实不足',
      };
      dialog(
        '检查覆盖范围',
        `<div class="form-body details">
        <p>${s.models} 个模型中有 ${s.ready} 个可用于检索。共享范围内有 ${s.sharedFacts} 条事实和 ${s.activeObservations} 条有效观察。</p>
        <small>全库另有 ${s.unverified} 条观察待核实，${s.staleObservations} 条观察已失效。</small>
        ${plan.diagnostics ? diagnosticCounts(plan.diagnostics) : ''}
        ${plan.existing
          .map(
            (
              m,
            ) => `<div><strong>${esc(d.models.find((r) => r.modelId === m.modelId)?.name || m.modelId)}</strong>
          <p>${m.managed ? '自动摘要 · ' : ''}${m.scoped ? '按标签' : '全库'} · ${m.scopeFacts} 条候选事实 · ${m.references} 条引用</p>
          <small>${
            Object.entries(m.reasons)
              .map(([k, n]) => esc(labels[k] || k) + ' ' + n)
              .join(' · ') || '可用'
          }</small></div>`,
          )
          .join('')}
        <h3>建议关注的主题</h3>
        <small>只分析本地公开标签。至少有三份文档支持，点选后可编辑。预览不会创建或刷新模型。</small>
        ${plan.proposals.map((p, i) => button('new-model', 'plus', p.tag + ' · ' + p.facts + ' 条事实 / ' + p.documents + ' 份文档', 'secondary', i)).join('') || '<p>没有满足条件的新主题。</p>'}
      </div>`,
      );
      break;
    }
    case 'maintain-models': {
      if (d.readOnly) return;
      const ticket = ++inspection;
      const plan = await api('tools/kook_mental_model', { action: 'maintain', bank: d.bank, dryRun: true });
      if (ticket !== inspection || d !== state.data || state.page !== 'models') return;
      maintenance = plan.preview && plan.planId ? { data: d, id: plan.planId } : null;
      const actions = { create: '新增', refresh: '更新', skip: '跳过' };
      const reasons = {
        new: '新主题', changed: '支持事实已变化', current: '已是最新', insufficient: '支持事实不足',
        incomplete: '分块不全', budget: '达到本次维护上限', conflict: '已有同标识模型',
      };
      const ready = maintenance && plan.items.some(({ action }) => ['create', 'refresh'].includes(action));
      dialog(
        '维护主题',
        `<div class="form-body details">
          <p>从有效的共享事实中摘录摘要，无需语言模型。每次最多新增或更新 3 个主题。手动模型和历史观察会保留原样。</p>
          <small>自动维护调度${plan.automatic ? '已开启' : '未开启'}。</small>
          ${plan.items.length ? `<ul class="diagnostic-list">${plan.items.map(item => `<li>
            <strong>${esc(item.tag || '公开标签未知')}</strong>
            <p>${esc(actions[item.action] || item.action)} · ${esc(reasons[item.reason] || item.reason)}</p>
            <small>${num(item.facts)} 条事实 · ${num(item.documents)} 份文档</small>
          </li>`).join('')}</ul>` : '<p>当前库没有可维护的主题。</p>'}
        </div>
        <div class="actions"><button class="secondary" data-action="close">${ready ? '取消' : '关闭'}</button>
          ${ready ? '<button class="primary" data-action="apply-maintenance">确认维护</button>' : ''}</div>`,
      );
      break;
    }
    case 'apply-maintenance': {
      if (d.readOnly || maintenance?.data !== d || state.page !== 'models' || !el.closest('dialog[open]')) return;
      const expectedPlan = maintenance.id;
      maintenance = null;
      try {
        return await commit('tools/kook_mental_model', { action: 'maintain', bank: d.bank, dryRun: false, expectedPlan }, '主题维护完成');
      } catch (error) {
        closeDialog();
        throw error;
      }
    }
    case 'new-model': {
      const proposal = value ? d.proposals?.[Number(value)] : null;
      dialog(
        '新建心智模型',
        `<form id="new-model" data-id="${esc(proposal?.modelId)}"><div class="form-body">
        <label>模型名称<input name="name" required autofocus maxlength="64" value="${esc(proposal?.name)}" placeholder="例如 沟通偏好"></label>
        <label>公开标签范围<input name="scope" value="${esc(proposal?.tag)}" placeholder="逗号分隔，留空使用全库"></label>
        <label>持续关注的问题<textarea name="sourceQuery" rows="4" required placeholder="我在工作中有哪些沟通习惯？">${esc(proposal?.sourceQuery)}</textarea></label>
        <small>创建后可通过刷新模型生成摘要。刷新需要可用的语言模型。</small>
      </div>${formFooter('创建模型')}</form>`,
      );
      break;
    }
    case 'refresh-model':
      if (d.readOnly || d.models.find((model) => model.modelId === value)?.managed) return;
      return commit('tools/kook_mental_model', { action: 'refresh', modelId: value }, '模型刷新完成');
    case 'delete-model': {
      const model = d.models.find((model) => model.modelId === value);
      if (d.readOnly || !model) return;
      return confirmAction(
        '删除这个模型？',
        `将从频道和索引删除「${model.name}」及其分块。${model.managed ? '符合条件时，主题维护可重新创建摘要。' : ''}`,
        'apply-delete-model', '确认删除', value,
      );
    }
    case 'apply-delete-model':
      if (d.readOnly || !d.models.some((model) => model.modelId === value)) return;
      return commit('tools/kook_mental_model', { action: 'delete', modelId: value }, '已删除模型');
    case 'preview-recent':
    case 'preview': {
      state.preview = null;
      const result = await api(
        'rebuild',
        { dryRun: true, incremental: name === 'preview-recent' },
        { acceptFailure: true },
      );
      state.preview = { ...result, at: Date.now() };
      if (state.page === 'sync') render();
      else notice(result.ok ? '预检完成，请前往数据同步查看。' : result.error, !result.ok);
      break;
    }
    case 'rebuild':
      confirmAction(
        state.preview.syncMode === 'incremental' ? '合并近期消息？' : '重建全部本地索引？',
        state.preview.warning ||
          `将重新扫描全部频道，并原子替换本地索引。最近预检可导入 ${state.preview.imported} 行。`,
        'apply-rebuild',
        '确认重建',
      );
      break;
    case 'apply-rebuild':
      return commit(
        'rebuild',
        {
          dryRun: false,
          incremental: state.preview.syncMode === 'incremental',
          expectedPreview: state.preview.previewId,
        },
        '本地索引已重建',
      );
    default:
      graph?.action(name, el);
  }
}

async function commit(path, payload, message) {
  if (writing) throw new Error('正在保存，请稍候。');
  writing = true;
  const bank = payload.bank ?? state.data.bank;
  try {
    const result = await api(path, { bank, ...payload });
    state.preview = null;
    if (path === 'retain') {
      message = result.count ? `已写入 ${result.count} 条记忆` : '本次没有新增记忆';
      if (result.notes?.length) message += ' · ' + result.notes.join(' ');
    }
    if (result.note) message = result.note;
    if (result.backup) message += ' · 加密备份 ' + result.backup;
    closeDialog();
    notice(message, result.index_updated === false);
    try {
      await load(bank);
    } catch (error) {
      report(error);
    }
  } finally {
    writing = false;
  }
}
async function submit(form) {
  const fields = Object.fromEntries(new FormData(form));
  const d = state.data;
  switch (form.id) {
    case 'login':
      token = fields.token.trim();
      return connect();
    case 'new-bank': {
      const bank = fields.name.trim();
      if (!bank || /\s/.test(bank)) throw new Error('请输入不含空格的库名。');
      if (d.banks.some((item) => item.id === bank)) throw new Error('同名记忆库已存在。');
      return commit('tools/kook_bank', { action: 'set', bank, config: {} }, '已创建记忆库');
    }
    case 'bank-config': {
      const config = {
        ...d.config,
        ...fields,
        enableObservations: !!fields.enableObservations,
        recallPreferObservations: !!fields.recallPreferObservations,
      };
      return commit('tools/kook_bank', { action: 'set', config }, '已保存记忆库设置');
    }
    case 'new-model':
      return commit(
        'mental-models',
        {
          modelId: form.dataset.id || undefined,
          name: fields.name.trim(),
          sourceQuery: fields.sourceQuery.trim(),
          scope: splitFields(fields.scope).map((t) => (t.startsWith('#') ? t : '#' + t)),
        },
        '已创建心智模型',
      );
    case 'write': {
      const id = form.dataset.id;
      const saved = d.memories.find((m) => m.id === id);
      const body = { text: fields.text.trim(), privateTags: splitFields(fields.privateTags) };
      const validity = {};
      let modified = false;
      for (const key of ['stateKey', 'validFrom', 'validUntil', 'status']) {
        const value = fields[key].trim();
        if (value) validity[key] = value;
        if ((saved?.retrieval?.[key] || '') !== value) modified = true;
      }
      if (modified && id) body.validity = validity;
      if (!id && modified) {
        if (fields.mode !== 'verbatim') throw new Error('设置时效字段请使用原文保存。');
        body.retrieval = validity;
      }
      if (!body.text) throw new Error('请填写正文。');
      if (id || fields.tags.trim()) body.tags = splitFields(fields.tags);
      if (id) {
        if (fields.text === saved.text) delete body.text;
        return commit('tools/kook_edit', { ...body, id, expectedRevision: saved.revision }, '已更新记忆');
      }
      if (fields.mode === 'verbatim' || fields.mode === 'chunks') body.entities = splitFields(fields.entities);
      return commit(
        'retain',
        { ...body, mode: fields.mode, factType: fields.factType, deviceScope: fields.deviceScope },
        '已写入',
      );
    }
    case 'ask': {
      const reflect = state.page === 'reflect';
      const query = fields.query.trim();
      if (!query) throw new Error('请输入问题。');
      const simulateAuto = fields.mode === 'simulate';
      const related = fields.mode === 'related' || simulateAuto;
      const payload = reflect
        ? { question: query }
        : {
            query,
            relevantOnly: related,
            deviceView: fields.mode === 'devices' ? 'all' : 'here',
            explain: related,
            simulateAuto,
            limit: simulateAuto ? undefined : Number(fields.limit),
          };
      if (fields.view === 'asOf') {
        if (!fields.asOf) throw new Error('请选择回查时间');
        payload.asOf = new Date(fields.asOf).toISOString();
      } else payload.view = fields.view;
      state.ask = fields;
      const results = $('#answers');
      results.innerHTML = '<div class="pending">正在检索记忆…</div>';
      try {
        const result = await api(reflect ? 'reflect' : 'recall', { bank: d.bank, ...payload });
        if (!results.isConnected) return;
        if (simulateAuto) {
          result.repeated = !!result.preview && state.lastSimulation === result.preview;
          state.lastSimulation = result.preview;
        }
        state.answer = answerView(result, state);
        results.innerHTML = state.answer;
      } catch (error) {
        results.replaceChildren();
        throw error;
      }
    }
  }
}

async function busy(button, task) {
  if (button?.disabled) return;
  if (button) button.disabled = true;
  const timer = setTimeout(() => button?.classList.add('busy'), 180);
  try {
    await task();
  } catch (error) {
    if ($('#dialog').open && error.name !== 'AbortError') {
      let message = $('.form-error');
      if (!message) {
        message = document.createElement('div');
        message.className = 'form-error problem';
        ($('#dialog .actions') || $('#dialog')).prepend(message);
      }
      message.textContent = error.message;
    } else report(error);
  } finally {
    clearTimeout(timer);
    if (button) {
      button.disabled = false;
      button.classList.remove('busy');
    }
  }
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (e.target.closest('.nav-item')) $('.frame').classList.remove('mobile-open');
  const options = $('.map-options');
  if (options && !e.target.closest('.map-options,[data-action="graph-options"]')) options.hidden = true;
  if (el) busy(el, () => runAction(el.dataset.action, el, el.dataset.value));
  if (e.target === $('#dialog')) {
    const rect = e.target.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
      closeDialog();
  }
});
document.addEventListener('submit', (e) => {
  e.preventDefault();
  busy(e.submitter, () => submit(e.target));
});
document.addEventListener('input', ({ target }) => {
  if (target.id === 'find') search(target.value).catch(report);
  if (target.id === 'query') {
    state.query = target.value;
    state.limit = 40;
    updateResults();
  }
});
document.addEventListener('change', ({ target }) => {
  if (target.name === 'view') $('.as-of').hidden = target.value !== 'asOf';
  if (target.name === 'mode' && target.form?.id === 'ask') {
    const limit = $('#ask input[name=limit]');
    limit.disabled = target.value === 'simulate';
    if (limit.disabled) limit.value = state.data.features.limit;
  }
  if (target.name === 'mode' && target.form?.id === 'write') {
    $('#entity-field').hidden = !['verbatim', 'chunks'].includes(target.value);
  }
  if (target.id === 'type' || target.id === 'sort') {
    state[target.id] = target.value;
    state.limit = 40;
    updateResults();
  }
  if (target.id === 'graphType' || target.id === 'graphDays') {
    state.pin = null;
    if (target.id === 'graphType') state.filters.type = target.value;
    else state.filters.days = Number(target.value);
    render();
  }
  if (target.dataset.setting) {
    state.filters[target.dataset.setting] = target.checked;
    if (target.dataset.setting === 'temporal') {
      render();
      $('.map-options').hidden = false;
    } else graph.action('draw');
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#dialog').open) {
    e.preventDefault();
    return closeDialog();
  }
  if (!state.data || $('#dialog').open) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    $('#search').click();
  }
  if (e.key === 'Escape') {
    if ($('.frame.focus')) $('[data-action="expand"]').click();
    $('.frame').classList.remove('mobile-open');
    if ($('.map-options')) $('.map-options').hidden = true;
  }
});
$('#dialog').addEventListener('close', () => {
  if ($('#dialog').open) return;
  trail = [];
  graph?.action('deselect');
  $('#dialog').replaceChildren();
});
connect();
