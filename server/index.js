import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import fsp from 'node:fs/promises';
import express from 'express';
import { WebSocketServer } from 'ws';
import { config, ROOT } from './config.js';
import { SessionStore } from './sessions/store.js';
import { BoardError, BoardStore, ID_RE, sniffImage } from './boards/store.js';
import { LookStore } from './looks.js';
import { PrefStore } from './prefs.js';
import { TodoStore } from './todos.js';
import { readMessagesPage, readForward, toDisplayItem } from './sessions/reader.js';

const store = new SessionStore({ projectsDir: config.projectsDirs, machine: config.machine });
const boards = new BoardStore(config.boardsDir);
const looks = new LookStore(config.looksDir);
const todos = new TodoStore(config.todosFile);
const prefs = new PrefStore(config.prefsFile);
/** A project under the name the user gave it on the map, if any. Its folder keeps its own name. */
const nameOf = (p) => looks.all()[p.id]?.name || p.name;
const named = (p) => p && { ...p, name: nameOf(p), parts: p.parts.map((x) => ({ ...x, name: nameOf(x) })) };
const app = express();

// Only answer requests addressed to this machine's loopback name (blocks DNS-rebinding tricks).
const allowedHosts = new Set([`127.0.0.1:${config.port}`, `localhost:${config.port}`]);
const allowedOrigins = new Set([...allowedHosts].map((h) => `http://${h}`));
app.use((req, res, next) => {
  if (!allowedHosts.has(req.headers.host)) return res.status(403).send('Forbidden host');
  // Anything that writes must come from the dashboard itself, never from another website
  // (or from an embed on a board, whose origin is its own site or 'null').
  const reads = req.method === 'GET' || req.method === 'HEAD';
  if (!reads && req.headers.origin && !allowedOrigins.has(req.headers.origin)) return res.status(403).send('Forbidden origin');
  next();
});

// Excalidraw's fonts, served locally so boards work offline.
app.use('/board/assets/fonts', express.static(path.join(ROOT, 'node_modules/@excalidraw/excalidraw/dist/prod/fonts'), { maxAge: '30d' }));

app.use(express.static(path.join(ROOT, 'web'), { index: 'index.html' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, machine: config.machine, projectsDirs: config.projectsDirs, sessions: store.sessions.size });
});


app.get('/api/projects', (_req, res) => {
  res.json({ machine: config.machine, projects: store.projects().map(named) });
});

app.get('/api/projects/:id', (req, res) => {
  const p = named(store.project(req.params.id));
  if (!p) return res.status(404).json({ error: 'Unknown project' });
  res.json(p);
});

