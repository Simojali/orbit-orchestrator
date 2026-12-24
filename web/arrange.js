// "Projects" in the bottom bar: how folders become projects, and which ones are hidden.
import { $, el, shortPath } from './util.js';
import { call } from './todos.js';

const HOW = {
  repo: ['By repository', 'Work in different folders or worktrees of one git repository shows as one project. Folders you gave a board, cover or to-dos stay on their own.'],
  folder: ['Every folder', 'Every folder you ran Claude in is its own project.'],
};

export const setHidden = (id, hidden) => call('PUT', `/api/projects/${encodeURIComponent(id)}/hidden`, { hidden });
export const setHome = (id, into) => call('PUT', `/api/projects/${encodeURIComponent(id)}/home`, { into });

export class ArrangePanel {
  /** button: opens it. getState(): { arrange, projects: all of them, hidden ones too }. */
  constructor({ button, getState }) {
    Object.assign(this, { button, getState });
    this.root = el('div', { class: 'cz ar', role: 'dialog', 'aria-label': 'Projects', hidden: true });
    document.body.append(this.root);
    button.addEventListener('click', () => (this.root.hidden ? this.open() : this.close()));
    document.addEventListener('pointerdown', (e) => { if (!this.root.contains(e.target) && !button.contains(e.target)) this.close(); }, true);
    this.root.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); this.close(); button.focus(); } });
  }

  open() {
    this.error = '';
    this.root.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.render();
    const b = this.button.getBoundingClientRect();
    this.root.style.left = `${Math.max(12, Math.min(b.right - this.root.offsetWidth, innerWidth - this.root.offsetWidth - 12))}px`;
    $('button', this.root)?.focus({ preventScroll: true });
  }

  close() {
    this.root.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
  }

  refresh() { if (!this.root.hidden) this.render(); }

  async run(fn) {
    try { await fn(); this.error = ''; } catch (e) { this.error = e instanceof TypeError ? 'Not saved: Orbit isn’t answering.' : e.message; }
    this.refresh();
  }

  render() {
    const { arrange, projects } = this.getState();
    const hidden = projects.filter((p) => arrange.hidden.includes(p.id));
    const focused = document.activeElement?.dataset?.k;
    this.root.replaceChildren(...[
      el('div', { class: 'cz-head' }, el('b', {}, 'Projects'), el('button', { type: 'button', class: 'link', 'data-k': 'done', onclick: () => this.close() }, 'Done')),
      el('div', { class: 'cz-label' }, 'Group folders'),
      el('div', { class: 'cz-seg' }, Object.entries(HOW).map(([k, [label]]) => el('button', {
        type: 'button', class: arrange.grouping === k ? 'on' : '', 'aria-pressed': String(arrange.grouping === k), 'data-k': k,
        onclick: () => this.run(() => call('PUT', '/api/arrange', { grouping: k })),
      }, label))),
      el('p', {}, HOW[arrange.grouping][1]),
      el('p', {}, 'To put one project inside another, or hide it, use the pencil on its card.'),
      hidden.length ? el('div', { class: 'cz-label' }, 'Hidden') : null,
      ...hidden.map((p) => el('div', { class: 'ar-row' }, el('span', { dir: 'auto', title: p.path }, p.name),
        el('button', { type: 'button', class: 'link', 'data-k': p.id, onclick: () => this.run(() => setHidden(p.id, false)) }, 'Show again'))),
      el('div', { class: 'cz-label' }, 'Reading chats from'),
      ...arrange.sources.map((s) => el('div', { class: 'ar-row' }, el('span', { class: 'mono', title: s.dir }, shortPath(s.dir)), s.found ? null : el('span', { class: 'ar-off' }, 'not found'))),
      this.error ? el('div', { class: 'cz-error', role: 'alert' }, this.error) : null,
    ].filter(Boolean));
    if (focused) this.root.querySelector(`[data-k="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }
}

/** What the map says when there is nothing on it. */
export function emptyNote({ arrange, projects }) {
  if (projects.length) return el('div', { class: 'nothing' }, el('h2', {}, 'Every project is hidden'), el('p', {}, 'Open “Projects” in the bottom bar to show them again.'));
  return el('div', { class: 'nothing' }, el('h2', {}, 'No Claude Code chats here yet'),
    el('p', {}, 'Start a chat in Claude Code and its project appears here by itself. Orbit is looking in:'),
    el('ul', {}, arrange.sources.map((s) => el('li', { class: 'mono' }, shortPath(s.dir)))),
    el('p', {}, 'Kept somewhere else? Set CLAUDE_PROJECTS_DIR in Orbit’s .env file and restart it.'));
}
