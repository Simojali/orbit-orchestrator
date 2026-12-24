// Orbit dashboard: live map of machines, projects, sessions and subagents (read-only).

import { $ } from './util.js';
import { MapView } from './map.js';
import { ChatPanel, panelElement } from './chat.js';
import { adoptPrefs, savePref } from './prefs.js';
import { TodoPanel, call } from './todos.js';
import { dayKey, habitNote, isDone, repeatText, todayList } from './todo-rules.js';
import { ProjectPeek } from './agents.js';
import { ArrangePanel, emptyNote } from './arrange.js';
import { Customizer, setCoverImage } from './customize.js';
import { LiveSocket, indexProjects, boardHref } from './live.js';

// Before anything reads its settings. If the server is down, this browser's own copy is used.
try { adoptPrefs(await (await fetch('/api/prefs')).json()); } catch { /* offline */ }

const state = {
  all: new Map(), // every project, hidden ones too
  projects: new Map(), // the ones on the map
  arrange: { grouping: 'repo', hidden: [], sources: [] },
  index: new Map(), // session/subagent id -> panel info
  byToolUse: new Map(), // Agent tool_use id -> subagent info
  filter: 'all',
  looks: {}, // project id -> { color, icon, cover, image, position }
  todos: [],
  boss: null, // session id of the boss chat
  boards: {}, // project id -> { items, updatedAt }
};

// ---------- live connection ----------

const ws = new LiveSocket({
  onOpen() {
    $('#conn').className = 'conn live';
    $('#conn-text').textContent = 'Live';
    panel.resubscribe();
  },
  onDown() {
    $('#conn').className = 'conn down';
    $('#conn-text').textContent = 'Reconnecting';
  },
  onMessage(msg) {
    if (msg.type === 'snapshot') {
      state.all = new Map(msg.projects.map((p) => [p.id, p]));
      state.arrange = msg.arrange;
      state.ready = true;
      state.boards = msg.boards || {};
      state.looks = msg.looks || {};
      map.machines = msg.machines || {};
      state.boss = msg.boss || null;
      state.todos = msg.todos || [];
      refresh();
      const target = decodeURIComponent(location.hash.slice(1));
      if (target && !panel.isOpen && state.index.has(target)) openTarget(target, { center: true });
    } else if (msg.type === 'project') {
      state.all.set(msg.project.id, msg.project);
      refresh();
    } else if (msg.type === 'project-removed') {
      state.all.delete(msg.id);
      refresh();
    } else if (msg.type === 'arrange') {
      state.arrange = msg.arrange;
      refresh();
      customizer.refresh();
    } else if (msg.type === 'boards') {
      state.boards = msg.boards;
      refresh();
    } else if (msg.type === 'todos') {
      state.todos = msg.todos;
      refresh();
    } else if (msg.type === 'looks') {
      state.looks = msg.looks;
      refresh();
      customizer.refresh();
    } else if (msg.type === 'append') {
      panel.onAppend(msg);
    }
  },
});

// ---------- drawing ----------

// Projects keep their place on the map, however busy they are, so you can remember where things are.
// The order starts as most recent first and changes only when you press "Sort by recent".
const ORDER_KEY = 'orchestrator.order';
let order = [];
try { order = JSON.parse(localStorage.getItem(ORDER_KEY)) || []; } catch { /* start fresh */ }
const byRecent = (a, b) => b.lastActivity.localeCompare(a.lastActivity);

function inPlace(projects) {
  const known = new Set(order);
  const added = projects.filter((p) => !known.has(p.id)).sort(byRecent).map((p) => p.id);
  if (added.length) saveOrder([...added, ...order]); // a new project appears first, once
  const at = new Map(order.map((id, i) => [id, i]));
  return projects.sort((a, b) => at.get(a.id) - at.get(b.id));
}

function saveOrder(ids) {
  order = ids;
  savePref('order', order);
}

/** A project with its board summary and look, as the map draws it. */
function dressed(p) {
  const day = dayKey();
  const t = todayList(state.todos, day, p.id);
  return { ...p, board: state.boards[p.id], look: state.looks[p.id], todo: t.open.length + t.done.length ? { left: t.open.length } : null,
    todos: [...t.open, ...t.done].map((x) => ({ id: x.id, text: x.text, done: isDone(x, day), repeat: repeatText(x.days), note: habitNote(x, day) })) };
}

