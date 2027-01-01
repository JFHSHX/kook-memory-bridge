import {
  $,
  button,
  empty,
  entitiesOf,
  esc,
  formatTag,
  icon,
  num,
  options,
  tagsOf,
  typeOf,
  types,
} from './ui.js';

const colors = ['#a082ff', '#53acff', '#39d8b3', '#ffac60', '#f777aa', '#8490ac'];
const day = 86400000;
const generic = new Set(['#fact', '#exp', '#opinion', '#observation', '#auto-capture']);
const maxRecords = 650;
const maxConcepts = 170;
const clamp = (x, min, max) => Math.max(min, Math.min(max, x));
const norm = (value) => value.normalize('NFKC').trim().toLowerCase();

function buildNetwork(records, temporal) {
  const rows = records.slice(0, maxRecords);
  const concepts = new Map();
  const memories = rows.map((row, i) => {
    const node = { row, i, label: row.text, subjects: [], adjacent: new Set() };
    const attach = (type, value) => {
      const key = type + norm(value);
      if (!concepts.has(key)) {
        const label = type === 'tag' ? formatTag(value).slice(1).replace(/-/g, ' ') : value;
        concepts.set(key, { type, value, label, members: [], adjacent: new Set() });
      }
      const item = concepts.get(key);
      if (node.subjects.includes(item)) return;
      node.subjects.push(item);
      item.members.push(node);
    };
    for (const name of entitiesOf(row)) attach('entity', name);
    for (const tag of tagsOf(row)) if (!generic.has(tag)) attach('tag', tag);
    return node;
  });
  const all = [...concepts.values()].sort((a, b) => b.members.length - a.members.length);
  // Prefer explicit project boundaries, then frequent entities covering distinct sets of memories.
  const candidates = all.filter((item) => item.members.length >= 2);
  const groups = [];
  const unassigned = new Set(memories);
  const priority = (item) => (item.value.startsWith('#project/') ? 3 : item.type === 'entity' ? 1 : 0.28);
  for (let i = 0; i < 5; i++) {
    let best,
      score = 0;
    for (const item of candidates) {
      const uncovered = item.members.filter((m) => unassigned.has(m)).length;
      if (uncovered < 2 || uncovered * priority(item) <= score) continue;
      best = item;
      score = uncovered * priority(item);
    }
    if (!best) break;
    best.hub = true;
    best.group = i;
    groups.push(best.label);
    for (const m of best.members) if (unassigned.delete(m)) m.group = i;
  }
  const subjects = all.filter(
    (item) =>
      item.hub ||
      ((item.type === 'entity' || item.members.length > 1) &&
        item.members.length < Math.max(8, rows.length * 0.65)),
  );
  const shown = subjects.sort((a, b) => Number(!!b.hub) - Number(!!a.hub)).slice(0, maxConcepts);
  const nodes = [...memories, ...shown];
  const edges = [];
  const byId = new Map(
    memories.flatMap((m) => [
      [m.row.id, m],
      [m.row.msgId, m],
    ]),
  );
  function link(a, b, category) {
    if (!b || a === b || a.adjacent.has(b)) return;
    a.adjacent.add(b);
    b.adjacent.add(a);
    edges.push({ a, b, category });
  }
  for (const subject of shown) for (const m of subject.members) link(m, subject, 'subject');
  for (const m of memories) {
    for (const id of m.row.sourceMemoryIds || []) link(m, byId.get(String(id)), 'evidence');
    for (const l of m.row.links || []) {
      if (l.type !== 'temporal' || temporal) link(m, byId.get(String(l.target)), l.type);
    }
  }
  // Propagate group colors through real edges. Isolated records remain visible without inferred links.
  for (let pass = 0; pass < 4; pass++) {
    const updates = new Map();
    for (const n of nodes)
      if (n.group == null) {
        const votes = Array(groups.length).fill(0);
        for (const other of n.adjacent) if (other.group != null) votes[other.group]++;
        if (votes.some(Boolean)) updates.set(n, votes.indexOf(Math.max(...votes)));
      }
    for (const [n, group] of updates) n.group = group;
    if (!updates.size) break;
  }
  for (const n of nodes) {
    if (n.group == null) n.group = groups.length;
    n.color = colors[n.group];
    n.r = n.hub
      ? 10 + Math.min(5, n.members.length / 10)
      : n.members
        ? clamp(2.1 + Math.sqrt(n.members.length) * 2.1, 4, 11)
        : clamp(1.75 + n.adjacent.size * 0.43, 2.3, 5.4);
  }
  if (nodes.some((n) => n.group === groups.length)) groups.push(groups.length ? '其他' : '记忆');
  return { nodes, edges, groups, shown: rows.length, capped: subjects.length > maxConcepts };
}

