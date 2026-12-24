// Chat panel: read-only transcript of a session or subagent, paged and live-updating.

import { agentCount, agentRows, agentsKey } from './agents.js';
import { $, el, md, fullTime, ago, shortPath, STATUS_LABEL } from './util.js';

const LETTERS = 'ABCDEFGHIJ';

/** Is this option among the recorded answer? Multi-select answers are joined with ", ". */
function isChosen(answer, label) {
  if (answer == null) return false;
  return answer === label || String(answer).split(', ').includes(label);
}

/**
 * A question card like the Claude app's: lettered options, descriptions, a Recommended badge.
 * answers: { [question]: chosenLabel } once answered; pending: still waiting for you.
 */
export function questionCard(questions, { answers = null, pending = false, appLink = null } = {}) {
  const card = el('div', { class: `qcard${pending ? ' pending' : ''}${answers ? ' answered' : ''}` });
  for (const q of questions || []) {
    const answer = answers ? answers[q.question] : null;
    const opts = (q.options || []).map((o, i) => {
      const recommended = /\(Recommended\)\s*$/.test(o.label);
      const label = o.label.replace(/\s*\(Recommended\)\s*$/, '');
      const chosen = isChosen(answer, o.label);
      return el('li', { class: `q-opt${chosen ? ' chosen' : ''}` },
        el('span', { class: 'q-letter' }, chosen ? '✓' : LETTERS[i] || '•'),
        el('div', { class: 'q-body' },
          el('div', { class: 'q-label' }, el('span', { dir: 'auto' }, label), recommended ? el('span', { class: 'q-badge' }, 'Recommended') : null),
          o.description ? el('div', { class: 'q-desc', dir: 'auto' }, o.description) : null));
    });
    const matched = (q.options || []).some((o) => isChosen(answer, o.label));
    if (answer != null && !matched) {
      opts.push(el('li', { class: 'q-opt chosen' }, el('span', { class: 'q-letter' }, '✓'),
        el('div', { class: 'q-body' }, el('div', { class: 'q-label' }, 'Something else'), el('div', { class: 'q-desc', dir: 'auto' }, answer))));
    } else if (pending) {
      opts.push(el('li', { class: 'q-opt other' }, el('span', { class: 'q-letter' }, LETTERS[opts.length] || '•'), el('div', { class: 'q-body' }, el('div', { class: 'q-label' }, 'Something else'))));
    }
    card.append(
      q.header ? el('div', { class: 'q-head' }, q.header, q.multiSelect ? ' · choose any' : '') : null,
      el('div', { class: 'q-text', dir: 'auto' }, q.question),
      el('ol', { class: 'q-options' }, opts));
  }
  if (pending) card.append(answerBar(appLink));
  else if (!answers) card.append(el('div', { class: 'q-foot muted' }, 'Not answered'));
  return card;
}

function answerBar(appLink) {
  return el('div', { class: 'q-foot' },
    appLink ? el('a', { class: 'btn primary', href: appLink }, 'Answer in Claude') : null,
    el('span', { class: 'muted' }, appLink
      ? 'This chat runs in the Claude app, so the answer is given there.'
      : 'Answer this in the app where the session runs.'));
}

export function planCard(plan, { pending = false, appLink = null, approved = null } = {}) {
  return el('div', { class: `qcard plan${pending ? ' pending' : ''}` },
    el('div', { class: 'q-head' }, pending ? 'Plan waiting for your approval' : approved === false ? 'Plan (not approved)' : 'Plan'),
    el('div', { class: 'text', dir: 'auto', html: md(plan || '') }),
    pending ? answerBar(appLink) : null);
}

/** The panel's empty shell, added to the page that wants one. */
export function panelElement() {
  return el('aside', { class: 'panel', 'aria-hidden': 'true', 'aria-label': 'Transcript', html: `
    <header class="p-head">
      <div class="p-headtext">
        <div class="p-crumbs"></div>
        <h2 class="p-title"></h2>
        <div class="p-status"></div>
        <div class="p-meta"></div>
      </div>
      <a class="p-board btn" hidden title="Show this session on its project's board">Board</a>
      <button class="p-resume btn" type="button" hidden title="Copies the command that continues this chat in a terminal">Copy resume command</button>
      <a class="p-open btn" hidden title="Open this chat in the Claude app">Open in Claude</a>
      <button class="p-close icon-btn" aria-label="Close">
        <svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>
      </button>
    </header>
    <details class="p-agents" hidden><summary></summary><div class="p-agents-list"></div></details>
    <div class="p-tools">
      <label class="toggle"><input type="checkbox" class="p-thinking" /> Show thinking</label>
      <span class="ro">Read-only</span>
    </div>
    <div class="p-pending" hidden></div>
    <div class="p-chat">
      <button class="p-earlier" hidden>Load earlier messages</button>
      <div class="p-messages"></div>
    </div>
    <button class="p-jump" hidden>New messages</button>
  ` });
}

