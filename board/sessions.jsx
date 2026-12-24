// Live session cards on the board, and the "Sessions" menu in the top bar.
import React, { useSyncExternalStore } from 'react';
import { LiveSocket, indexProjects } from '../web/live.js';
import { ago, STATUS_LABEL } from '../web/util.js';

/** The project's sessions, kept current over the dashboard's live connection. */
export class LiveProject {
  constructor(id) {
    this.id = id;
    this.project = null;
    this.index = { byId: new Map(), byToolUse: new Map() };
    this.version = 0;
    this.listeners = new Set();
    this.panel = null;
    this.todos = [];
    this.todoPanel = null;
    this.boss = null; // the boss chat, which usually belongs to another project
    this.bossProject = null;
    this.ws = new LiveSocket({
      onOpen: () => this.panel?.resubscribe(),
      onMessage: (m) => {
        if (m.type === 'snapshot') {
          this.setTodos(m.todos);
          this.boss = m.boss || null;
          this.bossProject = m.projects.find((p) => p.sessions.some((s) => s.id === this.boss)) || null;
          this.set(m.projects.find((p) => p.id === id));
        } else if (m.type === 'project') {
          if (m.project.id === this.bossProject?.id) this.bossProject = m.project;
          if (m.project.id === id || m.project.id === this.bossProject?.id) this.set(m.project.id === id ? m.project : this.project);
        }
        else if (m.type === 'todos') this.setTodos(m.todos);
        else if (m.type === 'append') this.panel?.onAppend(m);
      },
    });
    setInterval(() => this.changed(), 30000); // "x min ago"
  }

  setTodos(list) {
    this.todos = list || [];
    this.todoPanel?.setTasks(this.todos);
    this.changed();
  }

  set(project) {
    if (!project) return;
    this.project = project;
    this.index = indexProjects([...new Set([project, this.bossProject])].filter(Boolean));
    const boss = this.index.byId.get(this.boss);
    if (boss) boss.boss = true;
    this.changed();
    const open = this.panel?.cur && this.index.byId.get(this.panel.cur.id);
    if (open) this.panel.updateHeader(open);
  }

  changed() { this.version++; for (const f of this.listeners) f(); }
  subscribe = (f) => { this.listeners.add(f); return () => this.listeners.delete(f); };
  snapshot = () => this.version;
}

export function useLive(live) {
  useSyncExternalStore(live.subscribe, live.snapshot);
  return live.project;
}

export function SessionCard({ live, id }) {
  useLive(live);
  const s = live.index.byId.get(id);
  if (!s) return <div className="scard s-idle"><b>{live.project ? 'Session not found' : 'Loading…'}</b></div>;
  const busy = s.status !== 'idle';
  return (
    <div className={`scard s-${s.status}`}>
      <div className="sc-top"><i /><b dir="auto">{s.title}</b></div>
      <p dir="auto">{busy ? s.reason : s.preview?.text || 'No messages yet'}</p>
      <div className="sc-foot">
        <span>{STATUS_LABEL[s.status]}</span><span>{ago(s.lastActivity)}</span>
        {s.subagents.length > 0 && <span>{s.subagents.length} subagent{s.subagents.length === 1 ? '' : 's'}</span>}
      </div>
    </div>
  );
}

export function SessionsMenu({ live, onBoard, onPick }) {
  const project = useLive(live);
  const list = [...(project?.sessions || [])].sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
  return (
    <div className="smenu">
      {list.map((s) => (
        <button key={s.id} className={`s-${s.status}`} onClick={() => onPick(s.id)}>
          <i /><span className="sm-title" dir="auto">{s.title}</span>
          <span className="sm-meta">{onBoard.has(s.id) ? ago(s.lastActivity) : 'Put back'}</span>
        </button>
      ))}
      {!list.length && <p>No sessions in this project yet.</p>}
    </div>
  );
}