// A seeded initial layout makes a return to the same bank predictable. Soft collisions
// keep unrelated labels apart without passing any memory text to an external renderer.
function layout(nodes, groups, width, height) {
  let seed = 719;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  const small = width < 600;
  const positions = [
    [[0.5, 0.5]],
    [
      [0.32, 0.36],
      [0.68, 0.64],
    ],
    [
      [0.48, 0.32],
      [0.26, 0.68],
      [0.74, 0.64],
    ],
    [
      [0.34, 0.35],
      [0.68, 0.29],
      [0.72, 0.72],
      [0.28, 0.69],
    ],
    [
      [0.493, 0.453],
      [0.24, 0.268],
      [0.775, 0.288],
      [0.728, 0.719],
      [0.253, 0.713],
    ],
    [
      [0.49, 0.36],
      [0.215, 0.276],
      [0.784, 0.276],
      [0.776, 0.72],
      [0.222, 0.73],
      [0.485, 0.783],
    ],
  ][groups.length - 1];
  if (!positions) return;
  const scale = Math.min(width / 1050, height / 720);
  const spread = groups.length <= 2 ? 1.6 : 1;
  const sx = (spread * width) / 1050;
  const sy = (spread * height) / 710;
  const point = (n, x, y) => {
    n.tx = n.x = x;
    n.ty = n.y = y;
  };
  for (let k = 0; k < groups.length; k++) {
    const [u, v] = positions[k];
    const cx = u * width;
    const cy = v * height;
    const subset = nodes.filter((n) => n.group === k);
    const hub = subset.find((n) => n.hub);
    if (hub) point(hub, cx, cy);
    const objects = subset.filter((n) => n.members && !n.hub);
    objects.forEach((n, i) => {
      const angle = (i / objects.length) * Math.PI * 2 + k * 1.1 + 0.48 + random() * 0.25;
      const r = objects.length > 15 ? 40 + 127 * Math.sqrt(random()) : 86 + random() * 60;
      point(n, cx + Math.cos(angle) * r * sx * 1.18, cy + Math.sin(angle) * r * sy);
    });
    for (const n of subset.filter((item) => item.row)) {
      const parent = n.subjects.find((s) => s.group === k && s.x != null && !s.hub && s.members.length < 20);
      const angle = random() * Math.PI * 2;
      const r = parent ? 23 + random() * 82 : Math.sqrt(random()) * 170;
      point(
        n,
        (parent?.x ?? cx) + Math.cos(angle) * r * sx * 1.25,
        (parent?.y ?? cy) + Math.sin(angle) * r * sy,
      );
    }
  }
  const minDist = Math.min(1.3, Math.max(0.55, scale)) * clamp(1.18 - nodes.length / 1250, 0.56, 1.15);
  for (let i = 0; i < 45; i++) {
    const cells = new Map();
    for (const n of nodes) {
      if (i < 24) {
        n.x += (n.tx - n.x) * 0.08;
        n.y += (n.ty - n.y) * 0.08;
      }
      const gx = Math.floor(n.x / 65);
      const gy = Math.floor(n.y / 65);
      for (let x = gx - 1; x <= gx + 1; x++)
        for (let y = gy - 1; y <= gy + 1; y++) {
          for (const other of cells.get(x + ':' + y) || []) {
            const dx = n.x - other.x || 0.01;
            const dy = n.y - other.y || 0.01;
            const gap =
              (n.r + other.r + (n.members && other.members ? 40 : n.members || other.members ? 21 : 14)) *
              minDist;
            const d2 = dx * dx + dy * dy;
            if (d2 >= gap * gap) continue;
            const f = (gap / Math.sqrt(d2) - 1) * 0.5;
            if (!n.hub) {
              n.x += dx * f;
              n.y += dy * f;
            }
            if (!other.hub) {
              other.x -= dx * f;
              other.y -= dy * f;
            }
          }
        }
      const margin = small ? 16 : 37;
      n.x = clamp(n.x, margin, width - margin);
      n.y = clamp(n.y, 12, height - 14);
      const key = gx + ':' + gy;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(n);
    }
  }
}

