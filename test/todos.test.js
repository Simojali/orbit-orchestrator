import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TodoStore } from '../server/todos.js';
import { dayKey, habitNote, isDue, repeatText, shiftDay, todayList, weekday } from '../web/todo-rules.js';

const daily = (over = {}) => ({ id: 'd', project: 'p', text: 'x', created: new Date(2026, 11, 1, 12).toISOString(), days: [0, 1, 2, 3, 4, 5, 6], doneAt: null, doneDays: {}, ...over });
const once = (over = {}) => daily({ days: null, ...over });

test('a day runs from 4am, so 2am still belongs to the evening before', () => {
  assert.equal(dayKey(new Date(2026, 11, 23, 2, 0)), '2026-12-22');
  assert.equal(dayKey(new Date(2026, 11, 23, 4, 0)), '2026-12-23');
  assert.equal(shiftDay('2026-12-31', 1), '2027-01-01');
  assert.equal(weekday('2026-12-22'), 2);
});

test('a daily task comes back every day, unticked', () => {
  const t = daily({ doneDays: { '2026-12-21': 'x' } });
  assert.deepEqual(todayList([t], '2026-12-21').done, [t]);
  assert.deepEqual(todayList([t], '2026-12-22').open, [t]);
});

test('a one-time task stays until done, shows as done that day, then leaves', () => {
  const doneAt = new Date(2026, 11, 22, 15).toISOString();
  assert.ok(isDue(once(), '2027-03-01'));
  assert.ok(isDue(once({ doneAt }), '2026-12-22'));
  assert.ok(!isDue(once({ doneAt }), '2026-12-23'));
});

test('chosen weekdays only, and never before it was created', () => {
  const t = daily({ days: [1, 3] });
  assert.ok(isDue(t, '2026-12-21'));
  assert.ok(!isDue(t, '2026-12-22'));
  assert.ok(!isDue(t, '2026-11-30'));
  assert.equal(repeatText([1, 3]), 'Mon, Wed');
  assert.equal(repeatText([1, 2, 3, 4, 5]), 'Weekdays');
});

test('missed days and streaks are pointed out', () => {
  assert.equal(habitNote(daily(), '2026-12-22').text, 'Missed yesterday');
  assert.equal(habitNote(daily({ created: new Date(2026, 11, 22, 9).toISOString() }), '2026-12-22'), null);
  assert.equal(habitNote(daily({ doneDays: { '2026-12-22': 'x' } }), '2026-12-22'), null);
  assert.equal(habitNote(daily({ doneDays: { '2026-12-20': 'x', '2026-12-21': 'x' } }), '2026-12-22').text, '2 in a row');
  assert.equal(habitNote(daily({ days: [1], doneDays: { '2026-12-14': 'x', '2026-12-21': 'x' } }), '2026-12-28').text, '2 in a row');
  assert.equal(habitNote(daily({ days: [1] }), '2026-12-28').text, 'Missed Monday');
});

test('the store saves, ticks for today only, deletes with undo, and refuses nonsense', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orch-todo-'));
  try {
    const file = path.join(dir, 'todos.json');
    const s = new TodoStore(file);
    const t = await s.add({ project: 'p', text: '  Post   pins ', days: [1, 1, 0] });
    assert.deepEqual([t.text, t.days], ['Post pins', [0, 1]]);
    assert.ok((await s.update(t.id, { done: true })).doneDays[dayKey()]);
    assert.equal(Object.keys((await s.update(t.id, { done: false })).doneDays).length, 0);
    await s.update(t.id, { deleted: true });
    assert.equal(s.all().length, 0);
    await s.update(t.id, { deleted: false });
    const again = new TodoStore(file);
    await again.load();
    assert.equal(again.all()[0].text, 'Post pins');
    await assert.rejects(s.add({ project: 'p', text: '  ' }), (e) => e.status === 400);
    await assert.rejects(s.add({ project: 'p', text: 'x', days: [] }), (e) => e.status === 400);
    await assert.rejects(s.add({ project: 'p', text: 'x', days: [9] }), (e) => e.status === 400);
    await assert.rejects(s.update('nope', {}), (e) => e.status === 404);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
