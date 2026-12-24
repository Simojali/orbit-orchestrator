// Visual map: machines → projects → sessions → launched/forked sessions → subagents.
// Tidy tree, rendered as HTML nodes over an SVG edge layer, with pan + zoom.
// Three layouts: 'boxes' (every project as a compact card, fitted to the screen), 'across' (default: projects side by side, sessions hanging below) and 'down'
// (projects stacked in a column, sessions branching to the right).

import { el, svg, esc, ago, shortPath, placeDots, STATUS_LABEL } from './util.js';
import { boardHref } from './live.js';
import { initials, resolveLook } from './looks.js';
import { savePref } from './prefs.js';
import { repeatPicker } from './todos.js';

const SIZE = {
  machine: { w: 260, h: 76 },
  project: { w: 256, h: 76 },
  session: { w: 248, h: 60 },
  cluster: { w: 176, h: 38 },
  subagent: { w: 248, h: 50 },
  todo: { w: 248, h: 44 },
  todoform: { w: 248, h: 90 },
};
const COVER_H = 118;
// 'boxes' layout: compact cards, as many columns as makes them largest on this screen
const BOX = { w: 184, h: 156 };
const BOX_GAP = 12;
const BOX_MIN_ZOOM = 0.72; // smaller than this is hard to read: scroll instead
const COL_GAP = 64;
const GAP = { machine: 64, project: 16, session: 10, cluster: 10, subagent: 8 };
// 'across' layout spacing
const ROW_GAP = 56;
const SIB_GAP = { project: 28, session: 16, cluster: 16, subagent: 8 };
const STACK_INDENT = 18;
const STACK_GAP = 8;
const SIDE_GAP = 34; // between a project and the to-dos beside it
const VIEWS = ['across', 'down', 'boxes'];
const ORIENT_KEY = 'orchestrator.orientation';
const DAY = 86400_000;
const STALE_DAYS = 7;

const isLive = (s) => s === 'active' || s === 'waiting';

/** Last two folders of a path, e.g. "projects/My app". */
function tailPath(p) {
  const parts = String(p || '').split(/[\\/]/).filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : shortPath(p);
}

/** What is left to do today, on the card. Clicks are handled by the node, see bindNode. */
function todoBadge(d) {
  if (!d.todo) return null;
  const { left } = d.todo;
  const label = left ? `${left} to-do${left === 1 ? '' : 's'} left today` : 'All to-dos done today';
  return el('button', { class: `n-todo${left ? '' : ' all'}`, type: 'button', title: label, 'aria-label': `${d.name}: ${label}` }, left ? `${left} to do` : 'Done');
}

/** On a box: opens the list of its sessions and agents. Clicks are handled by the node, see bindNode. */
function peekButton(d) {
  const running = d.sessions.reduce((n, s) => n + s.subagents.filter((a) => isLive(a.status)).length, 0);
  const text = `${d.sessionCount} session${d.sessionCount === 1 ? '' : 's'}${d.subagentCount ? ` · ${d.subagentCount} agent${d.subagentCount === 1 ? '' : 's'}` : ''}`;
  return el('button', { class: `n-peek${running ? ' running' : ''}`, type: 'button', 'aria-haspopup': 'dialog', title: `See the sessions and agents of ${d.name}` },
    el('span', {}, text), el('span', { class: 'n-peek-c', 'aria-hidden': 'true' }, '▾'));
}

/** The − / + button. Its clicks are handled by the node, see bindNode. */
function chevron(open, what) {
  const label = `${open ? 'Collapse' : 'Expand'} ${what}`;
  return el('button', { class: 'chev', type: 'button', 'aria-expanded': String(open), 'aria-label': label, title: label }, open ? '−' : '+');
}

