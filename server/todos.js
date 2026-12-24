// To-dos, each linked to a project. One small file: data/todos.json. Project folders are never touched.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { BoardError, writeAtomic } from './boards/store.js';
import { dayKey } from '../web/todo-rules.js';

const KEEP_DELETED_MS = 7 * 86400_000;

function cleanText(v) {
  const text = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  if (!text) throw new BoardError(400, 'Write what needs doing');
  if (text.length > 300) throw new BoardError(400, 'Keep it under 300 characters');
  return text;
}
function cleanDays(v) {
  if (v == null) return null;
  const days = Array.isArray(v) ? [...new Set(v)].sort() : [];
  if (!days.length || !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) throw new BoardError(400, 'Pick at least one day');
  return days;
}

export class TodoStore {
  constructor(file) {
    this.file = file;
    this.tasks = [];
    this.queue = Promise.resolve();
  }

  async load() {
    let raw;
    try { raw = await fs.readFile(this.file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    try {
      const { tasks } = JSON.parse(raw);
      if (!Array.isArray(tasks)) throw new Error('no tasks');
      this.tasks = tasks.filter((t) => !t.deletedAt || Date.now() - Date.parse(t.deletedAt) < KEEP_DELETED_MS);
    } catch {
      await fs.rename(this.file, `${this.file}.damaged-${Date.now()}`);
      console.warn('[todos] todos.json was damaged; kept a copy and started fresh');
    }
  }

  all() { return this.tasks.filter((t) => !t.deletedAt); }

  async add({ project, text, days }) {
    const task = { id: crypto.randomUUID(), project, text: cleanText(text), created: new Date().toISOString(), days: cleanDays(days), doneAt: null, doneDays: {} };
    this.tasks = [...this.tasks, task];
    await this.save();
    return task;
  }

  /** patch: any of { text, days, done, deleted }. "done" means done for the current day on a repeating task. */
  async update(id, patch) {
    const old = this.tasks.find((t) => t.id === id);
    if (!old) throw new BoardError(404, 'That to-do is gone');
    const t = { ...old, doneDays: { ...old.doneDays } };
    if ('text' in patch) t.text = cleanText(patch.text);
    if ('days' in patch) {
      t.days = cleanDays(patch.days);
      if (!!t.days !== !!old.days) t.doneAt = null;
    }
    const now = new Date().toISOString();
    if ('done' in patch) {
      if (!t.days) t.doneAt = patch.done ? now : null;
      else if (patch.done) t.doneDays[dayKey()] = now;
      else delete t.doneDays[dayKey()];
    }
    if ('deleted' in patch) t.deletedAt = patch.deleted ? now : null;
    this.tasks = this.tasks.map((x) => (x.id === id ? t : x));
    await this.save();
    return t;
  }

  save() {
    const run = this.queue.catch(() => {}).then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await writeAtomic(this.file, JSON.stringify({ tasks: this.tasks }, null, 1));
    });
    this.queue = run;
    return run;
  }
}
