// How each project looks on the map: its color, icon and cover. Stored as data/looks/looks.json plus
// one cover picture per project (data/looks/<projectId>.img). Project folders are never touched.

import fs from 'node:fs/promises';
import path from 'node:path';
import { BoardError, ID_RE, sniffImage, writeAtomic } from './boards/store.js';
import { COLORS } from '../web/looks.js';

const COVERS = new Set(['board', 'image', 'none']);

export class LookStore {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'looks.json');
    this.looks = {};
    this.queue = Promise.resolve();
  }

  async load() {
    let raw;
    try { raw = await fs.readFile(this.file, 'utf8'); } catch { return; }
    try { this.looks = JSON.parse(raw); } catch {
      // Keep the damaged file for repair instead of silently replacing it on the next change.
      await fs.rename(this.file, `${this.file}.damaged-${Date.now()}`);
      console.warn('[looks] looks.json was damaged; kept a copy and started fresh');
    }
  }

  all() { return this.looks; }

  /** patch: { name, color, icon, cover, position }; null clears a value back to its default. */
  update(id, patch) {
    if (!ID_RE.test(id)) throw new BoardError(400, 'Bad project id');
    const next = { ...this.looks[id] };
    const put = (key, ok) => {
      if (!(key in patch)) return;
      if (patch[key] === null || patch[key] === '') delete next[key];
      else if (ok(patch[key])) next[key] = patch[key];
      else throw new BoardError(400, `Bad ${key}`);
    };
    put('color', (v) => typeof v === 'string' && Object.hasOwn(COLORS, v));
    if (typeof patch.name === 'string') patch = { ...patch, name: patch.name.replace(/\s+/g, ' ').trim() };
    put('name', (v) => typeof v === 'string' && v.length <= 60);
    put('icon', (v) => typeof v === 'string' && v.length <= 24);
    put('cover', (v) => COVERS.has(v) && (v !== 'image' || !!next.image));
    put('position', (v) => Number.isFinite(v) && v >= 0 && v <= 100);
    return this.commit(id, next);
  }

  async saveImage(id, bytes) {
    if (!ID_RE.test(id)) throw new BoardError(400, 'Bad project id');
    if (!Buffer.isBuffer(bytes) || !sniffImage(bytes)) throw new BoardError(415, 'That is not a picture');
    await fs.mkdir(this.dir, { recursive: true });
    await writeAtomic(path.join(this.dir, `${id}.img`), bytes);
    const { position, ...rest } = this.looks[id] || {};
    return this.commit(id, { ...rest, cover: 'image', image: Date.now() });
  }

  async readImage(id) {
    if (!ID_RE.test(id)) throw new BoardError(400, 'Bad project id');
    try { return await fs.readFile(path.join(this.dir, `${id}.img`)); } catch { throw new BoardError(404, 'No cover picture'); }
  }

  commit(id, look) {
    this.looks = { ...this.looks, [id]: look };
    if (!Object.keys(look).length) delete this.looks[id];
    const run = this.queue.catch(() => {}).then(async () => {
      await fs.mkdir(this.dir, { recursive: true });
      await writeAtomic(this.file, JSON.stringify(this.looks, null, 1));
    });
    this.queue = run;
    return run.then(() => look);
  }
}