/** Quoted so that a folder's name can only ever be a folder's name. */
export function resumeCommand({ id, cwd }) {
  if (!/^[\w-]+$/.test(id) || !cwd || /[\r\n]/.test(cwd)) return null;
  const windows = /^([A-Za-z]:|\\\\)/.test(cwd);
  return windows ? `cd '${cwd.replaceAll("'", "''")}'; claude --resume ${id}` : `cd '${cwd.replaceAll("'", "'\\''")}' && claude --resume ${id}`;
}

export class ChatPanel {
  constructor(root, { ws, findSubagentByToolUse, onNavigate, onClose, boardHref = null }) {
    this.root = root;
    this.ws = ws;
    this.findSubagentByToolUse = findSubagentByToolUse;
    this.onNavigate = onNavigate;
    this.onClose = onClose;
    this.boardHref = boardHref; // (info) => link, on pages where a board is somewhere else
    this.cur = null; // { id, kind, before, liveFrom, toolEls }

    this.$crumbs = $('.p-crumbs', root);
    this.$title = $('.p-title', root);
    this.$status = $('.p-status', root);
    this.$meta = $('.p-meta', root);
    this.$chat = $('.p-chat', root);
    this.$msgs = $('.p-messages', root);
    this.$earlier = $('.p-earlier', root);
    this.$jump = $('.p-jump', root);
    this.$thinking = $('.p-thinking', root);
    this.$open = $('.p-open', root);
    this.$resume = $('.p-resume', root);
    this.$board = $('.p-board', root);
    this.$agents = $('.p-agents', root);
    this.$pending = $('.p-pending', root);

    $('.p-close', root).addEventListener('click', () => this.close());
    this.$resume.addEventListener('click', () => this.copyResume());
    this.$earlier.addEventListener('click', () => this.loadEarlier());
    this.$jump.addEventListener('click', () => { this.scrollBottom(); this.$jump.hidden = true; });
    this.$chat.addEventListener('scroll', () => { if (this.distanceFromBottom() < 40) this.$jump.hidden = true; });
    const applyThinking = () => this.$chat.classList.toggle('hide-thinking', !this.$thinking.checked);
    this.$thinking.addEventListener('change', applyThinking);
    applyThinking();
  }

  get isOpen() { return !!this.cur; }

  /** info: { kind, id, title, status, reason, projectName, projectPath, sessionTitle, sessionId, relation, parent, origin, lastActivity, agentType, model } */
  async open(info) {
    if (this.cur?.id === info.id) { this.updateHeader(info); return; }
    if (this.cur) this.ws.unsubscribe(this.cur.id);
    const cur = { id: info.id, kind: info.kind, before: null, liveFrom: null, toolEls: new Map() };
    this.cur = cur;
    this.root.classList.add('open');
    this.root.setAttribute('aria-hidden', 'false');
    this.updateHeader(info);

    this.$msgs.replaceChildren(el('div', { class: 'p-loading' }, 'Loading…'));
    this.$earlier.hidden = true;
    this.$jump.hidden = true;
    const res = await fetch(`/api/sessions/${encodeURIComponent(info.id)}/messages?limit=80`);
    if (this.cur !== cur) return;
    if (!res.ok) { this.$msgs.replaceChildren(el('div', { class: 'p-loading' }, 'Could not load this transcript.')); return; }
    const page = await res.json();
    this.$msgs.replaceChildren();
    if (!page.items.length) this.$msgs.append(el('div', { class: 'p-loading' }, 'No messages yet.'));
    this.append(page.items, 'end');
    cur.before = page.before;
    cur.liveFrom = page.liveFrom;
    this.$earlier.hidden = page.before == null;
    this.scrollBottom();
    this.ws.subscribe(info.id, page.liveFrom);
  }

  async copyResume() {
    let done = 'Copied';
    try { await navigator.clipboard.writeText(this.resume); } catch { done = 'Could not copy'; }
    this.$resume.textContent = done;
    clearTimeout(this.resumeTimer);
    this.resumeTimer = setTimeout(() => { this.$resume.textContent = 'Copy resume command'; }, 2000);
  }

