// Pieces shared by the map page and the board page: the live connection, and a lookup of
// everything a transcript panel can open.

export class LiveSocket {
  constructor({ onOpen, onDown, onMessage }) {
    Object.assign(this, { onOpen, onDown, onMessage, sock: null, retry: 0 });
  }

  connect() {
    const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    this.sock = sock;
    sock.onopen = () => { this.retry = 0; this.onOpen?.(); };
    sock.onmessage = (e) => this.onMessage(JSON.parse(e.data));
    sock.onclose = () => {
      this.onDown?.();
      setTimeout(() => this.connect(), Math.min(10000, 500 * 2 ** this.retry++));
    };
  }

  send(msg) { if (this.sock?.readyState === WebSocket.OPEN) this.sock.send(JSON.stringify(msg)); }
  subscribe(sessionId, from) { this.send({ type: 'subscribe', sessionId, from }); }
  unsubscribe(sessionId) { this.send({ type: 'unsubscribe', sessionId }); }
}

/** Panel info for every session and subagent: { byId, byToolUse }. */
export function indexProjects(projects) {
  const byId = new Map();
  const byToolUse = new Map(); // Agent tool_use id -> subagent info
  for (const p of projects) {
    const own = new Map(p.sessions.map((s) => [s.id, s]));
    for (const s of p.sessions) {
      const parent = s.parentId ? own.get(s.parentId) : null;
      byId.set(s.id, {
        kind: 'session', ...s, projectId: p.id, projectName: p.name, projectPath: p.path,
        parent: parent ? { id: parent.id, title: parent.title } : null,
        children: p.sessions.filter((c) => c.parentId === s.id).map((c) => ({ id: c.id, title: c.title })),
      });
      for (const a of s.subagents) {
        const info = { kind: 'subagent', ...a, projectId: p.id, projectName: p.name, sessionId: s.id, sessionTitle: s.title };
        byId.set(a.id, info);
        if (a.toolUseId) byToolUse.set(a.toolUseId, info);
      }
    }
  }
  return { byId, byToolUse };
}

export function boardHref(projectId, sessionId) {
  return `/board/?id=${encodeURIComponent(projectId)}${sessionId ? `&session=${encodeURIComponent(sessionId)}` : ''}`;
}
