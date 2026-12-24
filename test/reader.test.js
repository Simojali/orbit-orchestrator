import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  readSessionSummary, computeStatus, readMessagesPage, readForward,
  encodeProjectPath, matchProjectPath, toDisplayItem,
} from '../server/sessions/reader.js';
import { SessionStore } from '../server/sessions/store.js';
import { projectRoot } from '../server/sessions/places.js';

// ---------- fixture helpers ----------

let dir;
const PROJECT = '/Users/test/Documents/claude projects/Demo App';
const FOLDER = encodeProjectPath(PROJECT);
let n = 0;
const ts = () => new Date(Date.UTC(2026, 11, 1, 10, 0, n++)).toISOString();
const base = (extra = {}) => ({ parentUuid: null, isSidechain: false, cwd: PROJECT, sessionId: 'S', uuid: `u${n}`, timestamp: ts(), ...extra });

const R = {
  user: (text, extra) => ({ ...base(extra), type: 'user', message: { role: 'user', content: text } }),
  assistantText: (text, stop = 'end_turn') => ({ ...base(), type: 'assistant', message: { id: `m${n}`, model: 'claude-test', role: 'assistant', stop_reason: stop, content: [{ type: 'text', text }] } }),
  toolUse: (id, name, input = {}) => ({ ...base(), type: 'assistant', message: { id: `m${n}`, model: 'claude-test', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } }),
  toolResult: (id, text) => ({ ...base(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } }),
  callStarted: (id, name) => ({ type: 'call-started', toolUseId: id, name, sessionId: 'S', timestamp: ts() }),
  apiError: () => ({ ...base(), type: 'system', subtype: 'api_error', level: 'error', error: { formatted: 'Connection refused' }, retryAttempt: 10, maxRetries: 10 }),
  internal: (size) => ({ type: 'api-request-blob', sessionId: 'S', hash: 'x', message: 'z'.repeat(size) }),
  title: (t) => ({ type: 'ai-title', aiTitle: t, sessionId: 'S' }),
};

function writeSession(name, records, { ageMs = 0, folder = FOLDER, trailing = '' } = {}) {
  const d = path.join(dir, folder);
  fs.mkdirSync(d, { recursive: true });
  const file = path.join(d, `${name}.jsonl`);
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n' + trailing);
  const t = new Date(Date.now() - ageMs);
  fs.utimesSync(file, t, t);
  return file;
}

before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-test-')); });
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const status = async (file) => computeStatus(await readSessionSummary(file)).status;

// ---------- statuses ----------

test('finished turn is idle, with title and preview', async () => {
  const f = writeSession('idle', [R.title('Demo work'), R.user('build it'), R.assistantText('Done, it is built.')], { ageMs: 60_000 });
  const s = await readSessionSummary(f);
  assert.equal(s.title, 'Demo work');
  assert.equal(s.cwd, PROJECT);
  assert.deepEqual(s.lastText.text, 'Done, it is built.');
  assert.equal(computeStatus(s).status, 'idle');
});

test('unanswered AskUserQuestion is waiting, with the question as reason', async () => {
  const f = writeSession('ask', [R.user('go'), R.toolUse('t1', 'AskUserQuestion', { questions: [{ question: 'Which colour?' }] })], { ageMs: 5_000 });
  const st = computeStatus(await readSessionSummary(f));
  assert.equal(st.status, 'waiting');
  assert.equal(st.reason, 'Which colour?');
});

test('tool call that never started after 15s looks like a permission prompt', async () => {
  const f = writeSession('perm', [R.user('go'), R.callStarted('t0', 'Bash'), R.toolUse('t1', 'Bash', { command: 'rm x' })], { ageMs: 60_000 });
  assert.equal(await status(f), 'waiting');
});

test('tool call that started is active even if it runs long', async () => {
  const f = writeSession('running', [R.user('go'), R.toolUse('t1', 'Bash', { command: 'render' }), R.callStarted('t1', 'Bash')], { ageMs: 10 * 60_000 });
  assert.equal(await status(f), 'active');
});

