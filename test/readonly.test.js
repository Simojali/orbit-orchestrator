// Guarantees that the session reader never modifies or deletes session files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { SessionStore } from '../server/sessions/store.js';
import { readMessagesPage } from '../server/sessions/reader.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('session code uses no file-writing APIs', () => {
  const forbidden = /\b(writeFile|appendFile|createWriteStream|unlink|rename|rm|rmdir|truncate|ftruncate|copyFile|cp|mkdir|utimes|chmod|chown|symlink)\s*\(|open\([^)]*['"](w|a|r\+|w\+|a\+)['"]/;
  const dir = path.join(ROOT, 'server', 'sessions');
  for (const f of fs.readdirSync(dir)) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(src, forbidden, `${f} must not write to disk`);
  }
});

function snapshot(files, withHash) {
  return new Map(files.map((f) => {
    const st = fs.statSync(f);
    const h = withHash ? crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') : null;
    return [f, `${st.size}:${st.mtimeMs}:${h}`];
  }));
}

test('scanning and reading fixtures leaves bytes and mtimes unchanged', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ro-'));
  try {
    const folder = path.join(dir, '-tmp-demo');
    fs.mkdirSync(folder);
    const lines = [];
    for (let i = 0; i < 50; i++) {
      lines.push(JSON.stringify({ type: 'user', cwd: '/tmp/demo', sessionId: 'A', uuid: `u${i}`, timestamp: new Date().toISOString(), message: { role: 'user', content: `q${i}` } }));
      lines.push(JSON.stringify({ type: 'assistant', cwd: '/tmp/demo', sessionId: 'A', uuid: `a${i}`, timestamp: new Date().toISOString(), message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: `a${i}` }] } }));
    }
    const file = path.join(folder, 'A.jsonl');
    fs.writeFileSync(file, lines.join('\n') + '\n');
    const past = new Date(Date.now() - 3600_000);
    fs.utimesSync(file, past, past);

    const before = snapshot([file], true);
    const store = new SessionStore({ projectsDir: dir, machine: 'MAC' });
    await store.scan();
    store.projects();
    await readMessagesPage(file, { limit: 10 });
    await readMessagesPage(file, { limit: 1000 });
    assert.deepEqual(snapshot([file], true), before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scanning the real ~/.claude/projects changes nothing (sessions idle > 10 min)', async (t) => {
  const real = path.join(os.homedir(), '.claude', 'projects');
  if (!fs.existsSync(real)) return t.skip('no ~/.claude/projects on this machine');
  const store = new SessionStore({ projectsDir: real, machine: 'MAC' });
  // Only compare files nobody is writing to right now.
  const files = (await store.listSessionFiles()).filter((f) => Date.now() - fs.statSync(f).mtimeMs > 10 * 60_000);
  const before = snapshot(files, false);
  await store.scan();
  for (const f of files.slice(0, 5)) await readMessagesPage(f, { limit: 50 });
  assert.deepEqual(snapshot(files, false), before);
});