/** Opens the project's idea board. A filled note means the board already has something on it. */
function boardLink(d) {
  const items = d.board?.items || 0;
  const stop = (e) => e.stopPropagation(); // the node itself expands on click/Enter
  return el('a', {
    class: `n-board${items ? ' has' : ''}`, href: boardHref(d.id), onclick: stop, onkeydown: stop,
    title: items ? `Open the idea board (${items} item${items === 1 ? '' : 's'})` : 'Open the idea board',
  }, el('span', { class: 'n-board-i', html: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M1.5 1.5h9v6l-3 3h-6z"/></svg>', style: { display: 'inline-flex' } }), 'Board');
}

/** Line from a parent to a child when the tree grows downward ('across' layout). */
function edgeAcross(p, c) {
  if (c.stacked) {
    // subagents listed under their group: one rail down the left, a short tick to each
    const x = p.x + 12;
    const y1 = p.y + p.h;
    const y2 = c.y + c.h / 2;
    const r = 6;
    return `M${x},${y1} V${y2 - r} Q${x},${y2} ${x + r},${y2} H${c.x}`;
  }
  const x1 = p.x + p.w / 2;
  const y1 = p.y + p.h;
  const x2 = c.x + c.w / 2;
  const y2 = c.y;
  if (p.kind === 'machine') {
    // one shared bus: down from the machine, along, then down into each project
    const yb = y1 + (y2 - y1) / 2;
    const dx = x2 - x1;
    if (Math.abs(dx) < 1) return `M${x1},${y1} V${y2}`;
    const r = Math.min(10, Math.abs(dx) / 2, (y2 - y1) / 4);
    const sg = Math.sign(dx);
    return `M${x1},${y1} V${yb - r} Q${x1},${yb} ${x1 + sg * r},${yb} H${x2 - sg * r} Q${x2},${yb} ${x2},${yb + r} V${y2}`;
  }
  const my = (y1 + y2) / 2;
  return `M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${y2}`;
}

/** Line from a parent to a child when the tree grows to the right ('down' layout). */
function edgeDown(p, c) {
  const x1 = p.x + p.w;
  const y1 = p.y + p.h / 2;
  const x2 = c.x;
  const y2 = c.y + c.h / 2;
  if (p.kind === 'machine') {
    const xt = x1 + 26;
    const r = Math.min(10, Math.abs(y2 - y1) / 2);
    const sg = Math.sign(y2 - y1);
    return sg === 0 ? `M${x1},${y1} H${x2}`
      : `M${x1},${y1} H${xt - r} Q${xt},${y1} ${xt},${y1 + sg * r} V${y2 - sg * r} Q${xt},${y2} ${xt + r},${y2} H${x2}`;
  }
  const mx = (x1 + x2) / 2;
  return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
}

export class MapView {
  constructor(viewport, { onOpen, onSelect, onCustomize, onDropImage, onPeek, onTodo, todoActions } = {}) {
    this.vp = viewport;
    this.onOpen = onOpen || (() => {});
    this.onSelect = onSelect || (() => {});
    this.onCustomize = onCustomize || (() => {});
    this.onTodo = onTodo || (() => {});
    this.todoActions = todoActions; // { add(project, text, days), done(id, done), edit(project, id) }
    this.adding = null; // project whose "new to-do" node is open
    this.onPeek = onPeek || (() => {});
    this.onDropImage = onDropImage || (() => {});
    this.covers = new Map(); // project id -> { key, node }: kept between redraws so pictures don't flicker
    this.projects = [];
    this.machines = {}; // tag -> name; ones without projects show as not connected
    this.expanded = new Map(); // id -> bool (user choice overrides the default)
    this.filter = 'all';
    this.query = '';
    this.selected = null;
    this.view = { x: 40, y: 40, k: 1 };
    this.nodes = new Map(); // id -> layout node (current)
    this.els = new Map(); // id -> element
    this.firstFit = true;
    this.panelWidth = 0;
    this.orientation = VIEWS.includes(localStorage.getItem(ORIENT_KEY)) ? localStorage.getItem(ORIENT_KEY) : 'across';

    this.world = el('div', { class: 'world' });
    this.edgeLayer = svg('svg', { class: 'edges', width: 1, height: 1 });
    this.nodeLayer = el('div', { class: 'nodes' });
    this.world.append(this.edgeLayer, this.nodeLayer);
    this.tip = el('div', { class: 'tip', hidden: true });
    this.vp.append(this.world, this.tip);
    this.bindPanZoom();
  }

  // ---------- keep your place when going to a board and back ----------

  saveState() {
    return { view: this.view, expanded: [...this.expanded] };
  }

  restoreState(s) {
    if (!s?.view || ![s.view.x, s.view.y, s.view.k].every(Number.isFinite)) return;
    this.expanded = new Map(s.expanded);
    if (this.orientation === 'boxes') return; // always fitted to the screen
    this.view = s.view;
    this.firstFit = false;
    this.apply();
  }

  // ---------- data → tree ----------

  setProjects(projects) {
    this.projects = projects;
    this.render();
  }

  isExpanded(id, fallback) {
    return this.expanded.has(id) ? this.expanded.get(id) : fallback;
  }

  toggle(id) {
    const n = this.nodes.get(id);
    if (!n) return;
    this.expanded.set(id, !n.open);
    this.render();
  }

  expandAll(open) {
    for (const p of this.projects) {
      this.expanded.set(p.id, open);
      if (!open) for (const s of p.sessions) if (s.subagents.length) this.expanded.set(`${s.id}#agents`, false);
    }
    this.render();
    if (!open) this.fitWidth(true);
  }

  matches(text) {
    return this.query && String(text || '').toLowerCase().includes(this.query);
  }

  buildTree() {
    if (!this.projects.length) return []; // the page explains why there is nothing
    const roots = [];
    const byMachine = new Map(Object.keys(this.machines).map((m) => [m, []]));
    for (const p of this.projects) {
      if (!byMachine.has(p.machine)) byMachine.set(p.machine, []);
      byMachine.get(p.machine).push(p);
    }
    for (const [machine, projects] of byMachine) {
      const counts = { active: 0, waiting: 0, error: 0, idle: 0 };
      for (const p of projects) counts[p.status]++;
      const root = this.node('machine', `machine:${machine}`, {
        machine, label: this.machines[machine] || machine, count: projects.length, counts, offline: projects.length === 0,
      });
      root.open = true;
      root.children = projects.map((p) => this.projectNode(p));
      roots.push(root);
    }
    if (this.orientation === 'boxes') {
      const used = roots.filter((r) => r.children.length);
      return used.flatMap((r) => {
        const boxes = r.children;
        r.children = [];
        return used.length > 1 ? [r, ...boxes] : boxes;
      });
    }
    return roots;
  }

  node(kind, id, data) {
    return { kind, id, data, children: [], open: false, ...SIZE[kind] };
  }

  projectNode(p) {
    const n = this.node('project', p.id, p);
    n.look = resolveLook(p);
    if (this.orientation === 'boxes') {
      if (n.look.mode === 'none') n.look = { ...n.look, mode: 'plain' }; // boxes are all the same height
      return Object.assign(n, BOX, { box: true });
    }
    if (n.look.mode !== 'none') n.h += COVER_H + 6;
    const stale = p.status === 'idle' && Date.now() - new Date(p.lastActivity).getTime() > STALE_DAYS * DAY;
    const searchHit = this.query && p.sessions.some((s) => this.matches(s.title) || s.subagents.some((a) => this.matches(a.title)));
    n.open = searchHit || this.isExpanded(p.id, !stale);
    n.childCount = p.sessions.length;
    n.side = this.todoNodes(p, n.open);
    if (!n.open) return n;
    const kids = (parentId) => p.sessions
      .filter((s) => (s.parentId || null) === parentId)
      .sort((a, b) => (a.firstTs || '').localeCompare(b.firstTs || '') || a.id.localeCompare(b.id)); // by start time: never reshuffles
    const sessionNode = (s) => {
      const sn = this.node('session', s.id, { ...s, projectId: p.id, projectName: p.name });
      sn.children = kids(s.id).map(sessionNode);
      if (s.subagents.length) sn.children.push(this.clusterNode(s, p));
      return sn;
    };
    n.children = kids(null).map(sessionNode);
    return n;
  }

  /** Today's to-dos, as nodes beside the project. A collapsed project shows only what is still open. */
  todoNodes(p, open) {
    const list = (p.todos || []).filter((t) => open || !t.done || this.query)
      .map((t) => this.node('todo', `todo:${t.id}`, { ...t, title: t.text, projectId: p.id, status: t.done ? 'tododone' : 'todo' }));
    if (this.adding === p.id) list.push(this.node('todoform', `todoform:${p.id}`, { title: '', projectId: p.id, status: 'todo' }));
    return list;
  }

  clusterNode(s, p) {
    const id = `${s.id}#agents`;
    const running = s.subagents.filter((a) => isLive(a.status)).length;
    const hit = this.query && s.subagents.some((a) => this.matches(a.title));
    const n = this.node('cluster', id, { count: s.subagents.length, running, done: s.subagents.filter((a) => a.finished).length, status: running ? 'active' : 'idle' });
    n.open = hit || this.isExpanded(id, false); // stays closed when agents start: opening it would push neighbours aside
    if (n.open) {
      n.children = s.subagents.map((a) => this.node('subagent', a.id, { ...a, projectId: p.id, projectName: p.name, sessionId: s.id, sessionTitle: s.title }));
    }
    return n;
  }

  // ---------- layout ----------

  setOrientation(o) {
    this.orientation = VIEWS.includes(o) ? o : 'across';
    savePref('view', this.orientation);
    this.render();
    this.fitWidth(true);
  }

  layout(roots) {
    if (this.orientation === 'across') this.layoutAcross(roots);
    else if (this.orientation === 'down') this.layoutDown(roots);
    else this.layoutBoxes(roots);
  }

  /** Room for the boxes, clear of the panel on the right and the controls at the bottom. */
  boxRoom() {
    const r = this.vp.getBoundingClientRect();
    return { w: Math.max(200, r.width - this.panelWidth - 32), h: Math.max(200, r.height - 16 - 72) };
  }

  /** nodes: projects, plus a heading per machine when there is more than one. */
  layoutBoxes(nodes) {
    const room = this.boxRoom();
    const groups = [];
    for (const n of nodes) {
      if (n.kind === 'machine' || !groups.length) groups.push({ head: null, items: [] });
      if (n.kind === 'machine') groups.at(-1).head = n; else groups.at(-1).items.push(n);
    }
    const headH = (g) => (g.head ? g.head.h + BOX_GAP : 0);
    const size = (cols) => ({
      w: cols * (BOX.w + BOX_GAP) - BOX_GAP,
      h: groups.reduce((sum, g) => sum + headH(g) + Math.ceil(g.items.length / cols) * (BOX.h + BOX_GAP), 0) - BOX_GAP,
    });
    const most = Math.max(1, ...groups.map((g) => g.items.length));
    let cols = 1;
    let zoom = 0;
    for (let c = 1; c <= most; c++) {
      const s = size(c);
      const k = Math.min(1.3, room.w / s.w, room.h / s.h);
      if (k > zoom + 0.001) { zoom = k; cols = c; }
    }
    if (zoom < BOX_MIN_ZOOM) {
      zoom = 0.85;
      cols = Math.max(1, Math.floor((room.w / zoom + BOX_GAP) / (BOX.w + BOX_GAP)));
    }
    this.boxZoom = zoom;
    let y = 0;
    for (const g of groups) {
      if (g.head) { g.head.x = 0; g.head.y = y; y += headH(g); }
      g.items.forEach((n, i) => { n.x = (i % cols) * (BOX.w + BOX_GAP); n.y = y + Math.floor(i / cols) * (BOX.h + BOX_GAP); });
      y += Math.ceil(g.items.length / cols) * (BOX.h + BOX_GAP);
    }
  }

  fitBoxes(animate) {
    const room = this.boxRoom();
    const k = this.boxZoom;
    this.view = { k, x: 16 + Math.max(0, (room.w - this.bounds.w * k) / 2), y: 16 + Math.max(0, (room.h - this.bounds.h * k) / 2) };
    this.apply(animate);
  }

  /** Projects side by side; each subtree hangs downward. Subagents stack in a column under their group. */
  layoutAcross(roots) {
    let top = 0;
    for (const root of roots) {
      const rowH = [];
      const walk = (n, d) => {
        n.depth = d;
        rowH[d] = Math.max(rowH[d] || 0, n.h);
        if (n.kind !== 'cluster') n.children.forEach((c) => walk(c, d + 1));
        else n.children.forEach((c) => { c.depth = d + 1; });
      };
      walk(root, 0);
      const rowY = [top];
      for (let d = 1; d < rowH.length; d++) rowY[d] = rowY[d - 1] + rowH[d - 1] + ROW_GAP;

      const gapOf = (n) => SIB_GAP[n.children[0]?.kind] ?? 16;
      const measure = (n) => {
        if (n.kind === 'cluster' && n.children.length) {
          n.stack = true;
          n.span = Math.max(n.w, STACK_INDENT + Math.max(...n.children.map((c) => c.w)));
          return;
        }
        n.children.forEach(measure);
        n.kidsSpan = n.children.reduce((sum, c) => sum + c.span, 0) + Math.max(0, n.children.length - 1) * gapOf(n);
        n.span = n.sub = Math.max(n.w, n.kidsSpan);
        if (n.side?.length) {
          // To-dos sit right of the card in columns no taller than it, so they never run into the sessions
          // below. A card without a cover is too short for that: then they go beside the whole branch.
          place(n, 0);
          const tall = n.h >= 150 ? Math.max(n.h, ...n.side.map((t) => t.h)) : Infinity;
          n.sideAt = (tall === Infinity ? Math.max(n.x + n.w, n.sub) : n.x + n.w) + SIDE_GAP;
          let col = 0;
          let y = 0;
          for (const t of n.side) {
            if (y && y + t.h > tall) { col++; y = 0; }
            t.at = { col, x: n.sideAt + col * (SIZE.todo.w + STACK_GAP * 2), y };
            y += t.h + STACK_GAP;
          }
          n.span = Math.max(n.sub, n.side.at(-1).at.x + SIZE.todo.w);
        }
      };
      const place = (n, left) => {
        n.y = rowY[n.depth];
        if (n.stack) {
          n.x = left;
          let y = n.y + n.h + 12;
          for (const c of n.children) { c.x = left + STACK_INDENT; c.y = y; c.stacked = true; y += c.h + STACK_GAP; }
          return;
        }
        const span = n.sub ?? n.span; // without the to-dos beside it
        const sides = () => { for (const t of n.side || []) if (t.at) { t.x = left + t.at.x; t.y = n.y + t.at.y; } };
        if (!n.children.length) { n.x = left + (span - n.w) / 2; sides(); return; }
        let x = left + Math.max(0, (span - n.kidsSpan) / 2);
        for (const c of n.children) { place(c, x); x += c.span + gapOf(n); }
        const a = n.children[0];
        const b = n.children.at(-1);
        // The machine sits above its first project so the map starts at the top-left.
        n.x = n.kind === 'machine' ? a.x : Math.max(left, (a.x + a.w / 2 + b.x + b.w / 2) / 2 - n.w / 2);
        sides();
      };
      measure(root);
      place(root, 0);
      let bottom = top;
      const all = (n) => { bottom = Math.max(bottom, n.y + n.h); n.children.forEach(all); n.side?.forEach(all); };
      all(root);
      top = bottom + GAP.machine + 24;
    }
  }

  /** Projects stacked in a column; each subtree grows to the right. */
  layoutDown(roots) {
    // Here "beside the project" is where its sessions branch off, so to-dos simply come first.
    for (const r of roots) for (const p of r.children) if (p.side?.length) { p.children = [...p.side, ...p.children]; p.side = []; }
    const colW = [];
    const walkW = (n, d) => {
      n.depth = d;
      colW[d] = Math.max(colW[d] || 0, n.w);
      for (const c of n.children) walkW(c, d + 1);
    };
    roots.forEach((r) => walkW(r, 0));
    const colX = [0];
    for (let d = 1; d < colW.length; d++) colX[d] = colX[d - 1] + colW[d - 1] + COL_GAP;

    const gapOf = (n) => GAP[n.children[0]?.kind] ?? 10;
    const measure = (n) => {
      n.children.forEach(measure);
      const kids = n.children.reduce((s, c) => s + c.span, 0) + Math.max(0, n.children.length - 1) * gapOf(n);
      n.kidsSpan = kids;
      n.span = Math.max(n.h, kids);
    };
    const place = (n, top) => {
      n.x = colX[n.depth];
      if (!n.children.length) { n.y = top + (n.span - n.h) / 2; return; }
      let y = top + Math.max(0, (n.span - n.kidsSpan) / 2);
      for (const c of n.children) { place(c, y); y += c.span + gapOf(n); }
      const a = n.children[0];
      const b = n.children.at(-1);
      n.y = n.kind === 'machine' ? a.y + a.h / 2 - n.h / 2 : Math.max(top, (a.y + a.h / 2 + b.y + b.h / 2) / 2 - n.h / 2);
    };
    let top = 0;
    for (const r of roots) {
      measure(r);
      place(r, top);
      top += r.span + GAP.machine;
    }
  }

  // ---------- filtering / highlighting ----------

  markDim(n) {
    // A node stays bright if it (or anything under it) matches the active filter and search.
    let selfOk = true;
    if (this.filter !== 'all' && n.kind !== 'machine' && n.kind !== 'cluster') selfOk = n.data.status === this.filter;
    if (this.query && n.kind !== 'machine') {
      const text = n.kind === 'project' ? `${n.data.name} ${n.data.path}` : n.data.title;
      n.hit = this.matches(text);
      // Boxes don't show sessions, so finding one points at its project.
      if (n.box && !n.hit) n.hit = n.data.sessions.some((s) => this.matches(s.title));
      selfOk = selfOk && n.hit;
    }
    let childOk = false;
    for (const c of [...n.children, ...(n.side || [])]) if (this.markDim(c)) childOk = true;
    if (this.filter === 'all' && !this.query) {
      n.dim = !n.box && n.kind === 'project' && n.data.status === 'idle' && Date.now() - new Date(n.data.lastActivity).getTime() > STALE_DAYS * DAY;
      n.stale = n.dim;
      return true;
    }
    const ok = selfOk || childOk || n.kind === 'machine';
    n.dim = !ok;
    return ok;
  }

  // ---------- render ----------

  render() {
    const roots = this.buildTree();
    this.layout(roots);
    roots.forEach((r) => this.markDim(r));

    const next = new Map();
    const edges = [];
    const walk = (n, parent) => {
      next.set(n.id, n);
      if (parent) edges.push([parent, n]);
      n.children.forEach((c) => walk(c, n));
      n.side?.forEach((c) => walk(c, n));
    };
    roots.forEach((r) => walk(r, null));
    this.nodes = next;

    // nodes: reuse elements by id so they glide to new positions
    const created = [];
    for (const [id, elmt] of this.els) {
      if (!next.has(id)) { elmt.remove(); this.els.delete(id); }
    }
    for (const n of next.values()) {
      let e = this.els.get(n.id);
      const key = n.kind === 'todoform' ? 'form' : JSON.stringify([n.data, n.open, n.childCount, n.box, Math.floor(Date.now() / 60000)]); // minute bucket refreshes "x ago"
      if (!e) {
        e = el('div', { class: 'node', 'data-id': n.id, tabindex: n.kind === 'machine' ? null : '0' });
        this.bindNode(e, n.id);
        e.addEventListener('mouseenter', () => this.showTip(n.id));
        e.addEventListener('mouseleave', () => this.hideTip());
        this.nodeLayer.append(e);
        created.push(e);
        this.els.set(n.id, e);
      }
      if (e._key !== key) { e.replaceChildren(...this.content(n)); e._key = key; }
      const st = n.kind === 'machine' ? (n.data.offline ? 'offline' : 'idle') : n.data.status || 'idle';
      e.className = `node k-${n.kind} s-${st}${n.dim ? ' dim' : ''}${n.hit ? ' hit' : ''}${this.selected === n.id ? ' selected' : ''}${n.open ? ' open' : ''}${created.includes(e) ? ' entering' : ''}`;
      if (n.look) { e.style.setProperty('--c', n.look.color); e.classList.toggle('covered', n.look.mode !== 'none'); e.classList.toggle('boxed', !!n.box); }
      e.classList.toggle('editing', this.editing === n.id);
      e.style.width = `${n.w}px`;
      e.style.height = `${n.h}px`;
      e.style.transform = `translate(${n.x}px, ${n.y}px)`;
    }

    // fade new nodes in: force a style flush, then drop the start state (no frame callback needed)
    if (created.length) {
      void this.nodeLayer.offsetWidth;
      for (const e of created) e.classList.remove('entering');
    }

    // edges
    let maxX = 0;
    let maxY = 0;
    for (const n of next.values()) { maxX = Math.max(maxX, n.x + n.w); maxY = Math.max(maxY, n.y + n.h); }
    this.bounds = { w: maxX, h: maxY };
    this.edgeLayer.setAttribute('width', maxX + 40);
    this.edgeLayer.setAttribute('height', maxY + 40);
    const paths = edges.map(([p, c]) => {
      const d = this.orientation === 'across' && !c.at ? edgeAcross(p, c) : edgeDown(p, c);
      const st = c.kind === 'cluster' ? c.data.status : c.data.status || 'idle';
      const rel = c.data.relation === 'forked' ? ' forked' : '';
      const agent = c.kind === 'cluster' || c.kind === 'subagent' ? ' agent' : '';
      if (c.at?.col) return svg('path', { d: `M${c.x - STACK_GAP * 2},${c.y + c.h / 2} H${c.x}`, class: `edge e-${st}${c.dim ? ' dim' : ''}` }); // next column: from its neighbour
      const dim = c.dim ? ' dim' : '';
      const stale = c.stale ? ' stale' : '';
      return svg('path', { d, class: `edge e-${st}${rel}${agent}${dim}${stale}` });
    });
    this.edgeLayer.replaceChildren(...paths);

    if (this.firstFit && next.size > 1) { this.firstFit = false; this.fitWidth(false); }
  }

  content(n) {
    const d = n.data;
    if (n.kind === 'machine') {
      const c = d.counts;
      const live = [c.waiting && `${c.waiting} waiting`, c.active && `${c.active} active`, c.error && `${c.error} error`].filter(Boolean).join(' · ');
      return [
        el('div', { class: 'm-icon', html: d.machine === 'PC'
          ? '<svg viewBox="0 0 20 20"><rect x="2.5" y="3.5" width="15" height="10" rx="1.5"/><path d="M7 16.5h6M10 13.5v3"/></svg>'
          : '<svg viewBox="0 0 20 20"><rect x="4" y="4.5" width="12" height="8.5" rx="1.2"/><path d="M2 15.5h16"/></svg>' }),
        el('div', { class: 'm-text' },
          el('div', { class: 'n-title' }, d.label),
          el('div', { class: 'n-meta' }, d.offline ? 'Not connected yet' : `${d.count} projects${live ? ' · ' + live : ''}`)),
      ];
    }
    if (n.box) {
      const live = isLive(d.status) || d.status === 'error';
      return [this.cover(n), el('div', { class: 'n-body' },
        el('div', { class: 'n-row' }, el('span', { class: 'dot' }),
          n.look.icon && n.look.mode !== 'plain' ? el('span', { class: 'n-icon' }, n.look.icon) : null,
          el('span', { class: 'n-title', dir: 'auto' }, d.name)),
        el('div', { class: live ? 'n-reason' : 'n-meta' }, live ? d.reason : ago(d.lastActivity)),
        peekButton(d))];
    }
    if (n.kind === 'project') {
      const bits = [`${d.sessionCount} session${d.sessionCount === 1 ? '' : 's'}`];
      if (d.subagentCount) bits.push(`${d.subagentCount} subagent${d.subagentCount === 1 ? '' : 's'}`);
      bits.push(ago(d.lastActivity));
      const body = el('div', { class: 'n-body' },
        el('div', { class: 'n-row' }, el('span', { class: 'dot' }),
          n.look.icon && n.look.mode !== 'plain' ? el('span', { class: 'n-icon' }, n.look.icon) : null,
          el('span', { class: 'n-title', dir: 'auto' }, d.name),
          n.look.mode === 'none' ? todoBadge(d) : null, n.look.mode === 'none' ? this.addTodoButton(n) : null, n.look.mode === 'none' ? this.editButton(n) : null, chevron(n.open, d.name)),
        isLive(d.status) || d.status === 'error'
          ? el('div', { class: 'n-reason' }, d.reason)
          : el('div', { class: 'n-path', title: d.path }, tailPath(d.path)),
        el('div', { class: 'n-foot' }, el('span', { class: 'n-meta' }, bits.join(' · ')), boardLink(d)));
      return n.look.mode === 'none' ? [body] : [this.cover(n), body];
    }
    if (n.kind === 'session') {
      const tags = [];
      if (d.relation) tags.push(el('span', { class: `rel rel-${d.relation}` }, d.relation));
      if (d.worktree) tags.push(el('span', { class: 'rel' }, 'worktree'));
      const live = isLive(d.status) || d.status === 'error';
      return [
        el('div', { class: 'n-row' }, el('span', { class: 'dot' }), el('span', { class: 'n-title', dir: 'auto' }, d.title)),
        el('div', { class: 'n-row n-sub' }, ...tags,
          live ? el('span', { class: 'n-reason' }, d.reason) : el('span', { class: 'n-meta' }, `${STATUS_LABEL[d.status]} · ${ago(d.lastActivity)}`)),
      ];
    }
    if (n.kind === 'todo') return this.todoContent(n);
    if (n.kind === 'todoform') return this.todoForm(n);
    if (n.kind === 'cluster') {
      const parts = [`${d.count} subagent${d.count === 1 ? '' : 's'}`];
      if (d.running) parts.push(`${d.running} running`);
      return [el('span', { class: 'dot' }), el('span', { class: 'n-title' }, parts.join(' · ')), chevron(n.open, 'subagents')];
    }
    // subagent
    return [
      el('div', { class: 'n-row' }, el('span', { class: 'dot' }), el('span', { class: 'n-title', dir: 'auto' }, d.title)),
      el('div', { class: 'n-meta' }, [d.agentType, d.finished ? 'finished' : STATUS_LABEL[d.status], ago(d.lastActivity)].filter(Boolean).join(' · ')),
    ];
  }

  cover(n) {
    const { data: d, look } = n;
    const key = JSON.stringify([look, d.name, d.todo]);
    const hit = this.covers.get(d.id);
    if (hit?.key === key) return hit.node;
    let inside;
    if (look.mode === 'plain') inside = el('span', { class: `cv-mark${look.icon ? ' emoji' : ''}` }, look.icon || initials(d.name));
    else {
      inside = el('img', { src: look.src, alt: '', draggable: 'false', style: look.mode === 'image' ? { objectPosition: `50% ${look.position}%` } : {} });
      // Moving the picture's position shouldn't reload it.
      const old = hit?.node.querySelector('img');
      if (old?.getAttribute('src') === look.src) { old.style.cssText = inside.style.cssText; inside = old; }
    }
    const node = el('div', { class: `cv cv-${look.mode}${look.theme === 'light' ? ' light' : ''}` }, inside, todoBadge(d), this.addTodoButton(n), this.editButton(n));
    this.covers.set(d.id, { key, node });
    return node;
  }

  addTodoButton(n) {
    const stop = (e) => e.stopPropagation();
    return el('button', {
      class: 'n-edit n-addtodo', type: 'button', title: `Add a to-do to ${n.data.name}`, 'aria-label': `Add a to-do to ${n.data.name}`,
      onclick: (e) => { e.stopPropagation(); this.hideTip(); this.startTodo(n.data.id); }, onkeydown: stop,
    }, '+ To-do');
  }

  /** Opens an empty to-do node beside the project, ready to type in. Boxes have no room for one: use the list. */
  startTodo(projectId) {
    if (this.orientation === 'boxes') { this.onTodo(projectId); return; }
    this.adding = projectId;
    this.render();
    const id = `todoform:${projectId}`;
    this.ensureVisible(id);
    this.els.get(id)?.querySelector('input')?.focus({ preventScroll: true });
  }

  stopTodo() {
    if (!this.adding) return;
    this.adding = null;
    this.render();
  }

  todoContent(n) {
    const t = n.data;
    const stop = (e) => e.stopPropagation();
    return [
      el('input', {
        type: 'checkbox', class: 'todo-check', checked: t.done, 'aria-label': `${t.done ? 'Done' : 'Mark as done'}: ${t.text}`, onclick: stop, onkeydown: stop,
        onchange: async (e) => { const box = e.target; if (!(await this.todoActions.done(t.id, box.checked))) box.checked = t.done; },
      }),
      el('div', { class: 'todo-body' }, el('div', { class: 'todo-text', dir: 'auto' }, t.text),
        t.repeat ? el('div', { class: 'todo-meta' }, t.repeat, t.note ? el('span', { class: t.note.missed ? 'missed' : 'streak' }, ` · ${t.note.text}`) : null) : null),
    ];
  }

  todoForm(n) {
    const { projectId } = n.data;
    const stop = (e) => e.stopPropagation();
    const text = el('input', { type: 'text', placeholder: 'What needs doing?', maxlength: 300, dir: 'auto', autocomplete: 'off', 'aria-label': 'New to-do' });
    const repeat = repeatPicker(null, () => text.focus(), { days: false });
    return [el('form', {
      onclick: stop, onpointerdown: stop,
      onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Escape') this.stopTodo(); },
      onfocusout: (e) => { if (!text.value.trim() && !e.currentTarget.contains(e.relatedTarget)) setTimeout(() => { if (this.adding === projectId && !this.els.get(n.id)?.contains(document.activeElement)) this.stopTodo(); }, 150); },
      onsubmit: async (e) => {
        e.preventDefault();
        const value = text.value.trim();
        if (!value) return;
        if (await this.todoActions.add(projectId, value, repeat.get())) { text.value = ''; text.focus({ preventScroll: true }); this.ensureVisible(n.id); }
      },
    }, text, el('div', { class: 'todo-line' }, repeat.root, el('button', { class: 'todo-add' }, 'Add')))];
  }

  editButton(n) {
    const stop = (e) => e.stopPropagation();
    return el('button', {
      class: 'n-edit', type: 'button', title: `Customize ${n.data.name}`, 'aria-label': `Customize ${n.data.name}`,
      onclick: (e) => { e.stopPropagation(); this.hideTip(); this.onCustomize(n.data.id); }, onkeydown: stop,
      html: '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 11.5l.6-2.6 6-6a1.2 1.2 0 0 1 1.7 0l.3.3a1.2 1.2 0 0 1 0 1.7l-6 6z"/></svg>',
    });
  }

  // ---------- interaction ----------

  bindNode(e, id) {
    // A busy node redraws its contents every second, so the button that was pressed may be gone by the
    // time the click arrives. Remember what was pressed, or a collapse would turn into "open the board".
    e.addEventListener('dragover', (ev) => {
      if (this.nodes.get(id)?.kind !== 'project' || !ev.dataTransfer.types.includes('Files')) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'copy';
      e.classList.add('dropping');
    });
    e.addEventListener('dragleave', (ev) => { if (!e.contains(ev.relatedTarget)) e.classList.remove('dropping'); });
    e.addEventListener('drop', (ev) => {
      e.classList.remove('dropping');
      const file = [...ev.dataTransfer.files].find((f) => f.type.startsWith('image/'));
      if (this.nodes.get(id)?.kind !== 'project') return;
      ev.preventDefault();
      if (file) this.onDropImage(id, file);
    });
    let pressed = null;
    const buttonAt = (t) => (t.closest('.chev') ? 'chev' : t.closest('.n-peek') ? 'peek' : t.closest('.n-todo') ? 'todo' : null);
    e.addEventListener('pointerdown', (ev) => { pressed = buttonAt(ev.target); });
    e.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const button = ev.detail === 0 ? buttonAt(ev.target) : pressed; // detail 0: from the keyboard
      if (button) this.hideTip();
      if (button === 'chev') this.toggle(id);
      else if (button === 'peek') this.onPeek(id);
      else if (button === 'todo') this.onTodo(id); else this.activate(id, ev.metaKey || ev.ctrlKey);
    });
    e.addEventListener('keydown', (ev) => {
      if (ev.target !== e || (ev.key !== 'Enter' && ev.key !== ' ')) return;
      ev.preventDefault();
      this.activate(id);
    });
  }

  /** Project: open its board. Session or subagent: open its chat. Subagent group: expand it. */
  activate(id, newTab = false) {
    const n = this.nodes.get(id);
    if (!n) return;
    this.hideTip();
    if (n.kind === 'cluster') { this.toggle(id); return; }
    if (n.kind === 'todo') { this.todoActions.edit(n.data.projectId, n.data.id); return; }
    if (n.kind === 'project') {
      if (newTab) window.open(boardHref(id), '_blank'); else location.href = boardHref(id);
      return;
    }
    if (n.kind === 'session' || n.kind === 'subagent') {
      this.select(id);
      this.onOpen(n.kind, n.data);
    }
  }

  select(id) {
    this.selected = id;
    for (const [nid, e] of this.els) e.classList.toggle('selected', nid === id);
    this.onSelect(id);
  }

  /** Make sure a session/subagent is on the map (expanding its project/cluster), then center it. */
  reveal(id, { sessionId, projectId } = {}) {
    if (projectId) this.expanded.set(projectId, true);
    if (sessionId && id !== sessionId) this.expanded.set(`${sessionId}#agents`, true);
    this.render();
    const n = this.nodes.get(id);
    if (n) this.centerOn(n);
  }

  showTip(id) {
    const n = this.nodes.get(id);
    if (!n || n.kind === 'machine' || n.kind === 'cluster' || n.kind.startsWith('todo') || this.editing) return;
    clearTimeout(this.tipTimer);
    this.tipTimer = setTimeout(() => {
      const d = n.data;
      const lines = [];
      if (n.kind === 'project') lines.push(`<div class="tip-path">${esc(d.path)}</div>`);
      if (d.origin) lines.push(`<div class="tip-meta">${esc(d.origin.relation)} from “${esc(d.origin.title)}” in ${esc(d.origin.project)}</div>`);
      if (d.preview?.text) lines.push(`<div class="tip-text" dir="auto">${d.preview.role === 'user' ? '<span class="who">You: </span>' : ''}${esc(d.preview.text)}</div>`);
      lines.push(`<div class="tip-meta">${esc(STATUS_LABEL[d.status] || '')} · ${esc(d.reason || '')} · ${esc(new Date(d.lastActivity).toLocaleString())}</div>`);
      this.tip.innerHTML = lines.join('');
      const r = this.els.get(id).getBoundingClientRect();
      const vr = this.vp.getBoundingClientRect();
      this.tip.hidden = false;
      const tw = this.tip.offsetWidth;
      let left = r.left - vr.left;
      if (left + tw > vr.width - this.panelWidth - 12) left = Math.max(12, vr.width - this.panelWidth - tw - 12);
      this.tip.style.left = `${left}px`;
      this.tip.style.top = `${r.bottom - vr.top + 8}px`;
    }, 380);
  }

  hideTip() {
    clearTimeout(this.tipTimer);
    this.tip.hidden = true;
  }

  // ---------- pan / zoom ----------

  apply(animate = false) {
    const { x, y, k } = this.view;
    this.world.classList.toggle('animating', animate);
    this.world.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
    placeDots(this.vp, x, y, k);
    if (animate) setTimeout(() => this.world.classList.remove('animating'), 320);
  }

  zoomAt(px, py, factor, animate = false) {
    const k = Math.min(1.6, Math.max(0.05, this.view.k * factor));
    const f = k / this.view.k;
    this.view.x = px - (px - this.view.x) * f;
    this.view.y = py - (py - this.view.y) * f;
    this.view.k = k;
    this.apply(animate);
  }

  zoomBy(factor) {
    const r = this.vp.getBoundingClientRect();
    this.zoomAt((r.width - this.panelWidth) / 2, r.height / 2, factor, true);
  }

  /** Fit the map's width, aligned to the top (good default for a tall map). */
  fitWidth(animate = true) {
    if (this.orientation === 'boxes') { this.fitBoxes(animate); return; }
    const r = this.vp.getBoundingClientRect();
    const avail = r.width - this.panelWidth - 80;
    const k = Math.min(1, Math.max(0.85, avail / Math.max(1, this.bounds.w)));
    this.view = { k, x: 40, y: 32 };
    this.apply(animate);
  }

  /** Fit everything on screen. */
  fitAll() {
    const r = this.vp.getBoundingClientRect();
    const k = Math.min(1, Math.max(0.05, Math.min((r.width - this.panelWidth - 80) / this.bounds.w, (r.height - 80) / this.bounds.h)));
    this.view = { k, x: 40, y: Math.max(32, (r.height - this.bounds.h * k) / 2) };
    this.apply(true);
  }

  centerOn(n) {
    if (this.orientation === 'boxes') { this.ensureVisible(n.id); return; }
    const r = this.vp.getBoundingClientRect();
    const k = Math.max(this.view.k, 0.8);
    this.view = { k, x: (r.width - this.panelWidth) / 2 - (n.x + n.w / 2) * k, y: r.height / 2 - (n.y + n.h / 2) * k };
    this.apply(true);
  }

  /** Go to the first project (in map order) that passes the test. */
  showProject(test) {
    const p = this.projects.find(test);
    const n = p && this.nodes.get(p.id);
    if (n) this.centerOn(n);
  }

  /** Pan just enough that a node is not hidden behind the panel or the screen edges. */
  ensureVisible(id) {
    const n = this.nodes.get(id);
    if (!n) return;
    const r = this.vp.getBoundingClientRect();
    const { x, y, k } = this.view;
    const left = x + n.x * k;
    const right = x + (n.x + n.w) * k;
    const top = y + n.y * k;
    const bottom = y + (n.y + n.h) * k;
    const maxRight = r.width - this.panelWidth - 24;
    let dx = 0;
    let dy = 0;
    if (right > maxRight) dx = maxRight - right;
    if (left + dx < 24) dx = 24 - left;
    if (top < 24) dy = 24 - top;
    if (bottom > r.height - 70) dy = r.height - 70 - bottom;
    if (dx || dy) { this.view.x += dx; this.view.y += dy; this.apply(true); }
  }

  setPanelWidth(w) {
    if (this.panelWidth === w) return;
    this.panelWidth = w;
    if (this.orientation === 'boxes') { this.render(); this.fitBoxes(true); }
  }

  bindPanZoom() {
    addEventListener('resize', () => {
      if (this.orientation === 'boxes' && this.projects.length) { this.render(); this.fitBoxes(false); }
    });
    this.vp.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.hideTip();
      const r = this.vp.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) this.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.01));
      else {
        // In the horizontal layout a plain mouse wheel scrolls sideways while the map's height fits on screen.
        if (this.orientation === 'boxes') {
          // Everything already fits: nothing to scroll to. Otherwise scroll like a page, never past the ends.
          const room = this.boxRoom();
          const over = this.bounds.h * this.view.k - room.h;
          if (over > 0) this.view.y = Math.min(16, Math.max(16 - over, this.view.y - e.deltaY));
          if (this.bounds.w * this.view.k > room.w + 1) this.view.x -= e.deltaX;
          this.apply();
          return;
        }
        const wheelOnly = Math.abs(e.deltaX) < 1 && !e.shiftKey;
        const fitsTall = this.bounds.h * this.view.k <= r.height - 40;
        if (this.orientation === 'across' && wheelOnly && fitsTall) this.view.x -= e.deltaY;
        else { this.view.x -= e.deltaX; this.view.y -= e.deltaY; }
        this.apply();
      }
    }, { passive: false });

    let drag = null;
    this.vp.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.node')) return;
      drag = { x: e.clientX, y: e.clientY, vx: this.view.x, vy: this.view.y, moved: false };
      this.vp.setPointerCapture(e.pointerId);
    });
    this.vp.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) { drag.moved = true; this.vp.classList.add('panning'); this.hideTip(); }
      this.view.x = drag.vx + dx;
      this.view.y = drag.vy + dy;
      this.apply();
    });
    const end = () => { drag = null; this.vp.classList.remove('panning'); };
    this.vp.addEventListener('pointerup', end);
    this.vp.addEventListener('pointercancel', end);
  }
}