app.get('/api/sessions/:sid/messages', async (req, res) => {
  // Session ids are looked up in the index; client-supplied paths are never used.
  const file = store.sessionFile(req.params.sid);
  if (!file) return res.status(404).json({ error: 'Unknown session' });
  const limit = Math.min(Math.max(Number(req.query.limit) || 60, 1), 300);
  const before = req.query.before != null && req.query.before !== '' ? Number(req.query.before) : undefined;
  try {
    res.json(await readMessagesPage(file, { before, limit, sidechain: store.isSubagentFile(file) }));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- idea boards ----------

const route = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) {
    if (!e.status) console.warn('[boards]', e.message);
    res.status(e.status || 500).json({ error: e.message, ...e.extra });
  }
};
const boardProject = (id) => {
  const p = named(store.project(id));
  return p ? { name: p.name, path: p.path, machine: p.machine } : null;
};

app.get('/api/boards/:id', route(async (req, res) => {
  const { id } = req.params;
  const board = await boards.read(id);
  const project = boardProject(id) || board?.project;
  if (!project) return res.status(404).json({ error: 'Unknown project' });
  if (board) board.preview = boards.summaries.has(id)?.preview;
  res.json({ project, board, files: await boards.files(id) });
}));

app.put('/api/boards/:id', express.json({ limit: '50mb' }), route(async (req, res) => {
  const { id } = req.params;
  const project = boardProject(id) || (await boards.read(id))?.project;
  if (!project) return res.status(404).json({ error: 'Unknown project' });
  res.json(await boards.save(id, req.body, project));
  broadcast({ type: 'boards', boards: boards.summary() });
}));

app.put('/api/boards/:id/files/:fid', express.raw({ type: 'image/*', limit: '25mb' }), route(async (req, res) => {
  if (!boardProject(req.params.id) && !(await boards.read(req.params.id))) return res.status(404).json({ error: 'Unknown project' });
  await boards.saveFile(req.params.id, req.params.fid, String(req.headers['content-type']).split(';')[0], req.body);
  res.json({ ok: true });
}));

app.get('/api/boards/:id/files/:fid', route(async (req, res) => {
  const { file, mimeType } = await boards.filePath(req.params.id, req.params.fid);
  // A picture is data: even an SVG opened directly may not run scripts here.
  res.set({ 'Content-Type': mimeType, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'Cache-Control': 'private, max-age=31536000' });
  res.send(await fsp.readFile(file));
}));

const sendPicture = (res, bytes) => {
  res.set({ 'Content-Type': sniffImage(bytes) || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=31536000' });
  res.send(bytes);
};
const picture = express.raw({ type: 'image/*', limit: '10mb' });

app.put('/api/boards/:id/preview', picture, route(async (req, res) => {
  await boards.savePreview(req.params.id, req.body);
  res.json({ ok: true });
  broadcast({ type: 'boards', boards: boards.summary() });
}));
app.get('/api/boards/:id/preview', route(async (req, res) => sendPicture(res, await boards.readPreview(req.params.id))));

// ---------- how projects look on the map ----------

const knownProject = (req, res, next) => (boardProject(req.params.id) ? next() : res.status(404).json({ error: 'Unknown project' }));
const tellLooks = () => broadcast({ type: 'looks', looks: looks.all() });

app.put('/api/looks/:id', knownProject, express.json({ limit: '10kb' }), route(async (req, res) => {
  const before = looks.all()[req.params.id]?.name;
  res.json(await looks.update(req.params.id, req.body && typeof req.body === 'object' ? req.body : {}));
  tellLooks();
  if (looks.all()[req.params.id]?.name !== before) broadcast({ type: 'project', project: named(store.project(req.params.id)) });
}));
app.put('/api/looks/:id/image', knownProject, picture, route(async (req, res) => {
  res.json(await looks.saveImage(req.params.id, req.body));
  tellLooks();
}));
app.get('/api/looks/:id/image', route(async (req, res) => sendPicture(res, await looks.readImage(req.params.id))));

app.get('/api/prefs', (_req, res) => res.json(prefs.prefs));
app.patch('/api/prefs', express.json({ limit: '100kb' }), route(async (req, res) => { await prefs.update(req.body); res.json({ ok: true }); }));

// ---------- how folders become projects ----------

const arrangement = () => ({
  grouping: store.arrange.grouping, hidden: prefs.prefs.hidden || [],
  sources: config.projectsDirs.map((dir) => ({ dir, found: fs.existsSync(dir) })),
});
function applyArrangement() {
  store.arrange = {
    grouping: prefs.prefs.grouping || 'repo', joined: prefs.prefs.joined || {},
    keeps: (id) => !!looks.all()[id] || !!boards.summary()[id] || todos.all().some((t) => t.project === id),
  };
}
async function rearrange(patch) {
  await prefs.update(patch);
  applyArrangement();
  store.emitChanges();
  broadcast({ type: 'arrange', arrange: arrangement() });
  tellTodos();
}
const tiny = express.json({ limit: '10kb' });

app.put('/api/arrange', tiny, route(async (req, res) => { await rearrange({ grouping: req.body?.grouping }); res.json(arrangement()); }));

/** Show a project inside another one ({ into: id }), or on its own again ({ into: null }). Only the map changes. */
app.put('/api/projects/:id/home', tiny, route(async (req, res) => {
  const { id } = req.params;
  const into = req.body?.into ?? null;
  if (!ID_RE.test(id)) throw new BoardError(400, 'Bad project id');
  const joined = { ...prefs.prefs.joined };
  if (into === null) delete joined[id];
  else {
    if (into === id || !store.project(id) || !store.project(String(into))) throw new BoardError(400, 'Pick another project');
    joined[id] = into;
  }
  await rearrange({ joined });
  res.json({ ok: true });
}));

app.put('/api/projects/:id/hidden', tiny, route(async (req, res) => {
  const { id } = req.params;
  if (!ID_RE.test(id)) throw new BoardError(400, 'Bad project id');
  const rest = (prefs.prefs.hidden || []).filter((x) => x !== id);
  await rearrange({ hidden: req.body?.hidden ? [...rest, id] : rest });
  res.json({ ok: true });
}));

// ---------- to-dos ----------

/** Each to-do under the project that now contains its folder. What is saved doesn't change. */
const todoList = () => todos.all().map((t) => ({ ...t, project: store.homeOf(t.project) }));
const tellTodos = () => broadcast({ type: 'todos', todos: todoList() });
const small = express.json({ limit: '10kb' });

app.get('/api/todos', (_req, res) => res.json({ tasks: todoList() }));
app.post('/api/todos', small, route(async (req, res) => {
  const { project, text, days } = req.body || {};
  if (!boardProject(String(project))) return res.status(400).json({ error: 'Pick a project for this to-do' });
  res.json(await todos.add({ project, text, days }));
  tellTodos();
}));
app.patch('/api/todos/:id', small, route(async (req, res) => {
  res.json(await todos.update(req.params.id, req.body && typeof req.body === 'object' ? req.body : {}));
  tellTodos();
}));

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  const originOk = !req.headers.origin || allowedOrigins.has(req.headers.origin);
  if (url.pathname !== '/ws' || !allowedHosts.has(req.headers.host) || !originOk) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

/** The chat the user made the boss (data/boss.json: { "chat": "local_…" }), as a session id. */
let bossChat = null;
try { bossChat = JSON.parse(await fsp.readFile(config.bossFile, 'utf8')).chat; } catch { /* no boss chosen */ }
const bossSession = () => (bossChat ? store.app.sessionOf(bossChat) : null);

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}
function broadcast(msg) {
  for (const ws of wss.clients) send(ws, msg);
}

wss.on('connection', (ws) => {
  ws.subs = new Map(); // sessionId -> { offset, busy }
  send(ws, { type: 'snapshot', machine: config.machine, machines: config.machines, projects: store.projects().map(named), boards: boards.summary(), looks: looks.all(), boss: bossSession(), todos: todoList(), arrange: arrangement() });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'subscribe' && typeof msg.sessionId === 'string') {
      if (!store.sessionFile(msg.sessionId)) return;
      ws.subs.clear(); // one open chat per client
      ws.subs.set(msg.sessionId, { offset: Number(msg.from) || 0, busy: false });
      pushAppends(ws, msg.sessionId);
    } else if (msg.type === 'unsubscribe') {
      ws.subs.delete(msg.sessionId);
    }
  });
});

