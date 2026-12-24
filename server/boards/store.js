// Idea boards: one per project, stored as plain files under data/boards/<projectId>/.
//   board.json          the drawing (Excalidraw elements), with a revision number
//   files/<id>.<ext>    pictures placed on the board
//   preview             a small picture of the board, drawn by the board page for the map
//   history/<time>.json earlier copies of board.json (a safety net against accidental wipes)
//
// Boards are Orbit's own data. Nothing here touches project folders or Claude session files.

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const ID_RE = /^[a-z]{2,8}-[0-9a-f]{12}$/;
const FILE_ID_RE = /^[\w-]{1,64}$/;
const HISTORY_EVERY_MS = 10 * 60_000;
const HISTORY_KEEP = 30;

export const IMAGE_TYPES = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
  'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/x-icon': 'ico',
};
const TYPE_BY_EXT = Object.fromEntries(Object.entries(IMAGE_TYPES).map(([t, e]) => [e, t]));

export class BoardError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

export class BoardStore {
  constructor(dir) {
    this.dir = dir;
    this.summaries = new Map(); // projectId -> { items, updatedAt }
    this.locks = new Map(); // projectId -> promise, so saves to one board never interleave
  }

  boardDir(id) {
    if (!ID_RE.test(id)) throw new BoardError(400, 'Bad board id');
    return path.join(this.dir, id);
  }

  async load() {
    let names = [];
    try { names = await fs.readdir(this.dir); } catch { return; }
    for (const id of names) {
      if (!ID_RE.test(id)) continue;
      try {
        this.remember(id, await this.read(id));
        const st = await fs.stat(path.join(this.boardDir(id), 'preview')).catch(() => null);
        if (st && this.summaries.has(id)) this.summaries.get(id).preview = Math.round(st.mtimeMs);
      } catch (e) { console.warn('[boards] skipped', id, e.message); }
    }
  }

  remember(id, board) {
    if (!board) return;
    this.summaries.set(id, {
      items: countItems(board.elements), updatedAt: board.updatedAt,
      theme: board.appState?.theme === 'dark' ? 'dark' : 'light', preview: this.summaries.get(id)?.preview || null,
    });
  }

  async savePreview(id, bytes) {
    if (!this.summaries.has(id)) throw new BoardError(404, 'No such board');
    if (!Buffer.isBuffer(bytes) || !sniffImage(bytes)) throw new BoardError(415, 'That is not a picture');
    await writeAtomic(path.join(this.boardDir(id), 'preview'), bytes);
    this.summaries.get(id).preview = Date.now();
  }

  async readPreview(id) {
    try { return await fs.readFile(path.join(this.boardDir(id), 'preview')); } catch (e) { throw e.status ? e : new BoardError(404, 'No preview yet'); }
  }

  summary() {
    return Object.fromEntries(this.summaries);
  }

  /** The stored board, or null if there is none. Unreadable data throws: it must never look like an empty board. */
  async read(id) {
    const file = path.join(this.boardDir(id), 'board.json');
    let raw;
    try { raw = await fs.readFile(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    let board;
    try { board = JSON.parse(raw); } catch { board = null; }
    if (!Array.isArray(board?.elements)) throw new BoardError(500, `This board's file is damaged. Earlier copies are in ${path.join(this.boardDir(id), 'history')}`);
    return board;
  }

  async files(id) {
    let names = [];
    try { names = await fs.readdir(path.join(this.boardDir(id), 'files')); } catch { return []; }
    return names.map((n) => ({ id: path.parse(n).name, mimeType: TYPE_BY_EXT[path.extname(n).slice(1)] })).filter((f) => f.mimeType);
  }

  /** Save a board. baseRev must be the revision the editor loaded, so two open tabs can't overwrite each other. */
  save(id, body, project) {
    return this.locked(id, async () => {
      const dir = this.boardDir(id);
      if (!Array.isArray(body?.elements)) throw new BoardError(400, 'Missing elements');
      const prev = await this.read(id);
      const rev = prev?.rev ?? 0;
      if (body.baseRev !== rev) throw new BoardError(409, 'This board was changed in another tab', { rev });
      const board = {
        rev: rev + 1,
        updatedAt: new Date().toISOString(),
        project,
        elements: body.elements,
        appState: body.appState && typeof body.appState === 'object' ? body.appState : {},
      };
      await fs.mkdir(dir, { recursive: true });
      if (prev) await this.keepCopy(dir, prev, board);
      await writeAtomic(path.join(dir, 'board.json'), JSON.stringify(board));
      this.remember(id, board);
      return { rev: board.rev, updatedAt: board.updatedAt };
    });
  }

  /** Keep the outgoing version if the last kept copy is old enough, or if most of the board just vanished. */
  async keepCopy(dir, prev, next) {
    const hist = path.join(dir, 'history');
    await fs.mkdir(hist, { recursive: true });
    const names = (await fs.readdir(hist)).filter((n) => n.endsWith('.json')).sort();
    const stamp = prev.updatedAt.replace(/[:.]/g, '-');
    const last = names.at(-1);
    const lastMs = last ? (await fs.stat(path.join(hist, last))).mtimeMs : 0;
    const shrunk = countItems(next.elements) < countItems(prev.elements) / 2;
    if (last && Date.now() - lastMs < HISTORY_EVERY_MS && !shrunk) return;
    await writeAtomic(path.join(hist, `${stamp}.json`), JSON.stringify(prev));
    for (const old of names.slice(0, Math.max(0, names.length + 1 - HISTORY_KEEP))) await fs.rm(path.join(hist, old), { force: true });
  }

  async saveFile(id, fileId, mimeType, bytes) {
    const ext = IMAGE_TYPES[mimeType];
    if (!FILE_ID_RE.test(fileId)) throw new BoardError(400, 'Bad file id');
    if (!ext) throw new BoardError(415, 'Only pictures can be placed on a board');
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw new BoardError(400, 'Empty file');
    const dir = path.join(this.boardDir(id), 'files');
    await fs.mkdir(dir, { recursive: true });
    await writeAtomic(path.join(dir, `${fileId}.${ext}`), bytes);
  }

  async filePath(id, fileId) {
    if (!FILE_ID_RE.test(fileId)) throw new BoardError(400, 'Bad file id');
    const hit = (await this.files(id)).find((f) => f.id === fileId);
    if (!hit) throw new BoardError(404, 'No such picture');
    return { file: path.join(this.boardDir(id), 'files', `${fileId}.${IMAGE_TYPES[hit.mimeType]}`), mimeType: hit.mimeType };
  }

  locked(id, fn) {
    const run = (this.locks.get(id) || Promise.resolve()).catch(() => {}).then(fn);
    this.locks.set(id, run);
    return run;
  }
}

/** What the person added: session cards arrive by themselves, and text inside a shape belongs to the shape. */
export function countItems(elements) {
  return elements.filter((e) => !e.isDeleted && !e.customData?.session && !e.customData?.lineage && !(e.type === 'text' && e.containerId)).length;
}

/** Picture type from its first bytes, so a file can't claim to be something it isn't. */
export function sniffImage(b) {
  if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.length > 8 && b.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  return null;
}

export async function writeAtomic(file, data) {
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}
