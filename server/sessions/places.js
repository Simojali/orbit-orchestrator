// Which project a chat belongs to, whatever way the user organizes folders. Read-only.
// A chat records the folder it ran in. That folder can be a whole project, a part of a repository,
// or a git worktree somewhere else, and it may be gone by now.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const APP_WORKTREE = /[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)/;
const REMEMBER_MS = 30_000;

/** The same folder can be recorded as "c:\app" and "C:\app\". */
export function tidyPath(p) {
  const s = String(p).replace(/^([a-z]):(?=[\\/])/, (_m, d) => `${d.toUpperCase()}:`);
  return s.length > 3 ? s.replace(/[\\/]+$/, '') : s;
}

/** Claude's own worktrees live inside the project: <project>/.claude/worktrees/<name>. */
export function projectRoot(cwd) {
  const dir = tidyPath(cwd);
  const m = APP_WORKTREE.exec(dir);
  if (!m) return { root: dir, worktree: null };
  return { root: dir.slice(0, m.index), worktree: m[1] };
}

/** Where a worktree's ".git" file points: the main repository's folder, or null if it is not a worktree. */
function mainRepo(dir, gitFile) {
  const to = /^gitdir:\s*(.+?)\s*$/m.exec(gitFile)?.[1];
  if (!to) return null;
  const m = /^(.+)[\\/]worktrees[\\/][^\\/]+$/.exec(path.resolve(dir, to));
  if (!m) return null; // a submodule, for example
  return path.basename(m[1]).startsWith('.') ? path.dirname(m[1]) : m[1]; // app/.git or app/.bare, else app.git itself
}

/** The repository a folder is in: { root, worktree }, or null. A repository of the whole home folder doesn't count. */
export function findRepo(cwd, home = os.homedir()) {
  if (!path.isAbsolute(cwd)) return null; // recorded on another kind of computer
  for (let dir = path.resolve(cwd); dir !== home && dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const git = path.join(dir, '.git');
    let st;
    try { st = fs.statSync(git); } catch { continue; }
    if (st.isDirectory()) return { root: tidyPath(dir), worktree: null };
    let main = null;
    try { main = mainRepo(dir, fs.readFileSync(git, 'utf8')); } catch { /* unreadable: treat as its own */ }
    return main ? { root: tidyPath(main), worktree: path.basename(dir) } : { root: tidyPath(dir), worktree: null };
  }
  return null;
}

/** Remembers answers for a short while: this is asked for every chat, every few seconds. */
export class Places {
  constructor() { this.repos = new Map(); }

  repo(dir) {
    const known = this.repos.get(dir);
    if (known && Date.now() - known.at < REMEMBER_MS) return known.repo;
    const repo = findRepo(dir);
    this.repos.set(dir, { repo, at: Date.now() });
    return repo;
  }

  /** grouping: 'repo' or 'folder'. stays(root): folders that must remain projects of their own. */
  of(cwd, { grouping, stays }) {
    const own = projectRoot(cwd);
    if (grouping !== 'repo' || stays(own.root)) return own;
    const repo = this.repo(own.root);
    return repo ? { root: repo.root, worktree: own.worktree || repo.worktree } : own;
  }
}
