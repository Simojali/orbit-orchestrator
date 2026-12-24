// In-memory index of projects/sessions, kept live with fs.watch plus a polling safety net.
// Read-only with respect to session files.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readSessionSummary, computeStatus, decodeFolderName, clip } from './reader.js';
import { AppIndex } from './appIndex.js';
import { Places } from './places.js';

const POLL_MS = 4000;
const DEBOUNCE_MS = 250;
const STATUS_RANK = { waiting: 4, error: 3, active: 2, idle: 1 };

/** Strip markdown symbols for one-line previews. */
function plain(t) {
  return String(t)
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/^\s*\|?\s*:?-{2,}.*$/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\s*\|\s*/g, ' · ');
}

function baseName(p) {
  if (p === os.homedir()) return 'Home folder';
  return p.split(/[\\/]/).filter(Boolean).pop() || p;
}

/** When a chat was last really used: its last message. The app also touches the file for its own bookkeeping. */
function lastUsed(s) {
  const t = Date.parse(s.lastMessageTs || '');
  return new Date(Number.isFinite(t) ? t : s.mtimeMs).toISOString();
}

export class SessionStore extends EventEmitter {
  constructor({ projectsDir, machine, appSessionsDir }) {
    super();
    this.dirs = [projectsDir].flat(); // Claude can keep sessions in more than one place
    this.places = new Places();
    // How the user groups folders. joined: project id -> the project it is shown in. keeps(id): it has
    // a board, cover or to-dos, so it must not disappear into a repository around it.
    this.arrange = { grouping: 'repo', joined: {}, keeps: () => false };
    this.homes = new Map(); // project id -> id of the project it is shown in
    this.app = new AppIndex(appSessionsDir);
    this.machine = machine;
    this.sessions = new Map(); // file -> summary
    this.byId = new Map(); // sessionId or subagent id -> file
    this.subs = new Map(); // session file -> Map(subagent file -> summary)
    this.subFiles = new Set(); // files that are subagent transcripts (all records are sidechain)
    this.projectViews = new Map(); // projectId -> JSON string (for change detection)
    this.timers = new Map();
    this.watchers = [];
    this.poller = null;
  }

  projectId(root) {
    return `${this.machine.toLowerCase()}-${crypto.createHash('sha1').update(root).digest('hex').slice(0, 12)}`;
  }

