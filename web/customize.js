// The small editor for a project's look, opened from its card on the map. Changes apply at once,
// so the card itself is the preview.

import { $, el } from './util.js';
import { COLORS, autoColor, resolveLook } from './looks.js';
import { miniCover } from './todos.js';
import { setHidden, setHome } from './arrange.js';

const ICONS = ['🎬', '🎨', '📚', '🛠️', '🚀', '💡', '🛒', '💬', '🏠', '🎮', '🧶', '💼', '📈', '🧠', '🎵', '📸', '🕌', '🍿', '🌍', '⭐'];
const MAX_SIDE = 900;

async function put(url, body, type = 'application/json') {
  const r = await fetch(url, { method: 'PUT', headers: { 'Content-Type': type }, body });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Not saved (${r.status})`);
}

/** Shrink a picture to cover size. The original file is not touched. */
async function shrink(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('That file isn’t a picture I can read. Try a PNG, JPG or WebP.'); }
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const c = el('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return new Promise((ok) => c.toBlob(ok, 'image/webp', 0.88));
}

export async function setCoverImage(projectId, file) {
  const blob = await shrink(file);
  await put(`/api/looks/${encodeURIComponent(projectId)}/image`, blob, blob.type);
}

export class Customizer {
  /** getProject(id): current project with its look; anchor(id): the card's rectangle on screen. */
  constructor({ getProject, getProjects, anchor, onClose, onJoined }) {
    Object.assign(this, { getProject, getProjects, anchor, onClose, onJoined, id: null, joining: false });
    this.file = el('input', { type: 'file', accept: 'image/*', hidden: true, onchange: () => { this.upload(this.file.files[0]); this.file.value = ''; } });
    this.root = el('div', { class: 'cz', role: 'dialog', 'aria-label': 'Customize project', hidden: true });
    document.body.append(this.root, this.file);
    document.addEventListener('pointerdown', (e) => { if (this.id && !this.root.contains(e.target)) this.close(); }, true);
    this.root.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); this.close(); } });
    this.root.addEventListener('paste', (e) => {
      const f = [...e.clipboardData.files].find((x) => x.type.startsWith('image/'));
      if (f) { e.preventDefault(); this.upload(f); }
    });
  }

  open(id) {
    this.id = id;
    this.joining = false;
    this.error = '';
    this.render();
    this.root.hidden = false;
    const card = this.anchor(id);
    const w = this.root.offsetWidth;
    const h = this.root.offsetHeight;
    const right = card.right + 12;
    const left = right + w < innerWidth - 12 ? right : card.left - w - 12 > 12 ? card.left - w - 12 : innerWidth - w - 12;
    this.root.style.left = `${Math.max(12, left)}px`;
    this.root.style.top = `${Math.max(66, Math.min(card.top, innerHeight - h - 12))}px`;
    $('button', this.root)?.focus({ preventScroll: true });
  }

  close() {
    if (!this.id) return;
    this.id = null;
    this.root.hidden = true;
    this.onClose?.();
  }

  /** Called when looks change, here or in another tab. Leaves a field alone while it is being typed in. */
  refresh() {
    if (this.id && !this.joining && !this.root.contains(document.activeElement?.closest?.('input'))) this.render();
  }

  async save(patch) {
    try { await put(`/api/looks/${encodeURIComponent(this.id)}`, JSON.stringify(patch)); this.fail(''); } catch (e) { this.fail(e.message); }
  }

  async upload(file) {
    if (!file || !this.id) return;
    try { await setCoverImage(this.id, file); this.fail(''); } catch (e) { this.fail(e.message); }
  }

  fail(message) {
    this.error = message;
    const box = $('.cz-error', this.root);
    if (box) { box.textContent = message; box.hidden = !message; }
  }

  render() {
    const p = this.getProject(this.id);
    if (!p) { this.close(); return; }
    if (this.joining) { this.renderJoin(p); return; }
    const look = p.look || {};
    const cover = look.cover || 'board';
    const now = resolveLook(p);
    const focused = document.activeElement?.dataset?.k;
    const seg = (k, label, on, onclick) => el('button', { type: 'button', class: on ? 'on' : '', 'aria-pressed': String(on), 'data-k': `cover-${k}`, onclick }, label);

    this.root.replaceChildren(...[
      el('div', { class: 'cz-head' }, el('b', { dir: 'auto' }, p.name),
        el('button', { type: 'button', class: 'link', 'data-k': 'done', onclick: () => this.close() }, 'Done')),

      el('label', { class: 'cz-own cz-name' }, 'Name', el('input', {
        type: 'text', value: p.name, maxlength: 60, dir: 'auto', 'data-k': 'name', autocomplete: 'off',
        onchange: (e) => this.save({ name: e.target.value.trim() || null }), // empty: back to the folder's name
        onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
      })),

      el('div', { class: 'cz-label' }, 'Cover'),
      el('div', { class: 'cz-seg' },
        seg('board', 'Board preview', cover === 'board', () => this.save({ cover: 'board' })),
        seg('image', 'Picture', cover === 'image', () => (look.image && cover !== 'image' ? this.save({ cover: 'image' }) : this.file.click())),
        seg('none', 'None', cover === 'none', () => this.save({ cover: 'none' }))),
      cover === 'board' && !p.board?.preview ? el('p', {}, 'This board hasn’t been opened yet, so the card shows its color. Open the board once and its preview appears here.') : null,
      cover === 'image' ? el('div', { class: 'cz-image' },
        el('label', {}, 'Position', el('input', { type: 'range', min: 0, max: 100, value: now.position, 'data-k': 'pos', oninput: (e) => this.position(e.target.value) })),
        el('button', { type: 'button', class: 'link', 'data-k': 'change', onclick: () => this.file.click() }, 'Change picture')) : null,
      cover !== 'image' ? el('p', {}, 'Tip: you can also drop a picture straight onto a card.') : null,

      el('div', { class: 'cz-label' }, 'Color'),
      el('div', { class: 'cz-colors' }, Object.entries(COLORS).map(([name, hex]) => {
        const on = (look.color || autoColor(p.id)) === name;
        return el('button', { type: 'button', class: on ? 'on' : '', 'aria-label': name, 'aria-pressed': String(on), title: name, 'data-k': `c-${name}`, style: { background: hex }, onclick: () => this.save({ color: name }) });
      })),

      el('div', { class: 'cz-label' }, 'Icon'),
      el('div', { class: 'cz-icons' }, ICONS.map((i) => el('button', { type: 'button', class: look.icon === i ? 'on' : '', 'data-k': `i-${i}`, 'aria-pressed': String(look.icon === i), onclick: () => this.save({ icon: look.icon === i ? null : i }) }, i))),
      el('label', { class: 'cz-own' }, 'Any other emoji', el('input', {
        type: 'text', value: look.icon && !ICONS.includes(look.icon) ? look.icon : '', maxlength: 24, 'data-k': 'own', autocomplete: 'off',
        oninput: (e) => {
          const first = [...new Intl.Segmenter().segment(e.target.value.trim())].at(-1)?.segment || null; // the last thing typed wins
          if (first) e.target.value = first;
          this.save({ icon: first });
        },
      })),

      el('div', { class: 'cz-label' }, 'On the map'),
      ...p.parts.map((x) => el('div', { class: 'ar-row' }, el('span', { dir: 'auto', title: x.path }, `Includes ${x.name}`),
        el('button', { type: 'button', class: 'link', 'data-k': `part-${x.id}`, onclick: () => this.run(() => setHome(x.id, null)) }, 'Separate'))),
      el('div', { class: 'cz-map' },
        el('button', { type: 'button', class: 'btn', 'data-k': 'join', onclick: () => { this.joining = true; this.render(); } }, 'Put inside another project'),
        el('button', { type: 'button', class: 'btn', 'data-k': 'hide', onclick: () => this.run(() => setHidden(p.id, true), true) }, 'Hide')),

      el('div', { class: 'cz-foot' }, el('span', { class: 'cz-error', role: 'alert', hidden: !this.error }, this.error),
        Object.keys(look).length ? el('button', { type: 'button', class: 'link', 'data-k': 'reset', onclick: () => this.save({ name: null, color: null, icon: null, cover: null, position: null }) }, 'Reset to default') : null),
    ].filter(Boolean));
    if (focused) this.root.querySelector(`[data-k="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  /** Choose the project this one goes into, by its cover or name. */
  renderJoin(p) {
    const search = el('input', { type: 'text', placeholder: 'Find a project', autocomplete: 'off', 'aria-label': 'Find a project', oninput: () => draw() });
    const grid = el('div', { class: 'pp-grid' });
    const draw = () => {
      const q = search.value.trim().toLowerCase();
      const list = this.getProjects().filter((x) => x.id !== p.id && x.name.toLowerCase().includes(q));
      grid.replaceChildren(...(list.length ? list.map((x) => el('button', {
        type: 'button', class: 'pp-item', title: x.path, onclick: () => this.run(() => setHome(p.id, x.id), true).then((ok) => ok && this.onJoined(x.id)),
      }, miniCover(x), el('span', { dir: 'auto' }, x.name))) : [el('p', {}, 'No project with that name.')]));
    };
    draw();
    this.root.replaceChildren(
      el('div', { class: 'cz-head' }, el('b', { dir: 'auto' }, `Put ${p.name} inside…`), el('button', { type: 'button', class: 'link', onclick: () => { this.joining = false; this.render(); } }, 'Back')),
      el('p', {}, 'Its chats and to-dos move there on the map. No folder changes. Its board is kept and comes back if you separate them.'),
      search, grid, el('span', { class: 'cz-error', role: 'alert', hidden: !this.error }, this.error));
    search.focus({ preventScroll: true });
  }

  async run(fn, close = false) {
    const id = this.id;
    try { await fn(); } catch (e) { this.fail(e instanceof TypeError ? 'Not saved: Orbit isn’t answering.' : e.message); return false; }
    if (close && this.id === id) this.close();
    return true;
  }

  position(v) {
    clearTimeout(this.posTimer);
    this.posTimer = setTimeout(() => this.save({ position: Number(v) }), 60);
  }
}