  updateHeader(info) {
    const crumbs = [el('span', {}, info.projectName)];
    if (info.kind === 'subagent') {
      crumbs.push(el('span', { class: 'sep' }, '/'),
        el('button', { class: 'link', onclick: () => this.onNavigate(info.sessionId) }, info.sessionTitle));
    }
    this.$crumbs.replaceChildren(...crumbs);
    this.$title.textContent = info.title;
    this.$title.dir = 'auto';
    this.$status.className = `p-status s-${info.status}`;
    this.$status.textContent = info.status === 'idle' ? `${info.reason || 'Idle'} · ${ago(info.lastActivity)}` : `${STATUS_LABEL[info.status]} · ${info.reason}`;

    const meta = [];
    if (info.kind === 'subagent') meta.push(el('span', {}, ['Subagent', info.agentType, info.model].filter(Boolean).join(' · ')));
    if (info.parent) {
      meta.push(el('span', {}, `${info.relation === 'forked' ? 'Forked' : 'Launched'} from `,
        el('button', { class: 'link', onclick: () => this.onNavigate(info.parent.id) }, info.parent.title)));
    }
    if (info.origin) meta.push(el('span', {}, `${info.origin.relation === 'forked' ? 'Forked' : 'Launched'} from “${info.origin.title}” in ${info.origin.project}`));
    if (info.children?.length) {
      meta.push(el('span', {}, `Started ${info.children.length} session${info.children.length === 1 ? '' : 's'}: `,
        ...info.children.flatMap((c, i) => [i ? ', ' : '', el('button', { class: 'link', onclick: () => this.onNavigate(c.id) }, c.title)])));
    }
    if (info.kind === 'session' && info.cwd) meta.push(el('span', { class: 'mono' }, shortPath(info.currentCwd || info.cwd)));
    this.$meta.replaceChildren(...meta);

    // The agents this session started, each one readable.
    const agents = info.subagents || [];
    this.$agents.hidden = !agents.length;
    const agKey = info.id + agentsKey(agents);
    if (this.$agents._key !== agKey) {
      if (this.$agents._for !== info.id) this.$agents.open = false;
      this.$agents._key = agKey;
      this.$agents._for = info.id;
      $('summary', this.$agents).textContent = agentCount(agents);
      const list = $('.p-agents-list', this.$agents);
      const top = list.scrollTop;
      list.replaceChildren(...agentRows(agents, (id) => this.onNavigate(id)));
      list.scrollTop = top;
    }

    this.$board.hidden = !this.boardHref;
    if (this.boardHref) this.$board.href = this.boardHref(info);

    const link = info.app?.link || null;
    this.$open.hidden = !link;
    if (link) this.$open.href = link;
    this.$open.textContent = info.boss ? 'Write to the boss' : 'Open in Claude';
    this.$open.classList.toggle('primary', !!info.boss);
    // A chat that isn't in the Claude app was started in a terminal or editor: continue it there.
    this.resume = !link && info.kind === 'session' ? resumeCommand(info) : null;
    this.$resume.hidden = !this.resume;

    // Whatever the session is waiting on goes on top, so it is seen without scrolling.
    const pq = info.pendingQuestion;
    this.pendingId = pq?.toolUseId || null;
    const key = pq ? JSON.stringify(pq) : '';
    if (this.$pending._key !== key) {
      this.$pending._key = key;
      this.$pending.replaceChildren(...(pq ? [pq.questions ? questionCard(pq.questions, { pending: true, appLink: link }) : planCard(pq.plan, { pending: true, appLink: link })] : []));
    }
    this.$pending.hidden = !pq;
    this.appLink = link;
  }

  close() {
    if (this.cur) this.ws.unsubscribe(this.cur.id);
    this.cur = null;
    this.root.classList.remove('open');
    this.root.setAttribute('aria-hidden', 'true');
    this.onClose?.();
  }

  resubscribe() {
    if (this.cur?.liveFrom != null) this.ws.subscribe(this.cur.id, this.cur.liveFrom);
  }

  onAppend(msg) {
    const cur = this.cur;
    if (!cur || msg.sessionId !== cur.id) return;
    cur.liveFrom = msg.offset;
    if (!msg.items.length) return;
    const near = this.distanceFromBottom() < 120;
    $('.p-loading', this.$msgs)?.remove();
    this.append(msg.items, 'end');
    if (near) this.scrollBottom(); else this.$jump.hidden = false;
  }

  async loadEarlier() {
    const cur = this.cur;
    if (!cur?.before) return;
    this.$earlier.disabled = true;
    this.$earlier.textContent = 'Loading…';
    const res = await fetch(`/api/sessions/${encodeURIComponent(cur.id)}/messages?limit=80&before=${cur.before}`);
    this.$earlier.disabled = false;
    this.$earlier.textContent = 'Load earlier messages';
    if (!res.ok || this.cur !== cur) return;
    const page = await res.json();
    const fromBottom = this.$chat.scrollHeight - this.$chat.scrollTop;
    this.append(page.items, 'start');
    this.$chat.scrollTop = this.$chat.scrollHeight - fromBottom;
    cur.before = page.before;
    this.$earlier.hidden = page.before == null;
  }

  distanceFromBottom() { return this.$chat.scrollHeight - this.$chat.scrollTop - this.$chat.clientHeight; }
  scrollBottom() { this.$chat.scrollTop = this.$chat.scrollHeight; }

  // ---------- rendering ----------

