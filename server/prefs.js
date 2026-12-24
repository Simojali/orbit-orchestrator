// How the user has arranged the app (project order, view, …). Kept here and not only in the browser,
// because the Claude app's browser pane forgets its storage when it is reopened. File: data/prefs.json
import fs from 'node:fs/promises';
import path from 'node:path';
import { BoardError, ID_RE, writeAtomic } from './boards/store.js';

const ids = (v) => Array.isArray(v) && v.length <= 1000 && v.every((x) => typeof x === 'string' && x.length <= 60);
const RULES = {
  order: ids,
  todoProjects: ids,
  grouping: (v) => ['repo', 'folder'].includes(v), // subfolders of a repository together, or every folder alone
  hidden: ids,
  joined: (v) => !!v && typeof v === 'object' && Object.entries(v).length <= 1000 && Object.entries(v).flat().every((x) => ID_RE.test(x)),
  view: (v) => ['across', 'down', 'boxes'].includes(v),
  boardTheme: (v) => ['light', 'dark'].includes(v),
};

export class PrefStore {
  constructor(file) { this.file = file; this.prefs = {}; this.queue = Promise.resolve(); }

  async load() {
    try { this.prefs = JSON.parse(await fs.readFile(this.file, 'utf8')) || {}; } catch { this.prefs = {}; }
  }

  update(patch) {
    for (const [k, v] of Object.entries(patch || {})) if (!Object.hasOwn(RULES, k) || !RULES[k](v)) throw new BoardError(400, `Bad setting: ${k}`);
    this.prefs = { ...this.prefs, ...patch };
    const run = this.queue.catch(() => {}).then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await writeAtomic(this.file, JSON.stringify(this.prefs));
    });
    this.queue = run;
    return run;
  }
}