export function graphView(state) {
  const { filters: f } = state;
  const choices = [['all', '全部类型'], ...Object.entries(types).map(([id, [name]]) => [id, name])];
  return `<section class="graph-wrap">
    <canvas id="map" aria-label="记忆图谱。拖动平移，滚轮缩放，点击节点查看关联。可从记忆列表和实体与标签页访问原文。"></canvas>
    <div class="graph-tools">
      <label class="control">${icon('layers', 16)}<select aria-label="记忆类型" id="graphType">${options(choices, f.type)}</select>${icon('chevron-down', 14)}</label>
      <label class="control">${icon('calendar-days', 16)}<select aria-label="图谱日期" id="graphDays">${options(
        [
          [0, '全部时间'],
          [7, '近 7 天'],
          [30, '近 30 天'],
          [90, '近 90 天'],
        ],
        f.days,
      )}</select>${icon('chevron-down', 14)}</label>
      ${button('graph-options', 'sliders-horizontal', '图谱显示', 'icon-btn surface')}
    </div>
    <div class="graph-corner">${button('expand', 'maximize', '专注模式', 'icon-btn surface')}</div>
    <div class="map-options surface" hidden>
      <strong>图谱显示</strong>
      ${[
        ['labels', '实体与标签名称'],
        ['temporal', '时间关联'],
        ['glow', '节点光晕'],
      ]
        .map(
          ([key, label]) =>
            `<label>${label}<input type="checkbox" class="switch" data-setting="${key}" ${f[key] ? 'checked' : ''}></label>`,
        )
        .join('')}
      <p>节点越大，共享的记忆或关系越多。颜色按主要项目、实体或标签分组。</p>
    </div>
    <div class="legend"></div>
    <div class="zoom surface">
      ${button('minus', 'minus', '缩小')}<button data-action="zoom-reset" id="scale" title="重置缩放">100%</button>${button('plus', 'plus', '放大')}
      <i></i>${button('fit', 'scan', '适应画布')}
    </div>
    <div class="graph-hint"></div>
    <div class="graph-pin surface" hidden></div>
    <div class="tooltip surface" hidden></div>
    <div id="map-empty"></div>
  </section>`;
}