function refresh() {
  state.projects = new Map([...state.all].filter(([id]) => !state.arrange.hidden.includes(id)));
  const index = indexProjects(state.all.values());
  state.index = index.byId;
  state.byToolUse = index.byToolUse;
  const boss = state.index.get(state.boss);
  if (boss) boss.boss = true;
  $('#boss').hidden = !boss;
  if (boss) $('#boss').className = `boss-btn s-${boss.status}`;
  map.setProjects(inPlace([...state.projects.values()]).map(dressed));
  $('.nothing')?.remove();
  if (state.ready && !state.projects.size) $('#viewport').append(emptyNote(lists()));
  arrangePanel.refresh();
  renderCounts();
  const left = todayList(state.todos).open.filter((t) => state.projects.has(t.project)).length;
  $('#today-n').textContent = left || '';
  todoPanel.setTasks(state.todos);
  peek.refresh();
  const open = panel.cur && state.index.get(panel.cur.id);
  if (open) panel.updateHeader(open);
}

function renderCounts() {
  const counts = { all: state.projects.size, active: 0, waiting: 0, error: 0, idle: 0 };
  for (const p of state.projects.values()) counts[p.status]++;
  for (const n of document.querySelectorAll('[data-count]')) {
    const k = n.dataset.count;
    n.textContent = counts[k] || (k === 'all' ? String(counts.all) : '');
  }
  document.title = counts.waiting ? `(${counts.waiting}) Orbit Orchestrator` : 'Orbit Orchestrator';
}

// ---------- open / navigate ----------

function openTarget(id, { center = false } = {}) {
  const info = state.index.get(id);
  if (!info) return;
  todoPanel.close();
  document.body.classList.add('panel-open');
  map.setPanelWidth(Math.min(540, innerWidth));
  if (center) map.reveal(id, { projectId: info.projectId, sessionId: info.sessionId });
  map.select(map.orientation === 'boxes' ? info.projectId : id); // boxes show projects, not sessions
  if (!center) map.ensureVisible(id);
  panel.open(info);
  history.replaceState(null, '', `#${encodeURIComponent(id)}`);
}

const map = new MapView($('#viewport'), {
  onOpen: (_kind, data) => openTarget(data.id),
  onCustomize: (id) => { map.editing = id; map.render(); customizer.open(id); },
  onTodo: (id) => openTodos(id),
  todoActions: {
    add: (project, text, days) => saveTodo('POST', '/api/todos', { project, text, days }),
    done: (id, done) => saveTodo('PATCH', `/api/todos/${id}`, { done }),
    edit: (project, id) => openTodos(project, id),
  },
  onPeek: (id) => { map.editing = id; map.render(); peek.open(id); },
  onDropImage: async (id, file) => {
    try { await setCoverImage(id, file); } catch (e) { map.onCustomize(id); customizer.fail(e.message); }
  },
});

const TODO_WIDTH = 420;
const todoPanel = new TodoPanel({
  getProjects: () => inPlace([...state.projects.values()]).map(dressed),
  onClose: () => { document.body.classList.remove('panel-open'); map.setPanelWidth(0); },
});
/** Save from the map. If it fails, the list opens with the reason, since a node has no room for it. */
async function saveTodo(...args) {
  try { await call(...args); return true; } catch (e) {
    openTodos();
    todoPanel.say(e instanceof TypeError ? 'Not saved: Orbit isn’t answering.' : e.message);
    return false;
  }
}
function openTodos(project = null, edit = null) {
  if (panel.isOpen) panel.close();
  document.body.classList.add('panel-open');
  map.setPanelWidth(Math.min(TODO_WIDTH, innerWidth));
  todoPanel.open(project, edit);
}

const customizer = new Customizer({
  getProjects: () => inPlace([...state.projects.values()]).map(dressed),
  onJoined: (id) => map.showProject((p) => p.id === id),
  getProject: (id) => (state.projects.has(id) ? dressed(state.projects.get(id)) : null),
  anchor: (id) => map.els.get(id).getBoundingClientRect(),
  onClose: () => { map.editing = null; map.render(); },
});
const lists = () => ({ arrange: state.arrange, projects: [...state.all.values()] });
const arrangePanel = new ArrangePanel({ button: $('#arrange'), getState: lists });
const peek = new ProjectPeek({
  getProject: (id) => state.projects.get(id),
  anchor: (id) => map.els.get(id).getBoundingClientRect(),
  onOpen: (id) => openTarget(id),
  onClose: () => { map.editing = null; map.render(); },
});
// A picture dropped beside a card must not make the browser leave the page.
for (const type of ['dragover', 'drop']) addEventListener(type, (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });

