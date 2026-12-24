import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BoardStore, countItems } from '../server/boards/store.js';
import { describeBoard } from '../server/boards/describe.js';
import { CARD, planSessions, sessionFromLink, sessionLink } from '../board/layout.js';
import { linksOnly, resolveEmbed } from '../board/embeds.js';

const ID = 'mac-0123456789ab';
const PROJECT = { name: 'Demo', path: '/tmp/demo', machine: 'MAC' };
const shapes = (n) => Array.from({ length: n }, (_, i) => ({ id: `e${i}`, type: 'rectangle' }));

async function withStore(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orch-boards-'));
  try { await fn(new BoardStore(dir), dir); } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

test('a board saves, reloads, and counts note text as part of its note', () => withStore(async (b, dir) => {
  assert.equal(await b.read(ID), null);
  const elements = [{ id: 'n', type: 'rectangle' }, { id: 't', type: 'text', containerId: 'n' }, { id: 'v', type: 'embeddable' }];
  assert.equal((await b.save(ID, { baseRev: 0, elements }, PROJECT)).rev, 1);
  const fresh = new BoardStore(dir);
  await fresh.load();
  assert.equal(fresh.summary()[ID].items, 2);
  assert.deepEqual((await fresh.read(ID)).elements, elements);
}));

test('a stale tab cannot overwrite newer work', () => withStore(async (b) => {
  await b.save(ID, { baseRev: 0, elements: shapes(2) }, PROJECT);
  await assert.rejects(b.save(ID, { baseRev: 0, elements: [] }, PROJECT), (e) => e.status === 409);
  const both = await Promise.allSettled([1, 1].map((baseRev) => b.save(ID, { baseRev, elements: shapes(3) }, PROJECT)));
  assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
}));

test('wiping a board keeps the version from before the wipe', () => withStore(async (b, dir) => {
  await b.save(ID, { baseRev: 0, elements: shapes(1) }, PROJECT);
  await b.save(ID, { baseRev: 1, elements: shapes(10) }, PROJECT);
  await b.save(ID, { baseRev: 2, elements: [] }, PROJECT);
  const hist = path.join(dir, ID, 'history');
  const kept = await Promise.all((await fs.readdir(hist)).map(async (f) => JSON.parse(await fs.readFile(path.join(hist, f), 'utf8')).elements.length));
  assert.ok(kept.includes(10));
}));

test('a damaged board is reported and never overwritten as if it were empty', () => withStore(async (b, dir) => {
  await b.save(ID, { baseRev: 0, elements: shapes(1) }, PROJECT);
  await fs.writeFile(path.join(dir, ID, 'board.json'), '{"elements": [');
  await assert.rejects(b.read(ID), /damaged/);
  await assert.rejects(b.save(ID, { baseRev: 0, elements: [] }, PROJECT), /damaged/);
}));

test('ids and file types cannot be used to escape the board folder', () => withStore(async (b) => {
  await assert.rejects(async () => b.read('../../etc'), (e) => e.status === 400);
  await assert.rejects(b.saveFile(ID, '../x', 'image/png', Buffer.from('x')), (e) => e.status === 400);
  await assert.rejects(b.saveFile(ID, 'x', 'text/html', Buffer.from('x')), (e) => e.status === 415);
  await b.saveFile(ID, 'pic', 'image/png', Buffer.from('x'));
  assert.equal((await b.filePath(ID, 'pic')).mimeType, 'image/png');
}));

test('links become the right embed', () => {
  const src = (l) => resolveEmbed(l, '127.0.0.1:4317')?.src;
  assert.equal(src('https://youtu.be/abc123?t=1m5s'), 'https://www.youtube.com/embed/abc123?start=65');
  assert.equal(src('https://www.youtube.com/shorts/abc123'), 'https://www.youtube.com/embed/abc123');
  assert.equal(src('https://www.tiktok.com/@me/video/123456'), 'https://www.tiktok.com/player/v1/123456');
  assert.equal(src('https://www.instagram.com/reel/AbC-1/?x=1'), 'https://www.instagram.com/reel/AbC-1/embed');
  assert.equal(src('https://x.com/me/status/123'), 'https://platform.twitter.com/embed/Tweet.html?id=123&theme=dark&dnt=true');
  assert.equal(src('https://fr.pinterest.com/pin/some-title--998877/'), 'https://assets.pinterest.com/ext/embed.html?id=998877');
  assert.equal(src('https://docs.google.com/document/d/AbC_1/edit'), 'https://docs.google.com/document/d/AbC_1/preview');
  assert.equal(resolveEmbed('https://example.com/post').kind, 'card');
  assert.equal(resolveEmbed('https://notyoutube.com/watch?v=abc').kind, 'card');
});

test('the dashboard itself and non-web links are never embedded', () => {
  for (const l of ['http://127.0.0.1:4317/', 'http://localhost:4317/x', 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd']) assert.equal(resolveEmbed(l, '127.0.0.1:4317'), null, l);
  assert.equal(resolveEmbed('http://localhost:3000/', '127.0.0.1:4317').kind, 'frame');
});

test('only text that is nothing but links is turned into embeds', () => {
  assert.equal(linksOnly('see https://a.com'), null);
  assert.equal(linksOnly('https://a.com\nhttps://b.com').length, 2);
});

// ---------- sessions on the board ----------

const S = (id, parentId = null, n = id) => ({ id, parentId, relation: parentId ? 'launched' : null, firstTs: `2026-12-0${n}` });
const asCard = (c) => ({ x: c.x, y: c.y, width: CARD.w, height: CARD.h, customData: { session: c.id } });
const overlaps = (list) => list.some((a, i) => list.some((b, j) => j > i && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height));

test('the first visit lays sessions out as a tree above existing ideas, without overlaps', () => {
  const ideas = [{ x: 100, y: 50, width: 400, height: 300 }];
  const plan = planSessions([S('1'), S('2', '1'), S('3', '1'), S('4', '2'), S('5')], ideas, []);
  assert.equal(plan.length, 5);
  assert.ok(!overlaps([...ideas, ...plan.map(asCard)]));
  assert.ok(plan.every((c) => c.y + CARD.h < 50));
  const y = Object.fromEntries(plan.map((c) => [c.id, c.y]));
  assert.ok(y[1] < y[2] && y[2] === y[3] && y[2] < y[4] && y[5] === y[1]);
});

test('a new session joins under its parent; moved cards stay; removed cards stay away', () => {
  const parent = { x: 5000, y: 900, width: CARD.w, height: CARD.h, customData: { session: '1' } };
  const plan = planSessions([S('1'), S('2'), S('3', '1')], [parent], ['1', '2']);
  assert.deepEqual(plan.map((c) => c.id), ['3']); // '2' was removed by the user
  assert.equal(plan[0].x, 5000);
  assert.ok(plan[0].y > 900 + CARD.h);
  assert.deepEqual(planSessions([S('1'), S('2')], [parent], ['1']).map((c) => c.id), ['2']);
});

test('session cards do not make a board look used, and their links are recognised', () => {
  assert.equal(countItems([{ type: 'embeddable', customData: { session: 'a' } }, { type: 'arrow', customData: { lineage: 'a' } }, { type: 'rectangle' }]), 1);
  assert.equal(sessionFromLink(sessionLink('ab-12')), 'ab-12');
  assert.equal(sessionFromLink('https://example.com/session/x'), null);
});

test('a board reads as text for the boss: ideas in order, arrows between them, no session cards', () => {
  const d = describeBoard([
    { id: 'b', type: 'rectangle', x: 300, y: 0, backgroundColor: '#ffec99' }, { id: 'bt', type: 'text', containerId: 'b', originalText: 'Second\nidea' },
    { id: 'a', type: 'text', x: 0, y: 5, text: 'Hook' }, { id: 'l', type: 'embeddable', x: 0, y: 400, link: 'https://youtu.be/x' },
    { id: 'p', type: 'image', x: 0, y: 800, fileId: 'f1' }, { id: 'ar', type: 'arrow', x: 0, y: 0, startBinding: { elementId: 'a' }, endBinding: { elementId: 'b' } },
    { id: 's', type: 'embeddable', x: 0, y: 0, link: 'x', customData: { session: '1' } }, { id: 'gone', type: 'text', x: 0, y: 0, text: 'old', isDeleted: true },
  ], (id) => `/files/${id}.png`);
  assert.deepEqual(d.items, ['text: Hook', 'yellow note: Second idea', 'link: https://youtu.be/x', 'picture: /files/f1.png']);
  assert.deepEqual(d.links, ['Hook -> Second idea']);
});