export function mountGraph(state, open) {
  const canvas = $('#map');
  const ctx = canvas.getContext('2d');
  const { data, filters } = state;
  const rows = data.memories.filter(
    (row) =>
      (filters.type === 'all' || typeOf(row) === filters.type) &&
      (!filters.days || row.ts >= Date.now() - filters.days * day),
  );
  const pinned = rows.find((row) => row.id === state.pin);
  if (pinned && rows.length > maxRecords) {
    const ids = new Set([pinned.id, ...(pinned.sourceMemoryIds || []), ...pinned.links.map((l) => l.target)]);
    for (const row of rows)
      if (row.sourceMemoryIds?.includes(pinned.id) || row.links.some((l) => l.target === pinned.id))
        ids.add(row.id);
    rows.sort(
      (a, b) => Number(b === pinned) - Number(a === pinned) || Number(ids.has(b.id)) - Number(ids.has(a.id)),
    );
  }
  const { nodes, edges, groups, shown, capped } = buildNetwork(rows, filters.temporal);
  const pin = pinned && nodes.find((n) => n.row === pinned);
  if (pin) {
    const info = $('.graph-pin');
    info.hidden = false;
    info.innerHTML = `${icon('waypoints', 17)}<button data-action="memory" data-value="${esc(pinned.id)}">${esc(pinned.text.slice(0, 100))}</button>${button('unpin', 'x', '取消定位')}`;
  }
  const muted = new Set();
  const tooltip = $('.tooltip');
  let width,
    height,
    ratio,
    base,
    dx = 0,
    dy = 0,
    scale = 1;
  let hovered,
    selected,
    drag,
    pinch,
    frame,
    labels = [];
  const fingers = new Map();
  const visible = (n) => !muted.has(n.group);
  function stats() {
    const count = nodes.filter(visible).length;
    const edgesCount = edges.filter((e) => visible(e.a) && visible(e.b)).length;
    $('#map-stats').innerHTML =
      `<span>${num(count)} 个节点</span><b>·</b><span>${num(edgesCount)} 条关联</span>`;
  }
  stats();
  if (!nodes.length) {
    $('#map-empty').innerHTML = data.memories.length
      ? empty(
          'funnel',
          '没有符合条件的记忆',
          '试试调整记忆类型或时间范围。',
          button('reset-graph', 'rotate-ccw', '清除筛选', 'secondary'),
        )
      : empty(
          'waypoints',
          data.index.error ? '索引暂不可用' : '开始构建记忆图谱',
          data.index.error || '添加一条带有实体的记忆，或从 KOOK 频道恢复已有记录。',
          button('goto', 'cloud-sync', '数据同步', 'secondary', 'sync'),
        );
    $('.zoom').hidden = true;
    return { destroy() {}, action() {} };
  }
  $('.legend').innerHTML = groups
    .map(
      (name, index) =>
        `<button data-action="group" data-value="${index}" title="显示或隐藏 ${esc(name)}" aria-pressed="true"><i style="--dot:${colors[index]}"></i><span>${esc(name)}</span></button>`,
    )
    .join('');
  $('.graph-hint').textContent = [
    shown < rows.length && `绘制 ${shown} / ${num(rows.length)} 条记忆`,
    capped && `展示前 ${maxConcepts} 个实体与标签`,
  ]
    .filter(Boolean)
    .join(' · ');
  const project = (n) => [
    width / 2 + dx + (n.x - width / 2) * scale,
    height / 2 + dy + (n.y - base / 2) * scale,
  ];
  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  function draw() {
    frame = null;
    const light = document.documentElement.dataset.theme === 'light';
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const focus = hovered || selected || pin;
    const density = clamp(1.2 - nodes.length / 1450, 0.74, 1.05);
    const size = Math.pow(scale, 0.55) * clamp(width / 930, 0.7, 1.16) * density;
    const active = (n) => !focus || n === focus || focus.adjacent.has(n);
    for (const n of nodes) {
      [n.sx, n.sy] = project(n);
      n.radius = n.r * size;
      if (n.hub && visible(n) && filters.glow) {
        const glow = ctx.createRadialGradient(n.sx, n.sy, 2, n.sx, n.sy, 230 * size);
        glow.addColorStop(0, n.color + (light ? '26' : '1b'));
        glow.addColorStop(1, n.color + '00');
        ctx.fillStyle = glow;
        ctx.fillRect(n.sx - 230 * size, n.sy - 230 * size, 460 * size, 460 * size);
      }
    }
    for (const [i, edge] of edges.entries()) {
      const { a, b, category } = edge;
      if (!visible(a) || !visible(b)) continue;
      const hot = focus && (focus === a || focus === b);
      const cross = a.group !== b.group;
      const strength = cross ? 0.29 : category === 'subject' ? 0.47 : 0.31;
      ctx.globalAlpha = focus ? (hot ? 0.95 : 0.065) : strength * (nodes.length > 400 ? 0.54 : 1);
      ctx.lineWidth = hot ? 1.8 : category === 'subject' ? 1.05 : 0.85;
      ctx.strokeStyle = hot ? focus.color : cross ? (light ? '#646e9a' : '#abb3d6') : a.color;
      const arc = ((i % 7) - 3) * 0.026;
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.quadraticCurveTo(
        (a.sx + b.sx) / 2 + (b.sy - a.sy) * arc,
        (a.sy + b.sy) / 2 - (b.sx - a.sx) * arc,
        b.sx,
        b.sy,
      );
      ctx.stroke();
    }
    const dot = (n, r, fill) => {
      ctx.beginPath();
      ctx.arc(n.sx, n.sy, r, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
    };
    for (const n of nodes) {
      if (!visible(n)) continue;
      const r = n.radius;
      const hot = n === focus;
      ctx.globalAlpha = active(n) ? 1 : 0.18;
      if (n.hub || hot) {
        dot(n, r + 8, n.color + '29');
        ctx.strokeStyle = n.color + '99';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      if (filters.glow && active(n)) {
        ctx.shadowColor = n.color;
        ctx.shadowBlur = (light ? 0.6 : 1) * (n.hub ? 20 : n.members ? 11 : 6) * ratio;
      }
      dot(n, r, n.color);
      ctx.shadowBlur = 0;
      if (n.members?.length > 1 || hot) {
        ctx.strokeStyle = '#ffffffa6';
        ctx.lineWidth = n.hub ? 1.5 : 0.9;
        ctx.stroke();
        if (n.hub || hot) dot(n, r * 0.4, '#ffffffdc');
      }
    }
    labels = [];
    const order = nodes
      .filter((n) => visible(n) && n.members && filters.labels && active(n))
      .sort((a, b) => Number(!!b.hub) - Number(!!a.hub) || b.members.length - a.members.length);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const n of order) {
      if (!n.hub && n.members.length < 2 && scale < 1.4) continue;
      if (!n.hub && labels.length > (width < 560 ? 8 : 23) * scale) break;
      const label = n.label.length > 22 ? n.label.slice(0, 21) + '…' : n.label;
      const font = (n.hub ? 16 : 13) * clamp(width / 900, 0.84, 1.05);
      ctx.font = `${n.hub ? 650 : 500} ${font}px Inter, system-ui, sans-serif`;
      const w = ctx.measureText(label).width;
      const x = clamp(n.sx, w / 2 + 6, width - w / 2 - 6);
      if (Math.abs(x - n.sx) > w / 2) continue;
      const y = n.sy + n.radius + (n.hub ? 24 : 15);
      if (labels.some((l) => Math.abs(l.x - x) < (l.w + w) / 2 + 14 && Math.abs(l.y - y) < 24)) continue;
      if (
        !n.hub &&
        order.some((o) => o !== n && Math.abs(o.sx - x) < w / 2 + 4 && Math.abs(o.sy - y) < o.radius + 6)
      )
        continue;
      labels.push({ x, y, w, n });
      ctx.globalAlpha = 1;
      ctx.lineWidth = 4;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = light ? '#f7f8fc' : '#101118';
      ctx.strokeText(label, x, y);
      ctx.fillStyle = light ? '#252b41' : n.hub ? '#ffffff' : '#d8dce9';
      ctx.fillText(label, x, y);
    }
    ctx.globalAlpha = 1;
  }
  function resize() {
    ratio = Math.min(window.devicePixelRatio, 2);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    base = Math.max(100, height - (width < 630 ? 188 : 150));
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    layout(nodes, groups, width, base);
    if (pin) {
      dx = (width / 2 - pin.x) * scale;
      dy = (base / 2 - pin.y) * scale;
    }
    schedule();
  }
  function zoom(to, x = width / 2, y = height / 2) {
    const next = clamp(to, 0.35, 4);
    dx = x - width / 2 - ((x - width / 2 - dx) * next) / scale;
    dy = y - height / 2 - ((y - height / 2 - dy) * next) / scale;
    scale = next;
    $('#scale').textContent = Math.round(scale * 100) + '%';
    schedule();
  }
  function pick(x, y) {
    const label = labels.find((l) => Math.abs(l.x - x) < l.w / 2 && Math.abs(l.y - y) < 10);
    if (label) return label.n;
    let nearest,
      distance = Infinity;
    for (const n of nodes)
      if (visible(n)) {
        const d = Math.hypot(n.sx - x, n.sy - y);
        if (d < Math.max(11, n.radius + 5) && d < distance) {
          nearest = n;
          distance = d;
        }
      }
    return nearest;
  }
  function hover(n) {
    if (hovered === n) return;
    hovered = n;
    canvas.style.cursor = n ? 'pointer' : 'grab';
    tooltip.hidden = !n;
    if (n) {
      tooltip.innerHTML = `<strong>${esc(n.label.slice(0, 100))}</strong><small>${n.row ? types[typeOf(n.row)][0] : n.members.length + ' 条记忆'} · ${n.adjacent.size} 个关联</small>`;
      tooltip.style.left = clamp(n.sx + 18, 8, width - tooltip.offsetWidth - 12) + 'px';
      tooltip.style.top = clamp(n.sy - tooltip.offsetHeight - 18, 8, height - tooltip.offsetHeight - 8) + 'px';
    }
    schedule();
  }
  canvas.onwheel = (e) => {
    e.preventDefault();
    zoom(scale * Math.exp(-e.deltaY * 0.0014), e.offsetX, e.offsetY);
  };
  const distance = () => {
    const [a, b] = fingers.values();
    return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
  };
  canvas.onpointerdown = (e) => {
    if (e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    drag = { x: e.offsetX, y: e.offsetY, dx, dy, node: pick(e.offsetX, e.offsetY) };
    if (fingers.size === 2) {
      pinch = { scale, start: distance() };
      drag = null;
    }
    hover(null);
  };
  canvas.onpointermove = (e) => {
    const x = e.offsetX,
      y = e.offsetY;
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x, y });
    if (pinch && fingers.size === 2) return zoom((pinch.scale * distance()) / pinch.start);
    if (!drag) return hover(e.pointerType === 'touch' ? null : pick(x, y));
    if (Math.hypot(x - drag.x, y - drag.y) > 4) drag.moved = true;
    if (!drag.moved) return;
    if (drag.node) {
      drag.node.x = (x - dx - width / 2) / scale + width / 2;
      drag.node.y = (y - dy - height / 2) / scale + base / 2;
    } else {
      dx = drag.dx + x - drag.x;
      dy = drag.dy + y - drag.y;
    }
    schedule();
  };
  canvas.onpointerup = canvas.onpointercancel = (e) => {
    fingers.delete(e.pointerId);
    if (drag && !drag.moved && e.type === 'pointerup') {
      selected = drag.node;
      if (selected) open(selected.row ? 'memory' : selected.type, selected.row?.id ?? selected.value);
    }
    pinch = drag = null;
    schedule();
  };
  canvas.onpointerleave = () => hover(null);
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();
  document.fonts.ready.then(schedule);
  return {
    action(name, el) {
      if (name === 'minus' || name === 'plus') zoom(scale * (name === 'plus' ? 1.2 : 1 / 1.2));
      if (name === 'fit' || name === 'zoom-reset') {
        dx = dy = 0;
        zoom(1);
        if (name === 'fit') layout(nodes, groups, width, base);
      }
      if (name === 'deselect') {
        selected = null;
        hover(null);
      }
      if (name === 'group') {
        const group = Number(el.dataset.value);
        if (muted.has(group)) muted.delete(group);
        else muted.add(group);
        el.setAttribute('aria-pressed', String(!muted.has(group)));
        stats();
      }
      schedule();
    },
    destroy() {
      observer.disconnect();
      cancelAnimationFrame(frame);
    },
  };
}