  append(items, where) {
    const frag = document.createDocumentFragment();
    for (const it of items) { const n = this.renderItem(it); if (n) frag.append(n); }
    if (where === 'start') this.$msgs.prepend(frag); else this.$msgs.append(frag);
  }

  textBlock(text) {
    return el('div', { class: 'text', dir: 'auto', html: md(text) });
  }

  renderItem(item) {
    const ts = item.ts ? fullTime(item.ts) : '';
    const time = item.ts ? new Date(item.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    if (item.blocks.every((b) => b.kind === 'notice')) {
      return el('div', { class: 'msg notice', title: ts }, item.blocks.map((b) => b.text).join(' '));
    }
    if (item.role === 'error') return el('div', { class: 'msg error', title: ts }, item.blocks.map((b) => b.text).join('\n'));
    if (item.role === 'summary') {
      return el('details', { class: 'fold summary' },
        el('summary', {}, el('span', { class: 'f-name' }, 'Conversation compacted'), el('span', { class: 'f-sum' }, 'summary of earlier messages')),
        el('div', { class: 'f-body' }, el('pre', {}, item.blocks[0]?.text || '')));
    }
    if (item.role === 'user') {
      return el('div', { class: 'msg user', title: ts },
        item.blocks.map((b) => (b.kind === 'text' ? this.textBlock(b.text) : el('div', { class: 'f-sum' }, b.kind === 'image' ? '[image]' : b.text))),
        el('span', { class: 'ts' }, time));
    }
    if (item.role === 'tool') {
      const orphans = [];
      for (const b of item.blocks) {
        const host = this.cur?.toolEls.get(b.toolUseId);
        if (host) this.attachResult(host, b); else orphans.push(b);
      }
      if (!orphans.length) return null;
      return el('div', { class: 'msg assistant' }, orphans.map((b) => el('details', { class: 'fold' },
        el('summary', {}, el('span', { class: 'f-name' }, 'Result'), el('span', { class: 'f-sum' }, (b.text || '').split('\n')[0])),
        el('div', { class: 'f-body' }, el('pre', {}, b.text || '(empty)')))));
    }
    return el('div', { class: 'msg assistant', title: ts }, item.blocks.map((b) => {
      if (b.kind === 'text') return this.textBlock(b.text);
      if (b.kind === 'thinking') return el('details', { class: 'fold thinking' }, el('summary', {}, el('span', { class: 'f-name' }, 'Thinking')), el('div', { class: 'f-body prose' }, b.text));
      if (b.kind === 'tool_use') return this.toolBlock(b);
      if (b.kind === 'question') {
        const waiting = b.id === this.pendingId;
        const wrap = el('div', { class: 'q-wrap' }, waiting
          ? el('div', { class: 'q-waiting' }, 'Asked you a question, shown at the top. Waiting for your answer.')
          : questionCard(b.questions));
        wrap._question = b.questions;
        this.cur?.toolEls.set(b.id, wrap);
        return wrap;
      }
      if (b.kind === 'plan') {
        const waiting = b.id === this.pendingId;
        const wrap = el('div', { class: 'q-wrap' }, waiting
          ? el('div', { class: 'q-waiting' }, 'Proposed a plan, shown at the top. Waiting for your approval.')
          : planCard(b.plan));
        wrap._plan = b.plan;
        this.cur?.toolEls.set(b.id, wrap);
        return wrap;
      }
      return null;
    }));
  }

  toolBlock(b) {
    const state = el('span', { class: 'f-state pending' }, 'running');
    const body = el('div', { class: 'f-body' }, el('div', { class: 'f-label' }, 'Input'), el('pre', {}, b.input));
    const sub = (b.name === 'Agent' || b.name === 'Task') ? this.findSubagentByToolUse(b.id) : null;
    const summary = el('summary', {},
      el('span', { class: 'f-name' }, b.name),
      el('span', { class: 'f-sum', dir: 'auto' }, b.summary || ''),
      sub ? el('button', { class: 'chip-link', onclick: (e) => { e.preventDefault(); this.onNavigate(sub.id); } }, 'Open transcript') : null,
      state);
    const d = el('details', { class: 'fold tool' }, summary, body);
    d._state = state;
    d._body = body;
    this.cur?.toolEls.set(b.id, d);
    return d;
  }

  attachResult(host, b) {
    if (host._question) {
      host.replaceChildren(questionCard(host._question, { answers: b.answers || {} }));
      return;
    }
    if (host._plan != null) {
      host.replaceChildren(planCard(host._plan, { approved: !b.isError }));
      return;
    }
    host._state.className = `f-state${b.isError ? ' err' : ''}`;
    host._state.textContent = b.isError ? 'error' : 'done';
    host._body.append(el('div', { class: 'f-label' }, 'Result'), el('pre', {}, b.text || '(empty)'));
  }
}