async function pushAppends(ws, sessionId) {
  const sub = ws.subs.get(sessionId);
  const file = store.sessionFile(sessionId);
  if (!sub || !file) return;
  if (sub.busy) { sub.again = true; return; }
  sub.busy = true;
  try {
    const { size } = await fsp.stat(file);
    if (size < sub.offset) sub.offset = 0; // file replaced: start over
    const { records, next } = await readForward(file, sub.offset, size);
    sub.offset = next;
    const sidechain = store.isSubagentFile(file);
    const items = records.map((r) => toDisplayItem(r, { sidechain })).filter(Boolean);
    send(ws, { type: 'append', sessionId, items, offset: next });
  } catch (e) {
    console.warn('[ws] append failed', e.message);
  } finally {
    sub.busy = false;
    if (sub.again) { sub.again = false; pushAppends(ws, sessionId); }
  }
}

store.on('project', (p) => broadcast({ type: 'project', project: named(p) }));
store.on('project-removed', (id) => broadcast({ type: 'project-removed', id }));
store.on('file-grew', ({ sessionId }) => {
  for (const ws of wss.clients) if (ws.subs?.has(sessionId)) pushAppends(ws, sessionId);
});

await boards.load();
await looks.load();
await todos.load();
await prefs.load();
applyArrangement();
await store.start();
server.listen(config.port, config.host, () => {
  console.log(`Orbit Orchestrator (${config.machine}) on http://${config.host}:${config.port}`);
  const from = config.projectsDirs.filter((d) => fs.existsSync(d));
  console.log(from.length ? `Reading ${store.sessions.size} sessions from ${from.join(', ')} (read-only)` : `No Claude Code sessions found yet. Looked in ${config.projectsDirs.join(', ')}`);
});

const shutdown = () => { store.stop(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1000).unref(); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