test('fresh tool result means the model is working', async () => {
  const f = writeSession('working', [R.user('go'), R.toolUse('t1', 'Read'), R.toolResult('t1', 'contents')], { ageMs: 10_000 });
  assert.equal(await status(f), 'active');
});

test('api error as the last thing is error; a later success clears it', async () => {
  const f1 = writeSession('err', [R.user('go'), R.apiError()], { ageMs: 120_000 });
  assert.equal(await status(f1), 'error');
  const f2 = writeSession('recovered', [R.user('go'), R.apiError(), R.assistantText('ok')], { ageMs: 120_000 });
  assert.equal(await status(f2), 'idle');
});

test('user interrupt is idle', async () => {
  const f = writeSession('intr', [R.user('go'), R.toolUse('t1', 'Bash'), R.user('[Request interrupted by user for tool use]')], { ageMs: 60_000 });
  assert.equal(await status(f), 'idle');
});

test('a session stuck mid-tool for hours is idle, not waiting', async () => {
  const f = writeSession('stale', [R.user('go'), R.toolUse('t1', 'Bash')], { ageMs: 7 * 3600_000 });
  assert.equal(await status(f), 'idle');
});

// ---------- robustness ----------

test('truncated last line (being written) is ignored', async () => {
  const f = writeSession('partial', [R.user('hi'), R.assistantText('hello')], { trailing: '{"type":"assistant","message":{"content":[{"ty' });
  const s = await readSessionSummary(f);
  assert.equal(s.lastText.text, 'hello');
  const page = await readMessagesPage(f);
  assert.equal(page.items.length, 2);
  // live tailing resumes at the start of the partial line
  const size = fs.statSync(f).size;
  assert.ok(page.liveFrom < size);
  assert.equal(fs.readFileSync(f).subarray(page.liveFrom, page.liveFrom + 9).toString(), '{"type":"');
});

test('tail window grows past megabytes of internal records', async () => {
  const filler = Array.from({ length: 12 }, () => R.internal(300_000)); // ~3.6 MB after the conversation
  const f = writeSession('big', [R.user('start'), R.assistantText('the real last answer'), ...filler, R.internal(3_000_000)]);
  const s = await readSessionSummary(f);
  assert.equal(s.lastText.text, 'the real last answer');
});

test('project path: subfolder cwd and missing head cwd still map to the project folder', async () => {
  const sub = `${PROJECT}/exports/final`;
  const recs = [R.internal(70_000), { ...R.user('x'), cwd: sub }, { ...R.assistantText('y'), cwd: sub }];
  const f = writeSession('subdir', recs);
  const s = await readSessionSummary(f);
  assert.equal(s.cwd, PROJECT);
  assert.equal(s.currentCwd, sub);
  assert.equal(matchProjectPath(['/a/b c/d'], encodeProjectPath('/a/b c')), '/a/b c');
});

test('worktree paths group under their parent project', () => {
  assert.deepEqual(projectRoot('/p/My app/.claude/worktrees/brave-x'), { root: '/p/My app', worktree: 'brave-x' });
  assert.deepEqual(projectRoot('C:\\p\\App\\.claude\\worktrees\\w1'), { root: 'C:\\p\\App', worktree: 'w1' });
});

test('display items hide meta, sidechains and system reminders', () => {
  assert.equal(toDisplayItem(R.user('secret', { isMeta: true })), null);
  assert.equal(toDisplayItem(R.user('side', { isSidechain: true })), null);
  const it = toDisplayItem(R.user('hello <system-reminder>hidden</system-reminder>'));
  assert.equal(it.blocks[0].text, 'hello');
  assert.equal(toDisplayItem(R.internal(10)), null);
});

// ---------- paging + live ----------

