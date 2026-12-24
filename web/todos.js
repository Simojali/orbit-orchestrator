// The to-do panel: today's tasks for every project, or for one.
import { $, el } from './util.js';
import { resolveLook, initials } from './looks.js';
import { savePref } from './prefs.js';
import { boardHref } from './live.js';
import { DAY_NAMES, EVERY_DAY, dayKey, habitNote, isDone, isDue, repeatText, todayList } from './todo-rules.js';

const WEEK = [1, 2, 3, 4, 5, 6, 0]; // Monday first
const icon = (d) => `<svg viewBox="0 0 14 14" aria-hidden="true"><path d="${d}"/></svg>`;

export async function call(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Not saved (${r.status})`);
  return r.json();
}

/** Once / Every day, with the days to pick from. get() gives null or a list of weekdays. */
export function repeatPicker(days, onChange = () => {}, { days: pickDays = true } = {}) {
  let value = days ? [...days] : null;
  const root = el('div', { class: 'td-repeat' });
  const draw = (focus) => {
    const set = (v, k) => { value = v; draw(k); onChange(); };
    const mode = (k, label, on, v) => el('button', { type: 'button', 'data-k': k, 'aria-pressed': String(on), onclick: () => set(v, k) }, label);
    root.replaceChildren(
      el('div', { class: 'td-seg' }, mode('once', 'Once', !value, null), mode('daily', 'Every day', !!value, value || [...EVERY_DAY])),
      ...(value && pickDays ? [el('div', { class: 'td-days', role: 'group', 'aria-label': 'Days' }, WEEK.map((d) => el('button', {
        type: 'button', 'data-k': `d${d}`, title: DAY_NAMES[d], 'aria-label': DAY_NAMES[d], 'aria-pressed': String(value.includes(d)),
        onclick: () => { const next = value.includes(d) ? value.filter((x) => x !== d) : [...value, d]; if (next.length) set(next, `d${d}`); },
      }, DAY_NAMES[d][0])))] : []));
    if (focus) root.querySelector(`[data-k="${focus}"]`)?.focus();
  };
  draw();
  return { root, get: () => value, set: (v) => { value = v; draw(); } };
}

/** The project's cover, small. */
export function miniCover(p) {
  const look = resolveLook(p);
  return look.src ? el('img', { src: look.src, alt: '', class: look.mode === 'board' && look.theme === 'light' ? 'light' : '' })
    : el('span', { class: 'td-mark', style: { background: look.color } }, look.icon || initials(p.name));
}

const PICKED_KEY = 'orchestrator.todoProjects'; // projects last given a to-do, newest first

/** Choose a project by its cover, or by typing part of its name. */
class ProjectPicker {
  constructor({ onPick }) {
    this.onPick = onPick;
    this.projects = [];
    this.at = 0;
    try { this.picked = JSON.parse(localStorage.getItem(PICKED_KEY)) || []; } catch { this.picked = []; }
    this.value = this.picked[0] || '';
    this.$button = el('button', { type: 'button', class: 'pp-button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => (this.$pop.hidden ? this.open() : this.close(true)) });
    this.$search = el('input', { type: 'text', placeholder: 'Find a project', autocomplete: 'off', 'aria-label': 'Find a project', oninput: () => { this.at = 0; this.draw(); } });
    this.$grid = el('div', { class: 'pp-grid', role: 'listbox', 'aria-label': 'Projects' });
    this.$pop = el('div', { class: 'pp-pop', role: 'dialog', 'aria-label': 'Choose a project', hidden: true, onkeydown: (e) => this.key(e) }, this.$search, this.$grid);
    this.root = el('div', { class: 'pp' }, this.$button);
    document.addEventListener('pointerdown', (e) => { if (!this.$pop.hidden && !this.$pop.contains(e.target) && !this.root.contains(e.target)) this.close(); }, true);
  }

  setProjects(projects) {
    this.projects = projects;
    if (this.value && !projects.some((p) => p.id === this.value)) this.value = '';
    this.drawButton();
  }

  set(id) { this.value = id || ''; this.drawButton(); }

  /** Remember where a to-do was added, so that project leads the grid next time. */
  used(id) {
    this.picked = [id, ...this.picked.filter((x) => x !== id)].slice(0, 6);
    savePref('todoProjects', this.picked);
  }

  drawButton() {
    const p = this.projects.find((x) => x.id === this.value);
    this.$button.replaceChildren(...(p ? [miniCover(p), el('span', { class: 'pp-name', dir: 'auto' }, p.name)] : [el('span', { class: 'pp-name' }, 'Choose a project')]), el('span', { class: 'pp-caret', 'aria-hidden': 'true' }, '▴'));
    this.$button.setAttribute('aria-label', p ? `Project: ${p.name}. Change` : 'Choose a project');
  }

  list() {
    const q = this.$search.value.trim().toLowerCase();
    const rank = (p) => { const i = this.picked.indexOf(p.id); return i < 0 ? 99 : i; };
    return this.projects.filter((p) => p.name.toLowerCase().includes(q))
      .sort((a, b) => (q ? Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)) : 0) || rank(a) - rank(b) || b.lastActivity.localeCompare(a.lastActivity));
  }

  draw() {
    const list = this.list();
    this.at = Math.max(0, Math.min(this.at, list.length - 1));
    this.$grid.replaceChildren(...(list.length ? list.map((p, i) => el('button', {
      type: 'button', tabindex: '-1', role: 'option', 'aria-selected': String(p.id === this.value), class: `pp-item${i === this.at ? ' at' : ''}`, title: p.name,
      onclick: () => this.choose(p.id),
    }, miniCover(p), el('span', { dir: 'auto' }, p.name))) : [el('p', {}, 'No project with that name.')]));
    this.$grid.querySelector('.at')?.scrollIntoView({ block: 'nearest' });
  }

  open() {
    this.$search.value = '';
    this.at = 0;
    this.$pop.hidden = false;
    this.$button.setAttribute('aria-expanded', 'true');
    this.draw();
    this.$grid.scrollTop = 0;
    this.$search.focus({ preventScroll: true });
  }

  close(focus = false) {
    this.$pop.hidden = true;
    this.$button.setAttribute('aria-expanded', 'false');
    if (focus) this.$button.focus({ preventScroll: true });
  }

  choose(id) { this.set(id); this.close(); this.onPick(); }

  key(e) {
    e.stopPropagation();
    if (e.key === 'Escape') { this.close(true); return; }
    if (e.key === 'Enter') { e.preventDefault(); const p = this.list()[this.at]; if (p) this.choose(p.id); return; }
    const cols = getComputedStyle(this.$grid).gridTemplateColumns.split(' ').length;
    const typing = this.$search.value !== ''; // left/right move in the text once there is some
    const step = { ArrowDown: cols, ArrowUp: -cols, ArrowRight: typing ? 0 : 1, ArrowLeft: typing ? 0 : -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const n = this.list().length;
    if (this.at + step >= 0 && this.at + step < n) { this.at += step; this.draw(); }
  }
}

export class TodoPanel {
  /** getProjects(): projects in map order. fixed: a project id, on that project's own board. */
  constructor({ getProjects, fixed = null, onClose }) {
    Object.assign(this, { getProjects, fixed, onClose, tasks: [], isOpen: false, project: fixed, editing: null });
    this.$list = el('div', { class: 'td-list' });
    this.$head = el('div', { class: 'td-headtext' });
    this.$note = el('div', { class: 'td-note', role: 'status', hidden: true });
    this.form = this.makeForm();
    this.root = el('aside', { class: 'panel td', 'aria-hidden': 'true', 'aria-label': 'To-do list' },
      el('header', { class: 'td-head' }, this.$head,
        el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => this.close(), html: '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>' })),
      this.$list, this.$note, this.form);
    document.body.append(this.root);
    void this.root.offsetWidth;
    setInterval(() => { if (this.isOpen && this.day !== dayKey()) this.render(); }, 30000); // a new day starts by itself
  }

  makeForm() {
    this.$text = el('input', { type: 'text', placeholder: 'Add a to-do', maxlength: 300, dir: 'auto', autocomplete: 'off', 'aria-label': 'New to-do' });
    this.picker = this.fixed ? null : new ProjectPicker({ onPick: () => this.$text.focus({ preventScroll: true }) });
    this.repeat = repeatPicker(null);
    return el('form', {
      class: 'td-form',
      onsubmit: async (e) => {
        e.preventDefault();
        const text = this.$text.value.trim();
        if (!text) return;
        const project = this.fixed || this.picker.value;
        if (!project) { this.picker.open(); return; }
        if (await this.run(() => call('POST', '/api/todos', { project, text, days: this.repeat.get() }))) { this.picker?.used(project); this.$text.value = ''; this.$text.focus(); }
      },
    }, el('div', { class: 'td-line' }, this.$text, el('button', { class: 'btn primary' }, 'Add')), el('div', { class: 'td-line' }, this.picker?.root, this.repeat.root), this.picker?.$pop);
  }

  setTasks(tasks) { this.tasks = tasks || []; if (this.isOpen) this.render(); }

  /** edit: a to-do to open straight away. */
  open(project = null, edit = null) {
    this.project = this.fixed || project;
    this.isOpen = true;
    if (this.$list.contains(document.activeElement)) document.activeElement.blur();
    this.editing = edit;
    this.render();
    if (this.project) this.picker?.set(this.project);
    this.root.classList.add('open');
    this.root.setAttribute('aria-hidden', 'false');
    ((edit && $('.td-editor input', this.$list)) || this.$text).focus({ preventScroll: true });
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.root.classList.remove('open');
    this.root.setAttribute('aria-hidden', 'true');
    this.onClose?.();
  }

  async run(fn) {
    try { await fn(); this.say(''); return true; } catch (e) { this.say(e instanceof TypeError ? 'Not saved: Orbit isn’t answering.' : e.message); return false; }
  }

  say(text, undo) {
    clearTimeout(this.noteTimer);
    this.$note.hidden = !text;
    this.$note.replaceChildren(text, ...(undo ? [el('button', { type: 'button', class: 'link', onclick: () => { this.say(''); undo(); } }, 'Undo')] : []));
    if (undo) this.noteTimer = setTimeout(() => this.say(''), 8000);
  }

  patch(t, body) { return this.run(() => call('PATCH', `/api/todos/${t.id}`, body)); }

  render() {
    const day = this.day = dayKey();
    const projects = this.getProjects();
    const { open, done } = todayList(this.tasks, day, this.project);
    const total = open.length + done.length;
    const one = this.project && projects.find((p) => p.id === this.project);

    this.$head.replaceChildren(
      el('h2', {}, one ? el('span', { dir: 'auto' }, one.name) : 'Today'),
      el('p', {}, [new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }), total ? (open.length ? `${done.length} of ${total} done` : 'all done') : null].filter(Boolean).join(' · ')),
      ...(one && !this.fixed ? [el('button', { type: 'button', class: 'link', onclick: () => { this.project = null; this.render(); } }, 'See all projects')] : []));

    this.picker?.setProjects(projects);

    const groups = one ? [one] : projects;
    const out = [];
    for (const p of groups) {
      const rows = [...open, ...done].filter((t) => t.project === p.id);
      const later = this.tasks.filter((t) => t.project === p.id && t.days && !isDue(t, day));
      if (!rows.length && !(one && later.length)) continue;
      out.push(el('section', { class: 'td-group' }, one ? null : this.groupHead(p, rows), rows.map((t) => this.row(t, day)),
        one && later.length ? [el('h3', {}, 'Other days'), ...later.map((t) => this.row(t, day, true))] : null));
    }
    if (!out.length) out.push(el('p', { class: 'td-empty' }, one ? 'Nothing for this project yet. Add something you want to remember, once or every day.' : 'Nothing to do yet. Add your first to-do below and link it to a project.'));

    const focus = document.activeElement?.closest?.('.td-list') ? document.activeElement.dataset.k : null;
    const top = this.$list.scrollTop;
    const typing = this.editing && this.$list.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && document.activeElement.type === 'text';
    if (typing) return; // don't redraw under the user's fingers; the next change draws it
    this.$list.replaceChildren(...out);
    this.$list.scrollTop = top;
    if (focus) this.$list.querySelector(`[data-k="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }

  groupHead(p, rows) {
    const left = rows.filter((t) => !isDone(t, this.day)).length;
    return el('header', { class: 'td-group-head' },
      miniCover(p),
      el('a', { href: boardHref(p.id), dir: 'auto', title: 'Open the board' }, p.name),
      el('span', {}, left ? `${left} left` : 'Done'));
  }

  row(t, day, later = false) {
    if (this.editing === t.id) return this.editor(t);
    const done = !later && isDone(t, day);
    const note = later ? null : habitNote(t, day);
    return el('div', { class: `td-row${done ? ' done' : ''}` },
      el('label', {}, el('input', {
        type: 'checkbox', checked: done, disabled: later, 'data-k': `c-${t.id}`,
        onchange: async (e) => { if (!(await this.patch(t, { done: e.target.checked }))) e.target.checked = done; },
      }), el('span', { class: 'td-text', dir: 'auto' }, t.text)),
      t.days ? el('span', { class: 'td-meta' }, el('span', {}, repeatText(t.days)), note ? el('span', { class: note.missed ? 'missed' : 'streak' }, note.text) : null) : null,
      el('button', { type: 'button', class: 'td-edit', 'aria-label': `Edit: ${t.text}`, title: 'Edit', 'data-k': `e-${t.id}`, onclick: () => { this.editing = t.id; this.render(); $('.td-editor input', this.$list)?.focus(); }, html: icon('M2.5 11.5l.6-2.6 6-6a1.2 1.2 0 0 1 1.7 0l.3.3a1.2 1.2 0 0 1 0 1.7l-6 6z') }));
  }

  editor(t) {
    const text = el('input', { type: 'text', value: t.text, maxlength: 300, dir: 'auto', 'aria-label': 'To-do' });
    const repeat = repeatPicker(t.days);
    const stop = () => { document.activeElement?.blur(); this.editing = null; this.render(); };
    return el('form', {
      class: 'td-editor',
      onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); stop(); } },
      onsubmit: async (e) => { e.preventDefault(); if (await this.patch(t, { text: text.value, days: repeat.get() })) stop(); },
    }, text, repeat.root, el('div', { class: 'td-line' },
      el('button', { type: 'button', class: 'link td-del', onclick: async () => { if (await this.patch(t, { deleted: true })) { stop(); this.say('To-do deleted. ', () => this.patch(t, { deleted: false })); } } }, 'Delete'),
      el('span', { class: 'td-gap' }), el('button', { type: 'button', class: 'btn', onclick: stop }, 'Cancel'), el('button', { class: 'btn primary' }, 'Save')));
  }
}
