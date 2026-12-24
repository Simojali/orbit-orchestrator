// Read-only access to Claude Code session files (~/.claude/projects/<folder>/<sessionId>.jsonl).
//
// SAFETY: this module must never modify session files. Every file is opened with flag 'r'
// only, and no write/rename/unlink/truncate API is imported here (enforced by a test).

import fs from 'node:fs/promises';
import path from 'node:path';

const HEAD_BYTES = 64 * 1024;
const TAIL_START = 256 * 1024;
const TAIL_MAX = 24 * 1024 * 1024;
const CHUNK = 512 * 1024;

export const QUESTION_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
const LONG_TOOLS = new Set(['Agent', 'Task']);

// ---------- low-level, read-only byte access ----------

async function readRange(file, start, end) {
  const len = Math.max(0, end - start);
  const fh = await fs.open(file, 'r');
  try {
    const buf = Buffer.alloc(len);
    let off = 0;
    while (off < len) {
      const { bytesRead } = await fh.read(buf, off, len - off, start + off);
      if (!bytesRead) break;
      off += bytesRead;
    }
    return buf.subarray(0, off);
  } finally {
    await fh.close();
  }
}

function safeParse(line) {
  if (!line || line[0] !== '{') return null;
  try { return JSON.parse(line); } catch { return null; }
}

/** Parse a buffer of JSONL. Lines that fail to parse (partial/truncated) are skipped. */
function parseBuffer(buf, { dropFirst = false } = {}) {
  const lines = buf.toString('utf8').split('\n');
  if (dropFirst) lines.shift();
  const out = [];
  for (const l of lines) {
    const o = safeParse(l.trim());
    if (o) out.push(o);
  }
  return out;
}

/**
 * Yield complete lines walking backwards from `end` (exclusive byte offset).
 * Each item: { line, start } where start is the byte offset of the line's first byte.
 */
export async function* reverseLines(file, end) {
  const fh = await fs.open(file, 'r');
  try {
    let pos = end;
    let carry = Buffer.alloc(0); // bytes after the last newline seen (belongs to a later line)
    while (pos > 0) {
      const start = Math.max(0, pos - CHUNK);
      const buf = Buffer.alloc(pos - start);
      await fh.read(buf, 0, buf.length, start);
      let data = Buffer.concat([buf, carry]);
      let idx = data.length;
      // walk newlines from the end of data
      for (let i = data.length - 1; i >= 0; i--) {
        if (data[i] === 0x0a) {
          const line = data.subarray(i + 1, idx);
          if (line.length) yield { line: line.toString('utf8'), start: start + i + 1 };
          idx = i;
        }
      }
      carry = Buffer.from(data.subarray(0, idx));
      pos = start;
    }
    if (carry.length) yield { line: carry.toString('utf8'), start: 0 };
  } finally {
    await fh.close();
  }
}

/** Forward read of complete lines in [start, end). Returns { records, next } where next is the offset after the last complete line. */
export async function readForward(file, start, end) {
  if (end <= start) return { records: [], next: start };
  const buf = await readRange(file, start, end);
  const lastNl = buf.lastIndexOf(0x0a);
  if (lastNl < 0) return { records: [], next: start };
  const complete = buf.subarray(0, lastNl + 1);
  return { records: parseBuffer(complete), next: start + lastNl + 1 };
}

// ---------- text helpers ----------

const REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
export function cleanText(s) {
  return String(s ?? '').replace(REMINDER_RE, '').trim();
}
function isInterrupt(text) {
  return /^\[Request interrupted by user/.test(text);
}

/** How Claude Code names a project folder: every character other than [A-Za-z0-9] becomes '-'. */
export function encodeProjectPath(p) {
  return String(p).replace(/[^A-Za-z0-9]/g, '-');
}

/** Find the recorded path (or one of its parent folders) whose encoding equals the storage folder name. */
export function matchProjectPath(candidates, folder) {
  for (const c of candidates) {
    let p = c;
    for (let i = 0; i < 40 && p; i++) {
      if (encodeProjectPath(p) === folder) return p;
      const parent = p.replace(/[\\/][^\\/]*$/, '');
      if (parent === p) break;
      p = parent;
    }
  }
  return null;
}

/** Best-effort decode of an encoded folder name. Lossy: used only when no cwd is recorded. */
export function decodeFolderName(name) {
  return name.replace(/^-/, '/').replace(/-/g, '/');
}

// ---------- summary of one session ----------

/**
 * Fold an ordered list of records into a session summary (no status yet).
 */
export function summarizeRecords(records, acc = newAcc(), { sidechain = false } = {}) {
  const main = (o) => sidechain || !o.isSidechain;
  for (const o of records) {
    const t = o.type;
    if (o.cwd) { acc.cwd = o.cwd; acc.cwds.add(o.cwd); }
    if (t === 'relocated' && o.relocatedCwd) { acc.cwd = o.relocatedCwd; acc.cwds.add(o.relocatedCwd); }
    if (o.gitBranch) acc.gitBranch = o.gitBranch;
    if (o.timestamp && (t === 'user' || t === 'assistant') && main(o) && !o.isMeta) acc.lastMessageTs = o.timestamp;
    if (o.timestamp) { acc.lastTs = o.timestamp; if (!acc.firstTs) acc.firstTs = o.timestamp; }
    if (o.sessionId && !acc.sessionId) acc.sessionId = o.sessionId;

    if (t === 'custom-title' && o.customTitle) acc.customTitle = o.customTitle;
    else if (t === 'ai-title' && o.aiTitle) acc.aiTitle = o.aiTitle;
    else if (t === 'last-prompt' && o.lastPrompt) acc.lastPrompt = o.lastPrompt;
    else if (t === 'derived-from' && Array.isArray(o.sessions)) acc.lineage = o.sessions;
    else if (t === 'call-started' && o.toolUseId) { acc.started.add(o.toolUseId); acc.supportsCallStarted = true; }
    else if (t === 'system' && o.subtype === 'api_error' && main(o)) {
      acc.meaningful = 'error';
      acc.error = {
        text: o.error?.formatted || o.error?.message || 'API error',
        retrying: (o.retryAttempt ?? 0) < (o.maxRetries ?? 0),
        ts: o.timestamp,
      };
    } else if (t === 'user' && main(o) && !o.isMeta) {
      const c = o.message?.content;
      if (o.isCompactSummary) continue;
      if (typeof c === 'string') {
        const text = cleanText(c);
        if (!text) continue;
        if (isInterrupt(text)) { acc.meaningful = 'interrupt'; acc.pending.clear(); continue; }
        acc.meaningful = 'user-prompt';
        acc.lastText = { role: 'user', text, ts: o.timestamp };
        if (!acc.firstPrompt) acc.firstPrompt = text;
      } else if (Array.isArray(c)) {
        for (const b of c) {
          if (b.type === 'tool_result') {
            acc.pending.delete(b.tool_use_id);
            acc.meaningful = 'tool-result';
          } else if (b.type === 'text') {
            const text = cleanText(b.text);
            if (!text) continue;
            if (isInterrupt(text)) { acc.meaningful = 'interrupt'; acc.pending.clear(); continue; }
            acc.meaningful = 'user-prompt';
            acc.lastText = { role: 'user', text, ts: o.timestamp };
            if (!acc.firstPrompt) acc.firstPrompt = text;
          }
        }
      }
    } else if (t === 'assistant' && main(o)) {
      const m = o.message || {};
      if (m.model && m.model !== '<synthetic>') acc.model = m.model;
      if (o.isApiErrorMessage) {
        acc.meaningful = 'error';
        const txt = (m.content || []).find((b) => b.type === 'text')?.text;
        acc.error = { text: txt || 'API error', retrying: false, ts: o.timestamp };
        continue;
      }
      for (const b of m.content || []) {
        if (b.type === 'text' && cleanText(b.text)) {
          acc.lastText = { role: 'assistant', text: cleanText(b.text), ts: o.timestamp };
        } else if (b.type === 'tool_use') {
          acc.pending.set(b.id, { name: b.name, input: b.input, ts: o.timestamp });
        }
      }
      acc.stopReason = m.stop_reason ?? acc.stopReason;
      acc.meaningful = acc.pending.size ? 'assistant-tool' : 'assistant-text';
    }
  }
  return acc;
}

function newAcc() {
  return {
    sessionId: null, cwd: null, cwds: new Set(), firstTs: null, lastMessageTs: null, lineage: null, gitBranch: null, lastTs: null,
    customTitle: null, aiTitle: null, lastPrompt: null, firstPrompt: null,
    lastText: null, meaningful: null, stopReason: null, model: null, error: null,
    pending: new Map(), started: new Set(), supportsCallStarted: false,
  };
}

/** Read head + tail of a session file and summarize it. */
export async function readSessionSummary(file, opts = {}) {
  const st = await fs.stat(file);
  const size = st.size;

  // Head: cwd, first prompt, early titles.
  const headBuf = await readRange(file, 0, Math.min(size, HEAD_BYTES));
  const head = summarizeRecords(parseBuffer(headBuf.subarray(0, headBuf.lastIndexOf(0x0a) + 1)), undefined, opts);

  // Tail: grow the window until we see a conversation record (or hit the cap / file start).
  let window = Math.min(size, TAIL_START);
  let tail;
  for (;;) {
    const start = size - window;
    const buf = await readRange(file, start, size);
    const recs = parseBuffer(buf, { dropFirst: start > 0 });
    tail = summarizeRecords(recs, undefined, opts);
    const enough = tail.lastText && tail.meaningful;
    if (enough || start === 0 || window >= TAIL_MAX) break;
    window = Math.min(size, window * 4, TAIL_MAX);
  }

  // The file name is the session id. Records inside can carry another id (e.g. after a resume).
  const sessionId = path.basename(file, '.jsonl');
  let customTitle = tail.customTitle || head.customTitle;
  if (!customTitle) customTitle = await readCustomTitleFile(file);

  // The project is the folder the session was started in: the recorded cwd whose encoding matches
  // the storage folder name. Later cwds may be subfolders the session cd'd into.
  const folder = path.basename(path.dirname(file));
  const candidates = [...head.cwds, ...tail.cwds];
  const projectCwd = matchProjectPath(candidates, folder) || [...head.cwds][0] || tail.cwd || null;

  return {
    sessionId,
    file,
    folder,
    size,
    mtimeMs: st.mtimeMs,
    cwd: projectCwd,
    currentCwd: tail.cwd || projectCwd,
    gitBranch: tail.gitBranch || head.gitBranch,
    firstTs: head.firstTs || tail.firstTs,
    lastMessageTs: tail.lastMessageTs || head.lastMessageTs,
    lineage: tail.lineage || head.lineage || [],
    title: customTitle || tail.aiTitle || head.aiTitle || clip(head.firstPrompt || tail.lastPrompt, 80) || 'Untitled session',
    firstPrompt: head.firstPrompt,
    lastText: tail.lastText,
    lastTs: tail.lastTs || head.lastTs,
    model: tail.model || head.model,
    meaningful: tail.meaningful,
    stopReason: tail.stopReason,
    error: tail.error,
    pending: [...tail.pending.entries()].map(([id, v]) => ({
      id, name: v.name, ts: v.ts, started: tail.started.has(id), question: questionText(v),
      questions: v.name === 'AskUserQuestion' && Array.isArray(v.input?.questions) ? v.input.questions : null,
      plan: v.name === 'ExitPlanMode' ? cap(v.input?.plan || '', 8000) : null,
    })),
    supportsCallStarted: tail.supportsCallStarted,
  };
}

async function readCustomTitleFile(file) {
  const p = path.join(path.dirname(file), path.basename(file, '.jsonl'), 'custom-title.json');
  try {
    const o = JSON.parse(await fs.readFile(p, 'utf8'));
    return o.customTitle || o.title || null;
  } catch { return null; }
}

function questionText(v) {
  if (v.name === 'AskUserQuestion') return v.input?.questions?.[0]?.question || 'Question pending';
  if (v.name === 'ExitPlanMode') return 'Plan waiting for approval';
  return null;
}

export function clip(s, n) {
  if (!s) return s;
  s = String(s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// ---------- status ----------

const ACTIVE_MS = 2 * 60 * 1000;
const THINKING_MS = 5 * 60 * 1000;
const UNSTARTED_TOOL_MS = 15 * 1000;
const STALE_MS = 6 * 60 * 60 * 1000;

/**
 * Status from a summary + current time.
 * Returns { status: 'active'|'waiting'|'idle'|'error', reason }.
 */
export function computeStatus(s, now = Date.now()) {
  const age = now - s.mtimeMs;
  const pending = s.pending || [];

  if (s.meaningful === 'error') {
    if (s.error?.retrying && age < 60_000) return { status: 'active', reason: 'Retrying after API error' };
    return { status: 'error', reason: s.error?.text || 'API error' };
  }
  if (age > STALE_MS) return { status: 'idle', reason: pending.length ? 'Stopped mid-task' : 'Idle' };

  const q = pending.find((p) => QUESTION_TOOLS.has(p.name));
  if (q) return { status: 'waiting', reason: q.question || 'Waiting for your answer' };

  if (pending.length) {
    // Subagent calls block until the subagent finishes; they never need a permission prompt.
    const running = pending.some((p) => p.started || LONG_TOOLS.has(p.name));
    if (running) return { status: 'active', reason: `Running ${pending[0].name}` };
    if (age < UNSTARTED_TOOL_MS) return { status: 'active', reason: `Calling ${pending[0].name}` };
    return { status: 'waiting', reason: `Needs permission for ${pending[0].name}?` };
  }

  switch (s.meaningful) {
    case 'user-prompt':
    case 'tool-result':
      return age < THINKING_MS ? { status: 'active', reason: 'Working' } : { status: 'idle', reason: 'Stopped' };
    case 'assistant-text':
      if (s.stopReason === 'end_turn' || s.stopReason === 'stop_sequence') return { status: 'idle', reason: 'Finished' };
      return age < ACTIVE_MS ? { status: 'active', reason: 'Writing' } : { status: 'idle', reason: 'Finished' };
    case 'interrupt':
      return { status: 'idle', reason: 'Interrupted' };
    default:
      return { status: 'idle', reason: 'Idle' };
  }
}

// ---------- full chat view (paged, newest first) ----------

const DISPLAY_TYPES = new Set(['user', 'assistant', 'system']);
const MAX_BLOCK = 6000;

function cap(s, n = MAX_BLOCK) {
  s = String(s ?? '');
  return s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters)` : s;
}

function toolResultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((c) => (c.type === 'text' ? c.text : c.type === 'image' ? '[image]' : `[${c.type}]`)).join('\n');
}

/** Convert one raw record into a display item, or null if it should be hidden. */
export function toDisplayItem(o, { sidechain = false } = {}) {
  if (!o || !DISPLAY_TYPES.has(o.type) || (o.isSidechain && !sidechain) || o.isMeta) return null;
  const base = { uuid: o.uuid, ts: o.timestamp };

  if (o.type === 'system') {
    if (o.subtype !== 'api_error') return null;
    return { ...base, role: 'error', blocks: [{ kind: 'text', text: o.error?.formatted || o.error?.message || 'API error' }] };
  }

  const m = o.message || {};
  if (o.type === 'user') {
    if (o.isCompactSummary) {
      return { ...base, role: 'summary', blocks: [{ kind: 'text', text: cap(toolResultText(m.content) || m.content) }] };
    }
    const c = m.content;
    const blocks = [];
    if (typeof c === 'string') {
      const t = cleanText(c);
      if (t) blocks.push({ kind: isInterrupt(t) ? 'notice' : 'text', text: cap(t) });
    } else if (Array.isArray(c)) {
      for (const b of c) {
        if (b.type === 'text') {
          const t = cleanText(b.text);
          if (t) blocks.push({ kind: isInterrupt(t) ? 'notice' : 'text', text: cap(t) });
        } else if (b.type === 'tool_result') {
          const answers = o.toolUseResult && typeof o.toolUseResult.answers === 'object' ? o.toolUseResult.answers : null;
          blocks.push({ kind: 'tool_result', toolUseId: b.tool_use_id, isError: !!b.is_error, text: cap(cleanText(toolResultText(b.content)), 4000), answers });
        } else if (b.type === 'image') {
          blocks.push({ kind: 'image' });
        }
      }
    }
    if (!blocks.length) return null;
    const onlyResults = blocks.every((b) => b.kind === 'tool_result');
    return { ...base, role: onlyResults ? 'tool' : 'user', blocks };
  }

  // assistant
  if (o.isApiErrorMessage) {
    const txt = (m.content || []).find((b) => b.type === 'text')?.text;
    return { ...base, role: 'error', blocks: [{ kind: 'text', text: txt || 'API error' }] };
  }
  const blocks = [];
  for (const b of m.content || []) {
    if (b.type === 'text' && cleanText(b.text)) blocks.push({ kind: 'text', text: cap(cleanText(b.text)) });
    else if (b.type === 'thinking' && b.thinking) blocks.push({ kind: 'thinking', text: cap(b.thinking) });
    else if (b.type === 'tool_use' && b.name === 'AskUserQuestion' && Array.isArray(b.input?.questions)) blocks.push({ kind: 'question', id: b.id, questions: b.input.questions });
    else if (b.type === 'tool_use' && b.name === 'ExitPlanMode') blocks.push({ kind: 'plan', id: b.id, plan: cap(b.input?.plan || '', 8000) });
    else if (b.type === 'tool_use') blocks.push({ kind: 'tool_use', id: b.id, name: b.name, summary: toolSummary(b.name, b.input), input: cap(JSON.stringify(b.input, null, 2), 3000) });
  }
  if (!blocks.length) return null;
  return { ...base, role: 'assistant', msgId: m.id, model: m.model, blocks };
}

function toolSummary(name, input = {}) {
  const pick = input.description || input.command || input.file_path || input.path || input.pattern || input.url || input.query || input.prompt || input.task;
  if (pick) return clip(pick, 120);
  if (name === 'AskUserQuestion') return clip(input.questions?.[0]?.question, 120);
  return '';
}

/** Cheap pre-filter so we only JSON.parse lines that may be displayable. */
function maybeDisplayable(line) {
  if (line.startsWith('{"type":"')) {
    const m = /^\{"type":"([^"]+)"/.exec(line);
    return m ? DISPLAY_TYPES.has(m[1]) : true;
  }
  return true;
}

/**
 * Newest-first page of display items ending before byte offset `before` (default: end of file).
 * Returns items in chronological order plus a cursor for the previous page.
 */
export async function readMessagesPage(file, { before, limit = 60, sidechain = false } = {}) {
  const st = await fs.stat(file);
  const end = before == null ? st.size : Math.min(Number(before), st.size);
  const items = [];
  let cursor = 0;
  let reachedStart = true;
  // Offset after the last complete line: where live tailing should continue from.
  let liveFrom = end;
  if (end > 0) {
    const last = await readRange(file, end - 1, end);
    if (last[0] !== 0x0a) liveFrom = null; // file ends mid-line; set from the first yielded line
  }
  for await (const { line, start } of reverseLines(file, end)) {
    if (liveFrom == null) { liveFrom = start; continue; } // skip the partial line being written
    if (!maybeDisplayable(line)) continue;
    const item = toDisplayItem(safeParse(line), { sidechain });
    if (!item) continue;
    items.push(item);
    cursor = start;
    if (items.length >= limit) { reachedStart = start === 0; break; }
  }
  items.reverse();
  return { items, before: reachedStart ? null : cursor, liveFrom: liveFrom ?? 0 };
}
