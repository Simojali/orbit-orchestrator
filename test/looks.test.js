import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PrefStore } from '../server/prefs.js';
import { LookStore } from '../server/looks.js';
import { BoardStore } from '../server/boards/store.js';
import { autoColor, initials, resolveLook } from '../web/looks.js';

const ID = 'mac-0123456789ab';
const PNG = Buffer.from('89504e470d0a1a0a0000', 'hex');

async function withDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orch-looks-'));
  try { await fn(dir); } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

test('a look is saved, reloaded, and reset', () => withDir(async (dir) => {
  const l = new LookStore(dir);
  await l.update(ID, { color: 'teal', icon: '🎬' });
  await l.saveImage(ID, PNG);
  const again = new LookStore(dir);
  await again.load();
  assert.equal(again.all()[ID].cover, 'image');
  assert.equal(again.all()[ID].icon, '🎬');
  assert.deepEqual(await again.readImage(ID), PNG);
  await again.update(ID, { color: null, icon: null, cover: null, position: null });
  assert.equal(resolveLook({ id: ID, name: 'x', look: again.all()[ID] }).mode, 'plain');
}));

test('bad looks and files that are not pictures are refused', () => withDir(async (dir) => {
  const l = new LookStore(dir);
  assert.throws(() => l.update('../x', { color: 'teal' }), /id/);
  assert.throws(() => l.update(ID, { color: 'red;background:url(x)' }), /color/);
  assert.throws(() => l.update(ID, { color: 'constructor' }), /color/);
  assert.throws(() => l.update(ID, { cover: 'image' }), /cover/); // no picture yet
  await assert.rejects(l.saveImage(ID, Buffer.from('<svg onload=alert(1)>')), (e) => e.status === 415);
}));

test('covers fall back: picture, then board preview, then color', () => withDir(async (dir) => {
  const b = new BoardStore(dir);
  await assert.rejects(b.savePreview(ID, PNG), (e) => e.status === 404);
  await b.save(ID, { baseRev: 0, elements: [{ id: 'a', type: 'rectangle' }], appState: { theme: 'dark' } }, {});
  await b.savePreview(ID, PNG);
  const fresh = new BoardStore(dir);
  await fresh.load();
  const board = fresh.summary()[ID];
  assert.ok(board.preview);
  assert.equal(resolveLook({ id: ID, board }).mode, 'board');
  assert.equal(resolveLook({ id: ID, board }).theme, 'dark');
  assert.equal(resolveLook({ id: ID, board, look: { cover: 'image', image: 5 } }).mode, 'image');
  assert.equal(resolveLook({ id: ID, board, look: { cover: 'none' } }).mode, 'none');
}));

test('every project gets a steady color and letters', () => {
  assert.equal(autoColor(ID), autoColor(ID));
  assert.ok(new Set(Array.from({ length: 40 }, (_, i) => autoColor(`mac-${i}`))).size >= 7);
  assert.equal(initials('My app'), 'MA');
  assert.equal(initials('notebook'), 'NO');
  assert.equal(initials('01_الزيارة'), '0ا');
});

test('a project can be renamed on the map, and an empty name goes back to the folder name', () => withDir(async (dir) => {
  const l = new LookStore(dir);
  assert.equal((await l.update(ID, { name: '  My   Orbit ' })).name, 'My Orbit');
  assert.equal((await l.update(ID, { name: '' })).name, undefined);
  assert.throws(() => l.update(ID, { name: 'x'.repeat(61) }), /name/);
}));

test('settings are kept, and unknown ones refused', () => withDir(async (dir) => {
  const file = path.join(dir, 'prefs.json');
  const p = new PrefStore(file);
  await p.update({ order: ['a', 'b'], view: 'boxes' });
  await p.update({ view: 'down' });
  const again = new PrefStore(file);
  await again.load();
  assert.deepEqual(again.prefs, { order: ['a', 'b'], view: 'down' });
  assert.throws(() => p.update({ view: 'sideways' }), /view/);
  assert.throws(() => p.update({ __proto__x: 1 }), /Bad setting/);
}));