  async listSessionFiles() {
    const out = [];
    for (const dir of this.dirs) {
      let folders = [];
      try { folders = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
      for (const d of folders) {
        if (!d.isDirectory()) continue;
        let entries = [];
        try { entries = await fsp.readdir(path.join(dir, d.name), { withFileTypes: true }); } catch { continue; }
        for (const e of entries) if (e.isFile() && e.name.endsWith('.jsonl')) out.push(path.join(dir, d.name, e.name));
      }
    }
    return out;
  }

  /** Re-read a session (and its subagents) if anything changed. Returns true if something changed. */
  async refreshFile(file) {
    const a = await this.refreshMain(file);
    const b = await this.refreshSubagents(file);
    return a || b;
  }

  async refreshMain(file) {
    let st;
    try { st = await fsp.stat(file); } catch {
      if (this.sessions.has(file)) {
        const old = this.sessions.get(file);
        this.sessions.delete(file);
        this.byId.delete(old.sessionId);
        return true;
      }
      return false;
    }
    const prev = this.sessions.get(file);
    if (prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs) return false;
    try {
      const s = await readSessionSummary(file);
      this.sessions.set(file, s);
      this.byId.set(s.sessionId, file);
      if (prev && st.size > prev.size) this.emit('file-grew', { sessionId: s.sessionId, file });
      return true;
    } catch (err) {
      console.warn('[store] could not read', file, err.message);
      return false;
    }
  }

  /** Subagent transcripts live in <folder>/<sessionId>/subagents/agent-*.jsonl with a .meta.json beside them. */
  async refreshSubagents(file) {
    const sessionId = path.basename(file, '.jsonl');
    const dir = path.join(path.dirname(file), sessionId, 'subagents');
    let names = [];
    try { names = (await fsp.readdir(dir)).filter((n) => n.startsWith('agent-') && n.endsWith('.jsonl')); } catch { /* none */ }
    const map = this.subs.get(file) || new Map();
    let changed = false;
    const present = new Set();
    for (const name of names) {
      const f = path.join(dir, name);
      present.add(f);
      let st;
      try { st = await fsp.stat(f); } catch { continue; }
      const prev = map.get(f);
      if (prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs) continue;
      try {
        const summary = await readSessionSummary(f, { sidechain: true });
        let meta = {};
        try { meta = JSON.parse(await fsp.readFile(f.replace(/\.jsonl$/, '.meta.json'), 'utf8')); } catch { /* optional */ }
        const id = `${sessionId}:${name.slice(0, -'.jsonl'.length)}`;
        map.set(f, { ...summary, id, parentSessionId: sessionId, meta });
        this.byId.set(id, f);
        this.subFiles.add(f);
        if (prev && st.size > prev.size) this.emit('file-grew', { sessionId: id, file: f });
        changed = true;
      } catch (err) {
        console.warn('[store] could not read subagent', f, err.message);
      }
    }
    for (const [f, e] of map) {
      if (!present.has(f)) { map.delete(f); this.byId.delete(e.id); this.subFiles.delete(f); changed = true; }
    }
    if (map.size) this.subs.set(file, map); else this.subs.delete(file);
    return changed;
  }

  async scan() {
    const appChanged = await this.app.refresh();
    const files = await this.listSessionFiles();
    const seen = new Set(files);
    let changed = appChanged;
    // Limited concurrency keeps the initial scan quick without opening dozens of files at once.
    const queue = [...files];
    const workers = Array.from({ length: 8 }, async () => {
      while (queue.length) if (await this.refreshFile(queue.shift())) changed = true;
    });
    await Promise.all(workers);
    for (const f of [...this.sessions.keys()]) if (!seen.has(f)) { await this.refreshFile(f); changed = true; }
    return changed;
  }

  // ---------- views ----------

  sessionView(s, now = Date.now()) {
    const { status, reason } = computeStatus(s, now);
    const cwd = s.cwd || decodeFolderName(s.folder);
    const { worktree } = this.placeOf(s);
    const app = this.app.lookup(s.sessionId);
    const q = status === 'waiting' ? (s.pending || []).find((x) => x.questions || x.plan != null) : null;
    return {
      id: s.sessionId,
      title: app?.title || s.title,
      app,
      pendingQuestion: q ? { toolUseId: q.id, tool: q.name, questions: q.questions || null, plan: q.plan ?? null } : null,
      cwd,
      currentCwd: s.currentCwd || cwd,
      worktree,
      gitBranch: s.gitBranch && s.gitBranch !== 'HEAD' ? s.gitBranch : null,
      model: s.model || null,
      status,
      reason,
      lastActivity: lastUsed(s),
      preview: s.lastText ? { role: s.lastText.role, text: clip(plain(s.lastText.text), 280) } : null,
      sizeBytes: s.size,
      firstTs: s.firstTs || null,
      parentId: null,
      relation: null,
      subagents: [...(this.subs.get(s.file)?.values() || [])]
        .map((e) => this.subagentView(e, now))
        .sort((a, b) => (a.firstTs || '').localeCompare(b.firstTs || '')),
    };
  }

  subagentView(e, now = Date.now()) {
    const m = e.meta || {};
    const st = m.finished ? { status: 'idle', reason: 'Finished' } : computeStatus(e, now);
    return {
      id: e.id,
      title: m.description || e.title,
      agentType: m.agentType || null,
      model: m.model || e.model || null,
      finished: !!m.finished,
      toolUseId: m.toolUseId || null,
      status: st.status,
      reason: st.reason,
      firstTs: e.firstTs || null,
      lastActivity: lastUsed(e),
      preview: e.lastText ? { role: e.lastText.role, text: clip(plain(e.lastText.text), 200) } : null,
    };
  }

  /**
   * Which session started this one. Claude Code writes a 'derived-from' lineage record:
   * {via:'launch', id:P, started:S} means P launched S; {via:'fork', id:X} means this session forked from X.
   * Ancestors are listed too, so the most recently started launcher is the direct parent.
   */
  parentOf(s, byId) {
    const self = s.sessionId;
    const lin = s.lineage || [];
    const launchers = lin
      .filter((e) => e.via === 'launch' && e.started === self && e.id && e.id !== self && byId.has(e.id))
      .map((e) => byId.get(e.id))
      .filter((p) => !s.firstTs || !p.firstTs || p.firstTs <= s.firstTs)
      .sort((a, b) => (b.firstTs || '').localeCompare(a.firstTs || ''));
    if (launchers.length) return { id: launchers[0].sessionId, relation: 'launched' };
    const forks = lin.filter((e) => e.via === 'fork' && e.id && e.id !== self && byId.has(e.id));
    if (forks.length) return { id: forks.at(-1).id, relation: 'forked' };
    return null;
  }

  /** The folder a chat's project is in, before the user's own joining: { root, worktree }. */
  placeOf(s) {
    const { grouping, keeps } = this.arrange;
    return this.places.of(s.cwd || decodeFolderName(s.folder), { grouping, stays: (root) => keeps(this.projectId(root)) });
  }

  /** The project something saved under an id is shown in now. */
  homeOf(id) { return this.homes.get(id) || id; }

  projects(now = Date.now()) {
    const byId = new Map([...this.sessions.values()].map((s) => [s.sessionId, s]));
    // Folders the user put inside another project, followed to the end. One whose target is gone stands alone again.
    const roots = new Map(); // project id -> folder
    const own = new Map(); // session -> project id
    this.homes = new Map();
    for (const s of this.sessions.values()) {
      const { root } = this.placeOf(s);
      const id = this.projectId(root);
      roots.set(id, root);
      own.set(s, id);
    }
    const parts = new Map(); // project id -> ids of the projects inside it
    for (const id of roots.keys()) {
      let to = id;
      for (const seen = new Set([id]); ;) {
        const next = Object.hasOwn(this.arrange.joined, to) ? this.arrange.joined[to] : null;
        if (!next || !roots.has(next) || seen.has(next)) break;
        seen.add(to = next);
      }
      this.homes.set(id, to);
      if (to !== id) parts.set(to, [...(parts.get(to) || []), id]);
    }
    const rootOf = (s) => roots.get(this.homes.get(own.get(s)));
    const groups = new Map();
    for (const s of this.sessions.values()) {
      const root = rootOf(s);
      if (!groups.has(root)) groups.set(root, []);
      const v = this.sessionView(s, now);
      const parent = this.parentOf(s, byId);
      if (parent) {
        const p = byId.get(parent.id);
        if (rootOf(p) === root) { v.parentId = parent.id; v.relation = parent.relation; }
        else v.origin = { relation: parent.relation, title: p.title, project: baseName(rootOf(p)) };
      }
      groups.get(root).push(v);
    }
    // Break any accidental parent cycles.
    for (const sessions of groups.values()) {
      const ids = new Map(sessions.map((x) => [x.id, x]));
      for (const x of sessions) {
        const seen = new Set([x.id]);
        let cur = x;
        while (cur.parentId) {
          if (seen.has(cur.parentId)) { x.parentId = null; x.relation = null; break; }
          seen.add(cur.parentId);
          cur = ids.get(cur.parentId) || {};
        }
      }
    }
    const list = [];
    for (const [root, sessions] of groups) {
      sessions.sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
      const newest = sessions[0];
      // A live session (waiting/active) outranks the newest one; otherwise the newest decides.
      const live = sessions.filter((x) => x.status === 'waiting' || x.status === 'active')
        .sort((a, b) => STATUS_RANK[b.status] - STATUS_RANK[a.status])[0];
      const lead = live || newest;
      list.push({
        id: this.projectId(root),
        machine: this.machine,
        name: baseName(root),
        path: root,
        parts: (parts.get(this.projectId(root)) || []).map((id) => ({ id, name: baseName(roots.get(id)), path: roots.get(id) })),
        status: lead.status,
        reason: lead.reason,
        leadSessionId: lead.id,
        lastActivity: newest.lastActivity,
        preview: lead.preview || newest.preview,
        sessionCount: sessions.length,
        subagentCount: sessions.reduce((n, x) => n + x.subagents.length, 0),
        worktrees: [...new Set(sessions.map((x) => x.worktree).filter(Boolean))],
        gitBranch: newest.gitBranch,
        sessions,
      });
    }
    list.sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
    return list;
  }

  project(id) {
    return this.projects().find((p) => p.id === id) || null;
  }

  sessionFile(sessionId) {
    return this.byId.get(sessionId) || null;
  }

  isSubagentFile(file) {
    return this.subFiles.has(file);
  }

  /** Compare current views with the last emitted ones; emit changes. */
  emitChanges() {
    const now = Date.now();
    const current = new Set();
    for (const p of this.projects(now)) {
      current.add(p.id);
      const json = JSON.stringify(p);
      if (this.projectViews.get(p.id) !== json) {
        this.projectViews.set(p.id, json);
        this.emit('project', p);
      }
    }
    for (const id of [...this.projectViews.keys()]) {
      if (!current.has(id)) { this.projectViews.delete(id); this.emit('project-removed', id); }
    }
  }

  // ---------- live ----------

  async start() {
    await this.scan();
    for (const p of this.projects()) this.projectViews.set(p.id, JSON.stringify(p));

    for (const dir of this.dirs) this.watch(dir);

    // Safety net: catches missed events, new folders, and time-based status changes.
    this.poller = setInterval(async () => {
      try { await this.scan(); this.emitChanges(); } catch (e) { console.warn('[store] poll failed', e.message); }
    }, POLL_MS);
  }

  watch(dir) {
    if (!fs.existsSync(dir)) return; // polling finds it if it appears later
    try {
      // Recursive fs.watch is native on macOS and Windows.
      const watcher = fs.watch(dir, { recursive: true, persistent: true }, (_ev, filename) => {
        if (!filename) return;
        const name = filename.toString();
        if (!name.endsWith('.jsonl')) return;
        const parts = name.split(/[\\/]/);
        if (parts.length === 2) this.debounce(path.join(dir, name)); // <folder>/<session>.jsonl
        else if (parts.length === 4 && parts[2] === 'subagents') {
          // <folder>/<session>/subagents/agent-x.jsonl: refresh the owning session
          this.debounce(path.join(dir, parts[0], `${parts[1]}.jsonl`));
        }
      });
      watcher.on('error', (e) => console.warn('[store] watcher error, polling only:', e.message));
      this.watchers.push(watcher);
    } catch (e) {
      console.warn('[store] fs.watch unavailable, polling only:', e.message);
    }
  }

  debounce(file) {
    clearTimeout(this.timers.get(file));
    this.timers.set(file, setTimeout(async () => {
      this.timers.delete(file);
      if (await this.refreshFile(file)) this.emitChanges();
    }, DEBOUNCE_MS));
  }

  stop() {
    for (const w of this.watchers) w.close();
    clearInterval(this.poller);
    for (const t of this.timers.values()) clearTimeout(t);
  }
}
