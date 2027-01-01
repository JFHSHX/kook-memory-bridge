export const $ = (selector, root = document) => root.querySelector(selector);
export const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export const icon = (name, size = 18) =>
  `<svg class="icon" width="${size}" height="${size}" aria-hidden="true"><use href="icons.svg#${name}"/></svg>`;
export const button = (action, glyph, label, cls = 'icon-btn', value = '') =>
  `<button type="button" class="${cls}" data-action="${action}" data-value="${esc(value)}" aria-label="${esc(label)}" title="${esc(label)}">${icon(glyph)}${cls.includes('icon-btn') ? '' : esc(label)}</button>`;
export const num = (n) => Number(n).toLocaleString('zh-CN');
export const time = (stamp, full = false) => {
  if (!stamp || !Number.isFinite(new Date(stamp).valueOf())) return '—';
  const date = new Date(stamp);
  const pad = (n) => String(n).padStart(2, '0');
  const day = `${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
  return `${full ? date.getFullYear() + '/' : ''}${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
export const types = {
  world: ['事实', 'globe', 'blue'],
  experience: ['经历', 'route', 'teal'],
  opinion: ['观点', 'message-square-quote', 'orange'],
  observation: ['观察', 'eye', 'purple'],
};
export const typeOf = (row) =>
  row.kind === 'observation' ? 'observation' : Object.hasOwn(types, row.factType) ? row.factType : 'world';
export const typeLabel = (row) => {
  const [label, glyph, color] = types[typeOf(row)];
  return `<span class="kind ${color}">${icon(glyph, 14)}${label}</span>`;
};
export const options = (pairs, current) =>
  pairs
    .map(
      ([id, name]) =>
        `<option value="${esc(id)}" ${String(current) === String(id) ? 'selected' : ''}>${esc(name)}</option>`,
    )
    .join('');
export const formatTag = (tag) => tag.replace(/^#(topic|project)\//, '#');
export const tagsOf = (row) => [
  ...new Set([...(row.tags || []), ...(row.privateTags || []), ...(row.retrieval?.topics || [])]),
];
export const entityName = (entity) => (typeof entity === 'string' ? entity : entity.name || entity.canonical);
export const entitiesOf = (row) => [...new Set((row.entities || []).map(entityName).filter(Boolean))];

export function notice(message, problem = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (problem ? ' error' : '');
  el.innerHTML =
    icon(problem ? 'circle-exclamation-point' : 'circle-check') + '<span>' + esc(message) + '</span>';
  $('#notifications').append(el);
  setTimeout(() => el.remove(), problem ? 7000 : 3500);
}
export function empty(glyph, title, hint, controls = '') {
  return `<section class="empty"><span>${icon(glyph, 30)}</span><h2>${esc(title)}</h2><p>${esc(hint)}</p>${controls}</section>`;
}
export function tags(row, limit = Infinity) {
  const all = tagsOf(row);
  return (
    all
      .slice(0, limit)
      .map((tag) => {
        const hidden = !row.tags.includes(tag);
        return `<button type="button" class="chip" data-action="tag" data-value="${esc(tag)}" title="${hidden ? '私有 · ' : '公开 · '}${esc(tag)}">${hidden ? icon('lock-keyhole', 12) : ''}${esc(formatTag(tag))}</button>`;
      })
      .join('') + (all.length > limit ? `<small>+${all.length - limit}</small>` : '')
  );
}

export const stateLabels = {
  unverified: '待核实',
  stale: '证据变动',
  superseded: '已替换',
  inactive: '已失效',
  future: '未生效',
  conflict: '状态冲突',
  outside: '时点以外',
  release: '历史发布',
};
export function stateBadge(row) {
  const label =
    stateLabels[row.state] ||
    (row.origin === 'reviewed' && '人工核实') ||
    (row.origin === 'linked' && '已关联来源');
  return label ? `<span class="chip state-chip">${esc(label)}</span>` : '';
}
export function memoryRow(row, badge = '', condensed = false) {
  return `<article class="memory-row ${condensed ? 'compact' : ''}">
    <button type="button" class="row-main" data-action="memory" data-value="${esc(row.id)}">
      <span class="meta">${typeLabel(row)}${stateBadge(row)}
        ${badge}<time>${time(row.ts, !condensed)}</time></span>
      <span class="excerpt">${esc(row.text)}</span>
    </button>${condensed ? '' : `<div class="chips">${tags(row, 4)}</div>`}
  </article>`;
}
export function dialog(title, body, cls = '') {
  const host = $('#dialog');
  host.className = cls;
  host.innerHTML = `<div class="dialog-header"><h2>${esc(title)}</h2>${button('close', 'x', '关闭')}</div>${body}`;
  if (!host.open) host.showModal();
  host.scrollTop = 0;
  $('input[autofocus], textarea[autofocus]', host)?.focus();
}
export function closeDialog() {
  const host = $('#dialog');
  host.close();
  host.replaceChildren();
}
export function splitFields(value) {
  return [
    ...new Set(
      String(value || '')
        .split(/[\n,，]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}
