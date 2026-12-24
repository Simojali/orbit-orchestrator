// Read-only view of the Claude desktop app's own chat index, used only to link a session file
// to the chat in the app ("Open in Claude"), and to show the app's title.
//
// Each chat has a small JSON file: .../claude-code-sessions/<account>/<org>/local_<id>.json with
// { sessionId: 'local_…', cliSessionId, priorCliSessionIds, title, isArchived }.
// The format is internal to the app and may change, so everything here fails soft.

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export function defaultAppSessionsDir() {
  if (process.env.CLAUDE_APP_SESSIONS_DIR) return process.env.CLAUDE_APP_SESSIONS_DIR;
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude-code-sessions');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Claude', 'claude-code-sessions');
  return path.join(os.homedir(), '.config', 'Claude', 'claude-code-sessions');
}

export class AppIndex {
  constructor(dir = defaultAppSessionsDir()) {
    this.dir = dir;
    this.files = new Map(); // file -> { mtimeMs, entry }
    this.byCli = new Map(); // cli session id -> entry
  }

  async refresh() {
    const found = [];
    const walk = async (d, depth) => {
      let entries = [];
      try { entries = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const p = path.join(d, e.name);
        if (e.isDirectory() && depth < 2) await walk(p, depth + 1);
        else if (e.isFile() && /^local_.*\.json$/.test(e.name)) found.push(p);
      }
    };
    await walk(this.dir, 0);

    let changed = false;
    const present = new Set(found);
    for (const f of found) {
      let st;
      try { st = await fs.stat(f); } catch { continue; }
      const prev = this.files.get(f);
      if (prev && prev.mtimeMs === st.mtimeMs) continue;
      try {
        const o = JSON.parse(await fs.readFile(f, 'utf8'));
        if (!o.sessionId || !o.cliSessionId) continue;
        this.files.set(f, {
          mtimeMs: st.mtimeMs,
          entry: {
            localId: o.sessionId,
            cliIds: [o.cliSessionId, ...(Array.isArray(o.priorCliSessionIds) ? o.priorCliSessionIds : [])].filter((x) => typeof x === 'string'),
            title: typeof o.title === 'string' ? o.title : null,
            archived: !!o.isArchived,
          },
        });
        changed = true;
      } catch { /* half-written or unknown format: skip */ }
    }
    for (const f of [...this.files.keys()]) if (!present.has(f)) { this.files.delete(f); changed = true; }
    if (changed) {
      this.byCli.clear();
      for (const { entry } of this.files.values()) for (const id of entry.cliIds) this.byCli.set(id, entry);
    }
    return changed;
  }

  /** The transcript a chat in the app is writing to now (it can change when a chat is resumed). */
  sessionOf(localId) {
    for (const { entry } of this.files.values()) if (entry.localId === localId) return entry.cliIds[0];
    return null;
  }

  /** App info for a session file id: { link, title, archived } or null. */
  lookup(cliSessionId) {
    const e = this.byCli.get(cliSessionId);
    if (!e) return null;
    return { link: `claude://claude.ai/epitaxy/${e.localId}`, title: e.title, archived: e.archived };
  }
}
