import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findRepo, tidyPath } from '../server/sessions/places.js';
import { SessionStore } from '../server/sessions/store.js';
import { sessionDirs } from '../server/config.js';
import { PrefStore } from '../server/prefs.js';
import { resumeCommand } from '../web/chat.js';

const withDir = async (fn) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-places-')));
  try { await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
const mk = (...p) => { const d = path.join(...p); fs.mkdirSync(d, { recursive: true }); return d; };
let n = 0;
const chat = (sessions, cwd) => {
  const id = `chat-${n++}`;
  const at = new Date(Date.now() - 3600_000).toISOString();
  fs.writeFileSync(path.join(mk(sessions, cwd.replace(/[^A-Za-z0-9]/g, '-')), `${id}.jsonl`), [
    { type: 'user', cwd, timestamp: at, uuid: `${id}u`, message: { role: 'user', content: 'hello' } },
    { type: 'assistant', cwd, timestamp: at, uuid: `${id}a`, message: { id, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'hi' }] } },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  return id;
};
const open = async (dirs) => {
  const store = new SessionStore({ projectsDir: dirs, machine: 'MAC', appSessionsDir: path.join(os.tmpdir(), 'orbit-no-app') });
  await store.scan();
  return store;
};
const shape = (store) => Object.fromEntries(store.projects().map((p) => [p.path, p.sessionCount]).sort());

test('one repository is one project: its subfolders and its worktrees elsewhere', () => withDir(async (dir) => {
  const repo = mk(dir, 'code', 'shop');
  mk(repo, '.git', 'worktrees', 'feature');
  const api = mk(repo, 'packages', 'api');
  const tree = mk(dir, 'code', 'shop-feature');
  fs.writeFileSync(path.join(tree, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'feature')}\n`);
  const plain = mk(dir, 'notes');
  const s = path.join(dir, 'sessions');
  for (const cwd of [repo, api, tree, plain, path.join(plain, 'ideas')]) chat(s, cwd);
  const store = await open(s);
  assert.deepEqual(shape(store), { [repo]: 3, [plain]: 1, [path.join(plain, 'ideas')]: 1 });
  assert.deepEqual(store.projects().find((p) => p.path === repo).worktrees, ['shop-feature']);

  store.arrange = { ...store.arrange, grouping: 'folder' };
  assert.equal(store.projects().length, 5);

  // A folder with its own board never vanishes into the repository around it.
  store.arrange = { ...store.arrange, grouping: 'repo', keeps: (id) => id === store.projectId(api) };
  assert.deepEqual(shape(store), { [repo]: 2, [api]: 1, [plain]: 1, [path.join(plain, 'ideas')]: 1 });
}));

test('repositories: bare with worktrees, submodules, a repository of the home folder, folders that are gone', () => withDir((dir) => {
  const bare = mk(dir, 'app', '.bare', 'worktrees', 'main');
  const main = mk(dir, 'app', 'main');
  fs.writeFileSync(path.join(main, '.git'), `gitdir: ${bare}\n`);
  assert.deepEqual(findRepo(main), { root: path.join(dir, 'app'), worktree: 'main' });

  const sub = mk(dir, 'app', 'main', 'lib');
  fs.writeFileSync(path.join(sub, '.git'), 'gitdir: ../../.bare/modules/lib\n');
  assert.deepEqual(findRepo(sub), { root: sub, worktree: null });

  mk(dir, 'home', '.git');
  assert.equal(findRepo(mk(dir, 'home', 'stuff'), path.join(dir, 'home')), null);
  assert.deepEqual(findRepo(path.join(main, 'deleted', 'folder')), { root: path.join(dir, 'app'), worktree: 'main' });
  assert.equal(findRepo('relative/folder'), null);
}));

test('the same folder written differently is one folder', () => {
  assert.equal(tidyPath('c:\\Users\\me\\app\\'), 'C:\\Users\\me\\app');
  assert.equal(tidyPath('/home/me/app/'), '/home/me/app');
  assert.equal(tidyPath('/'), '/');
  assert.equal(tidyPath('C:\\'), 'C:\\');
});

test('projects can be put inside another, chained, and separated again', () => withDir(async (dir) => {
  const [a, b, c] = ['a', 'b', 'c'].map((x) => mk(dir, x));
  const s = path.join(dir, 'sessions');
  for (const x of [a, b, c]) chat(s, x);
  const store = await open(s);
  const id = (x) => store.projectId(x);
  const join = (joined) => { store.arrange = { ...store.arrange, joined }; };
  join({ [id(a)]: id(b), [id(b)]: id(c) });
  assert.deepEqual(shape(store), { [c]: 3 });
  assert.deepEqual(store.projects()[0].parts.map((p) => p.name).sort(), ['a', 'b']);
  assert.equal(store.homeOf(id(a)), id(c)); // its to-dos follow
  join({ [id(a)]: id(b), [id(b)]: id(a) }); // a damaged file must not lose chats
  assert.equal(store.projects().reduce((sum, p) => sum + p.sessionCount, 0), 3);
  join({ [id(a)]: 'mac-000000000000' }); // the other project is gone
  assert.equal(store.projects().length, 3);
}));

test('several session folders, and ones that do not exist', () => withDir(async (dir) => {
  const work = path.join(dir, 'work', 'projects');
  const own = path.join(dir, 'own', 'projects');
  chat(work, '/x/one');
  chat(own, '/x/two');
  assert.deepEqual(sessionDirs({ CLAUDE_PROJECTS_DIR: [path.join(dir, 'work'), own, own].join(path.delimiter) }), [work, own]);
  assert.ok(sessionDirs({ CLAUDE_CONFIG_DIR: path.join(dir, 'own') }).includes(own));
  assert.deepEqual(sessionDirs({}).slice(0, 1), [path.join(os.homedir(), '.claude', 'projects')]);
  assert.equal((await open([work, own, path.join(dir, 'missing')])).projects().length, 2);
  assert.equal((await open([path.join(dir, 'missing')])).projects().length, 0);
}));

test('grouping choices are checked before they are saved', () => withDir(async (dir) => {
  const p = new PrefStore(path.join(dir, 'prefs.json'));
  await p.update({ grouping: 'folder', hidden: ['mac-0123456789ab'], joined: { 'mac-0123456789ab': 'mac-ba9876543210' } });
  assert.throws(() => p.update({ grouping: 'other' }), /grouping/);
  assert.throws(() => p.update({ joined: { x: 'mac-0123456789ab' } }), /joined/);
}));

test('resume command quotes the folder', () => {
  assert.equal(resumeCommand({ id: 'ab-1', cwd: "/home/me/it's; rm" }), "cd '/home/me/it'\\''s; rm' && claude --resume ab-1");
  assert.equal(resumeCommand({ id: 'ab-1', cwd: "C:\\it's" }), "cd 'C:\\it''s'; claude --resume ab-1");
  assert.equal(resumeCommand({ id: 'ab-1 && x', cwd: '/a' }), null);
});
