// Lists of sessions and their agents: the pop-up on a project box, and the agents inside a chat.

import { $, el, ago, STATUS_LABEL } from './util.js';

const isLive = (s) => s === 'active' || s === 'waiting';
const busyFirst = (a, b) => Number(isLive(b.status)) - Number(isLive(a.status)) || b.lastActivity.localeCompare(a.lastActivity);

function row(x, kind, onPick, depth = 0) {
  const state = isLive(x.status) || x.status === 'error' ? x.reason : kind === 'agent' && x.finished ? 'Finished' : STATUS_LABEL[x.status];
  return el('button', { type: 'button', class: `ag-row ag-${kind} s-${x.status}`, 'data-k': x.id, style: { paddingInlineStart: `${10 + depth * 16}px` }, onclick: () => onPick(x.id) },
    el('span', { class: 'dot' }), el('span', { class: 'ag-title', dir: 'auto' }, x.title),
    el('span', { class: 'ag-meta' }, `${state} · ${ago(x.lastActivity)}`));
}

/** Every agent a session started, running ones first. */
export function agentRows(subagents, onPick, depth = 0) {
  return [...subagents].sort(busyFirst).map((a) => row(a, 'agent', onPick, depth));
}

export function agentCount(list) {
  const running = list.filter((a) => isLive(a.status)).length;
  return `${list.length} agent${list.length === 1 ? '' : 's'}${running ? `, ${running} running` : ''}`;
}

/** Changes only when something in the lists would look different. */
export const agentsKey = (list) => JSON.stringify([Math.floor(Date.now() / 60000), list.map((a) => [a.id, a.title, a.status, a.reason, a.finished, a.lastActivity])]);

/** Pop-up on a project box: its sessions, the sessions those started, and everyone's agents. */
export class ProjectPeek {
  constructor({ getProject, anchor, onOpen, onClose }) {
    Object.assign(this, { getProject, anchor, onOpen, onClose, id: null, open_: new Map() });
    this.root = el('div', { class: 'pk', role: 'dialog', hidden: true });
    document.body.append(this.root);
    document.addEventListener('pointerdown', (e) => { if (this.id && !this.root.contains(e.target)) this.close(); }, true);
    this.root.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); this.close(); } });
  }

  open(id) {
    this.id = id;
    this.key = null;
    this.open_.clear();
    this.root.hidden = false;
    this.render();
    const card = this.anchor(id);
    const w = this.root.offsetWidth;
    const h = this.root.offsetHeight;
    const right = card.right + 10;
    const left = right + w < innerWidth - 12 ? right : card.left - w - 10;
    this.root.style.left = `${Math.min(innerWidth - w - 12, Math.max(12, left))}px`;
    this.root.style.top = `${Math.max(66, Math.min(card.top, innerHeight - h - 12))}px`;
    $('.ag-row', this.root)?.focus({ preventScroll: true });
  }

  close() {
    if (!this.id) return;
    this.id = null;
    this.root.hidden = true;
    this.onClose?.();
  }

  refresh() { if (this.id) this.render(); }

  render() {
    const p = this.getProject(this.id);
    if (!p) { this.close(); return; }
    const key = p.sessions.map((s) => agentsKey([s, ...s.subagents])).join() + JSON.stringify([...this.open_]);
    if (key === this.key) return;
    this.key = key;
    const pick = (id) => { this.close(); this.onOpen(id); };
    const ids = new Set(p.sessions.map((s) => s.id));
    const out = [];
    const walk = (s, depth) => {
      out.push(row(s, 'session', pick, depth));
      if (s.subagents.length) {
        const running = s.subagents.some((a) => isLive(a.status));
        const open = this.open_.get(s.id) ?? (running || s.subagents.length <= 4);
        out.push(el('button', {
          type: 'button', class: 'ag-more', 'data-k': `more-${s.id}`, 'aria-expanded': String(open), style: { paddingInlineStart: `${10 + (depth + 1) * 16}px` },
          onclick: () => { this.open_.set(s.id, !open); this.render(); },
        }, el('span', { class: 'ag-caret' }, open ? '▾' : '▸'), agentCount(s.subagents)));
        if (open) out.push(...agentRows(s.subagents, pick, depth + 1));
      }
      for (const c of kids(s.id)) walk(c, depth + 1);
    };
    const kids = (parent) => p.sessions.filter((s) => (ids.has(s.parentId) ? s.parentId : null) === parent).sort(busyFirst);
    kids(null).forEach((s) => walk(s, 0));

    const focused = document.activeElement?.dataset?.k;
    const top = $('.pk-list', this.root)?.scrollTop || 0;
    this.root.setAttribute('aria-label', `Sessions and agents of ${p.name}`);
    this.root.replaceChildren(el('div', { class: 'pk-head', dir: 'auto' }, p.name), el('div', { class: 'pk-list' }, out));
    $('.pk-list', this.root).scrollTop = top;
    if (focused) this.root.querySelector(`[data-k="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }
}