const panelRoot = panelElement();
document.body.append(panelRoot);
const panel = new ChatPanel(panelRoot, {
  ws,
  boardHref: (info) => boardHref(info.projectId, info.sessionId || info.id),
  findSubagentByToolUse: (toolUseId) => state.byToolUse.get(toolUseId) || null,
  onNavigate: (id) => openTarget(id, { center: true }),
  onClose: () => {
    document.body.classList.remove('panel-open');
    map.setPanelWidth(0);
    map.select(null);
    history.replaceState(null, '', location.pathname);
  },
});

// ---------- controls ----------

$('#status-filter').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  for (const x of $('#status-filter').querySelectorAll('button')) x.classList.toggle('on', x === b);
  map.filter = b.dataset.status;
  map.render();
  // Projects don't move to the front when they need you, so go to the first one that matches.
  if (map.filter !== 'all') map.showProject((p) => p.status === map.filter);
});

let searchTimer;
$('#search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { map.query = e.target.value.trim().toLowerCase(); map.render(); }, 120);
});
$('#search').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const hit = [...map.nodes.values()].find((n) => n.hit);
    if (hit) map.centerOn(hit);
  }
  if (e.key === 'Escape') { e.target.value = ''; map.query = ''; map.render(); e.target.blur(); }
});

$('#today').addEventListener('click', () => (todoPanel.isOpen && !todoPanel.project ? todoPanel.close() : openTodos()));
$('#boss').addEventListener('click', () => (panel.cur?.id === state.boss ? panel.close() : openTarget(state.boss)));
$('#z-in').addEventListener('click', () => map.zoomBy(1.2));
$('#z-out').addEventListener('click', () => map.zoomBy(1 / 1.2));
$('#z-fit').addEventListener('click', () => map.fitWidth());
$('#z-all').addEventListener('click', () => map.fitAll());
$('#x-sort').addEventListener('click', () => {
  saveOrder([...state.projects.values()].sort(byRecent).map((p) => p.id));
  refresh();
  map.fitWidth();
});
$('#x-open').addEventListener('click', () => map.expandAll(true));
$('#x-close').addEventListener('click', () => map.expandAll(false));
// Horizontal tree, vertical tree, or every project as a box.
function syncView() {
  for (const b of $('#views').children) b.setAttribute('aria-pressed', String(b.dataset.view === map.orientation));
  document.body.classList.toggle('boxes', map.orientation === 'boxes');
}
$('#views').addEventListener('click', (e) => {
  const view = e.target.closest('button')?.dataset.view;
  if (!view || view === map.orientation) return;
  map.setOrientation(view);
  syncView();
});
syncView();

document.addEventListener('keydown', (e) => {
  const typing = e.target.closest('input, textarea, select');
  if (e.key === 'Escape' && panel.isOpen && !typing) panel.close();
  if (e.key === 'Escape' && todoPanel.isOpen) todoPanel.close();
  if (typing) return;
  if (e.key === '/') { e.preventDefault(); $('#search').focus(); }
  if (e.key === 'f' || e.key === 'F') map.fitWidth();
  if (e.key === '+' || e.key === '=') map.zoomBy(1.2);
  if (e.key === '-') map.zoomBy(1 / 1.2);
});

// Links like #<session-id> open that transcript (also on back/forward).
addEventListener('hashchange', () => {
  const id = decodeURIComponent(location.hash.slice(1));
  if (id && id !== panel.cur?.id && state.index.has(id)) openTarget(id, { center: true });
});

// Keep relative times and time-based statuses fresh.
setInterval(refresh, 30000);

// Coming back from a board, the map is where you left it.
const PLACE_KEY = 'orchestrator.map';
try { map.restoreState(JSON.parse(sessionStorage.getItem(PLACE_KEY))); } catch { /* start fresh */ }
addEventListener('pagehide', () => sessionStorage.setItem(PLACE_KEY, JSON.stringify(map.saveState())));

ws.connect();