test('paging newest-first returns every message exactly once', async () => {
  const recs = [];
  for (let i = 0; i < 150; i++) recs.push(R.user(`q${i}`), R.internal(2000), R.assistantText(`a${i}`));
  const f = writeSession('paged', recs);
  const seen = [];
  let cursor;
  for (let guard = 0; guard < 20; guard++) {
    const page = await readMessagesPage(f, { before: cursor, limit: 70 });
    seen.unshift(...page.items.map((i) => i.blocks[0].text));
    if (page.before == null) break;
    cursor = page.before;
  }
  assert.equal(seen.length, 300);
  assert.equal(seen[0], 'q0');
  assert.equal(seen.at(-1), 'a149');
  assert.equal(new Set(seen).size, 300);
});

test('readForward only returns complete new lines', async () => {
  const f = writeSession('fwd', [R.user('one')]);
  const start = fs.statSync(f).size;
  fs.appendFileSync(f, JSON.stringify(R.assistantText('two')) + '\n{"partial":');
  const { records, next } = await readForward(f, start, fs.statSync(f).size);
  assert.equal(records.length, 1);
  assert.equal(records[0].message.content[0].text, 'two');
  assert.ok(next < fs.statSync(f).size);
});

test('store groups sessions into projects and picks the live one as lead', async () => {
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-store-'));
  const saved = dir;
  dir = storeDir;
  try {
    writeSession('old', [R.user('a'), R.assistantText('done')], { ageMs: 3600_000 });
    writeSession('live', [R.user('b'), R.toolUse('q', 'AskUserQuestion', { questions: [{ question: 'Ok?' }] })], { ageMs: 2 * 3600_000 });
    const store = new SessionStore({ projectsDir: storeDir, machine: 'MAC' });
    await store.scan();
    const [p] = store.projects();
    assert.equal(p.name, 'Demo App');
    assert.equal(p.sessionCount, 2);
    assert.equal(p.status, 'waiting');
    assert.equal(p.machine, 'MAC');
  } finally {
    dir = saved;
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
});

// ---------- nesting: launched/forked sessions and subagents ----------

test('lineage: newest launcher is the parent, forks fall back, cross-project becomes origin', async () => {
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-nest-'));
  const saved = dir;
  dir = storeDir;
  try {
    const at = (iso) => ({ timestamp: iso });
    const lin = (sessions) => ({ type: 'derived-from', v: 1, sessionId: 'x', sessions });
    writeSession('A', [{ ...R.user('root'), ...at('2026-12-01T00:00:00Z') }, R.assistantText('ok')]);
    writeSession('B', [lin([{ via: 'fork', id: 'A' }]), { ...R.user('fork of A'), ...at('2026-12-02T00:00:00Z') }, R.assistantText('ok')]);
    // C lists both A and B as launchers (ancestors are repeated); B is newer, so B is the direct parent.
    writeSession('C', [lin([{ via: 'launch', id: 'A', started: 'C' }, { via: 'launch', id: 'B', started: 'C' }]), { ...R.user('child'), ...at('2026-12-03T00:00:00Z') }, R.assistantText('ok')]);
    // D was launched from a session in another project.
    const OTHER = '/Users/test/Other';
    writeSession('Z', [{ ...R.user('elsewhere'), cwd: OTHER }, { ...R.assistantText('ok'), cwd: OTHER }], { folder: encodeProjectPath(OTHER) });
    writeSession('D', [lin([{ via: 'launch', id: 'Z', started: 'D' }]), R.user('from other'), R.assistantText('ok')]);

    const store = new SessionStore({ projectsDir: storeDir, machine: 'MAC' });
    await store.scan();
    const demo = store.projects().find((p) => p.name === 'Demo App');
    const by = Object.fromEntries(demo.sessions.map((s) => [s.id, s]));
    assert.equal(by.A.parentId, null);
    assert.deepEqual([by.B.parentId, by.B.relation], ['A', 'forked']);
    assert.deepEqual([by.C.parentId, by.C.relation], ['B', 'launched']);
    assert.equal(by.D.parentId, null);
    assert.equal(by.D.origin.project, 'Other');
  } finally {
    dir = saved;
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
});

test('subagents are found with their meta, readable, and their transcripts keep sidechain records', async () => {
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-sub-'));
  const saved = dir;
  dir = storeDir;
  try {
    const main = writeSession('M', [R.user('research'), R.toolUse('tu1', 'Agent', { description: 'Find books' })], { ageMs: 120_000 });
    const subDir = path.join(path.dirname(main), 'M', 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    const side = (r) => ({ ...r, isSidechain: true });
    fs.writeFileSync(path.join(subDir, 'agent-a1.jsonl'), [side(R.user('find 3 books')), side(R.assistantText('Found them'))].map((r) => JSON.stringify(r)).join('\n') + '\n');
    fs.writeFileSync(path.join(subDir, 'agent-a1.meta.json'), JSON.stringify({ description: 'Find books', agentType: 'general-purpose', toolUseId: 'tu1', finished: false }));

    const store = new SessionStore({ projectsDir: storeDir, machine: 'MAC' });
    await store.scan();
    const s = store.projects()[0].sessions[0];
    // A pending Agent call is a running subagent, not a permission prompt.
    assert.equal(s.status, 'active');
    assert.equal(s.subagents.length, 1);
    const a = s.subagents[0];
    assert.equal(a.id, 'M:agent-a1');
    assert.equal(a.title, 'Find books');
    assert.equal(a.toolUseId, 'tu1');
    assert.equal(a.preview.text, 'Found them');

    const file = store.sessionFile(a.id);
    assert.ok(store.isSubagentFile(file));
    const page = await readMessagesPage(file, { sidechain: true });
    assert.equal(page.items.length, 2);
    assert.equal((await readMessagesPage(file)).items.length, 0, 'sidechain records stay hidden in normal views');
  } finally {
    dir = saved;
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
});

test('the file name is the session id, even if records carry another id', async () => {
  const f = writeSession('file-id', [{ ...R.user('x'), sessionId: 'someone-else' }, R.assistantText('y')]);
  assert.equal((await readSessionSummary(f)).sessionId, 'file-id');
});

// ---------- questions and app links ----------

test('a pending question carries its options; answered ones carry the chosen answer', async () => {
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-q-'));
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-app-'));
  const saved = dir;
  dir = storeDir;
  try {
    const questions = [{ question: 'Which Arabic?', header: 'Language', multiSelect: false, options: [{ label: 'Fusha (Recommended)', description: 'clear' }, { label: 'Darija', description: 'local' }] }];
    const answered = { ...R.toolResult('q1', 'answered'), toolUseResult: { questions, answers: { 'Which Arabic?': 'Darija' } } };
    writeSession('Q', [R.user('go'), R.toolUse('q1', 'AskUserQuestion', { questions }), answered, R.toolUse('q2', 'AskUserQuestion', { questions })], { ageMs: 5000 });

    // The app's own chat index links this session file to a chat in the Claude app.
    const acct = path.join(appDir, 'acct', 'org');
    fs.mkdirSync(acct, { recursive: true });
    fs.writeFileSync(path.join(acct, 'local_abc.json'), JSON.stringify({ sessionId: 'local_abc', cliSessionId: 'Q', title: 'Dialect choice', isArchived: false }));

    const store = new SessionStore({ projectsDir: storeDir, machine: 'MAC', appSessionsDir: appDir });
    await store.scan();
    const s = store.projects()[0].sessions[0];
    assert.equal(s.status, 'waiting');
    assert.equal(s.title, 'Dialect choice');
    assert.equal(s.app.link, 'claude://claude.ai/epitaxy/local_abc');
    assert.equal(s.pendingQuestion.toolUseId, 'q2');
    assert.equal(s.pendingQuestion.questions[0].options.length, 2);

    const page = await readMessagesPage(store.sessionFile('Q'));
    const blocks = page.items.flatMap((i) => i.blocks);
    assert.equal(blocks.filter((b) => b.kind === 'question').length, 2);
    assert.deepEqual(blocks.find((b) => b.kind === 'tool_result').answers, { 'Which Arabic?': 'Darija' });
  } finally {
    dir = saved;
    fs.rmSync(storeDir, { recursive: true, force: true });
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});
