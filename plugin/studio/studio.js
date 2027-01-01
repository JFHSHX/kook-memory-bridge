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
  matches,
  time,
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
document.documentElement.dataset.theme = state.theme;

function showLogin(message = '') {
  token = '';
  session++;
  graph?.destroy();
  graph = null;
  closeDialog();
  trail = [];
  state.data = state.answer = state.ask = state.preview = null;
  $('#notifications').replaceChildren();
  $('#app').innerHTML = `<section class="gate"><form id="login" class="panel">
    ${brand}<h2>连接记忆库</h2><label>HTTP 访问令牌<input name="token" autofocus type="password" required autocomplete="off" placeholder="KOOK_HTTP_TOKEN"></label>
    ${message ? `<small class="problem">${esc(message)}</small>` : '<small>令牌仅用于当前页面的请求。</small>'}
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
  Object.assign(state, { query: '', type: 'all', sort: 'desc', limit: 40 });
}
function render() {
  graph?.destroy();
  graph = null;
  if (!state.data) return;
  closeDialog();
  trail = [];
  state.page = Object.hasOwn(pages, location.hash.slice(1)) ? location.hash.slice(1) : 'graph';
  document.title = pages[state.page][0] + ' · KOOK Memory';
  $('#app').innerHTML = shell(state);
  $('main').innerHTML = pageView(state);
  if (state.page === 'graph') graph = mountGraph(state, inspect);
}
async function load(bank = state.data?.bank) {
  const seq = ++loading;
  const data = await api('workspace' + (bank ? '?bank=' + encodeURIComponent(bank) : ''));
  if (seq !== loading) return;
  if (state.data?.bank !== data.bank) {
    resetList();
    state.pin = null;
    state.filters = defaultFilters();
  }
  data.authenticated = Boolean(token);
  state.data = data;
  state.answer = state.ask = null;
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
  state.ask = state.answer = null;
  render();
});

function search(query = '') {
  const q = query.trim();
  const rows = state.data.memories.filter((m) => matches(m, q));
  const subjects =
    q &&
    directory(rows, 'entity')
      .filter((e) => e.value.toLowerCase().includes(q.toLowerCase()))
      .slice(0, 6);
  $('#search-results').innerHTML =
    `${subjects.length ? `<div class="chips">${subjects.map((e) => button('entity', 'box', e.value, 'chip', e.value)).join('')}</div>` : ''}
    <small>${q ? '匹配 ' + rows.length + ' 条记忆' : '最近记忆'}</small>
    ${rows
      .slice(0, 8)
      .map((row) => memoryRow(row, '', true))
      .join('')}
    ${rows.length > 8 ? button('all-results', 'arrow-right', '查看全部结果', 'secondary', query) : ''}
    ${!rows.length ? '<p>试试其他项目名或标签。</p>' : ''}`;
}
function inspect(type, value, back = false) {
  if (!back) trail.push({ type, value });
  const d = state.data;
  const title = { memory: '记忆详情', entity: '实体详情', tag: '标签详情', model: '心智模型' };
  let html;
  if (type === 'memory') {
    const row = d.memories.find((m) => m.id === value);
    if (!row) return notice('未找到本地记录，请刷新索引视图。', true);
    html = detail(row, state);
  } else if (type === 'model') {
    const m = d.models.find((m) => m.modelId === value);
    const basedOn = d.memories.filter((row) => m.basedOn.includes(row.id));
    html = `<div class="form-body details">
      <h2>${esc(m.name)}</h2><p class="muted">${esc(m.question)}</p>
      <div class="prose">${esc(m.text)}</div><small>最近刷新　${time(m.lastRefreshedAt, true)}</small>
      ${d.features.llm ? button('refresh-model', 'refresh-cw', '刷新模型', 'secondary', value) : '<small>配置语言模型后可刷新摘要。</small>'}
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
    <form id="new-bank"><label>新建记忆库<input name="name" maxlength="64" required placeholder="输入名称"></label><button class="secondary">创建</button></form>
    <small>创建后会在当前 KOOK 频道保存一条加密配置。</small>
  </section>`,
  );
}
function confirmAction(title, desc, action, caption, value = '') {
  dialog(
    title,
    `<div class="form-body"><p class="prose">${esc(desc)}</p></div>
    <div class="actions"><button class="secondary" data-action="close">取消</button>
    <button class="${action === 'forget' ? 'destructive' : 'primary'}" data-action="${action}" data-value="${esc(value)}">${caption}</button></div>`,
  );
}

async function runAction(name, el, value) {
  const d = state.data;
  switch (name) {
    case 'connect':
      return connect();
    case 'close':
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
    case 'more':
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
      search();
      break;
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
      inspect(name, value);
      break;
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
    case 'delete': {
      const text = d.memories.find((m) => m.id === value).text;
      confirmAction(
        '删除这条记忆？',
        '将从当前频道和本地索引中删除，删除后无法撤销。\n\n' + text.slice(0, 180),
        'forget',
        '确认删除',
        value,
      );
      break;
    }
    case 'forget':
      return commit('tools/kook_forget', { id: value }, '已删除记忆');
    case 'new-model':
      dialog(
        '新建心智模型',
        `<form id="new-model"><div class="form-body">
        <label>模型名称<input name="name" required autofocus maxlength="64" placeholder="例如 沟通偏好"></label>
        <label>持续关注的问题<textarea name="sourceQuery" rows="4" required placeholder="我在工作中有哪些沟通习惯？"></textarea></label>
        <small>创建后可通过刷新模型生成摘要。刷新需要可用的语言模型。</small>
      </div>${formFooter('创建模型')}</form>`,
      );
      break;
    case 'refresh-model':
      return commit('tools/kook_mental_model', { action: 'refresh', modelId: value }, '模型刷新完成');
    case 'preview': {
      const result = await api('rebuild', { dryRun: true }, { acceptFailure: true });
      state.preview = { ...result, at: Date.now() };
      if (state.page === 'sync') render();
      else notice(result.ok ? '预检完成，请前往数据同步查看。' : result.error, !result.ok);
      break;
    }
    case 'rebuild':
      confirmAction(
        '重建全部本地索引？',
        `将重新扫描全部频道，并原子替换本地索引。最近预检可导入 ${state.preview.imported} 行。`,
        'apply-rebuild',
        '确认重建',
      );
      break;
    case 'apply-rebuild':
      return commit('rebuild', { dryRun: false }, '本地索引已重建');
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
        { name: fields.name.trim(), sourceQuery: fields.sourceQuery.trim() },
        '已创建心智模型',
      );
    case 'write': {
      const id = form.dataset.id;
      const saved = d.memories.find((m) => m.id === id);
      const body = { text: fields.text.trim(), privateTags: splitFields(fields.privateTags) };
      if (!body.text) throw new Error('请填写正文。');
      if (id || fields.tags.trim()) body.tags = splitFields(fields.tags);
      if (id) {
        if (fields.text === saved.text) delete body.text;
        return commit('tools/kook_edit', { ...body, id }, '已更新记忆');
      }
      if (fields.mode === 'verbatim' || fields.mode === 'chunks') body.entities = splitFields(fields.entities);
      return commit('retain', { ...body, mode: fields.mode, factType: fields.factType }, '已写入');
    }
    case 'ask': {
      const reflect = state.page === 'reflect';
      const query = fields.query.trim();
      if (!query) throw new Error('请输入问题。');
      const related = fields.mode === 'related';
      const payload = reflect
        ? { question: query }
        : { query, relevantOnly: related, explain: related, limit: Number(fields.limit) };
      state.ask = fields;
      const results = $('#answers');
      results.innerHTML = '<div class="pending">正在检索记忆…</div>';
      try {
        const result = await api(reflect ? 'reflect' : 'recall', { bank: d.bank, ...payload });
        if (!results.isConnected) return;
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
  if (target.id === 'find') search(target.value);
  if (target.id === 'query') {
    state.query = target.value;
    state.limit = 40;
    $('#results').innerHTML = resultsView(state);
  }
});
document.addEventListener('change', ({ target }) => {
  if (target.name === 'mode' && target.form?.id === 'write') {
    $('#entity-field').hidden = !['verbatim', 'chunks'].includes(target.value);
  }
  if (target.id === 'type' || target.id === 'sort') {
    state[target.id] = target.value;
    state.limit = 40;
    $('#results').innerHTML = resultsView(state);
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
