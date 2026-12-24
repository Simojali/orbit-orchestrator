// What is due, done or missed. Shared by the panel, the server and the boss tool.
//
// A task: { id, project, text, created, days, doneAt, doneDays, deletedAt }
//   days: null for a one-time task, or the weekdays it repeats on (0 = Sunday … 6 = Saturday)

/** A day runs from 4 in the morning, so working past midnight still counts as the same day. */
export const DAY_START_HOUR = 4;
export const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const pad = (n) => String(n).padStart(2, '0');
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function dayKey(when = new Date()) {
  const d = new Date(when);
  d.setHours(d.getHours() - DAY_START_HOUR);
  return keyOf(d);
}
export function shiftDay(key, by) {
  const d = new Date(`${key}T12:00:00`);
  d.setDate(d.getDate() + by);
  return keyOf(d);
}
export const weekday = (key) => new Date(`${key}T12:00:00`).getDay();

export const isDone = (t, day) => (t.days ? !!t.doneDays?.[day] : !!t.doneAt);

/** Should it be on the list for this day? A finished one-time task stays for the rest of the day it was done. */
export function isDue(t, day) {
  if (t.deletedAt) return false;
  if (!t.days) return !t.doneAt || dayKey(t.doneAt) === day;
  return t.days.includes(weekday(day)) && dayKey(t.created) <= day;
}

/** The last time a repeating task was due before today, or null. */
function lastDue(t, day) {
  const first = dayKey(t.created);
  for (let d = shiftDay(day, -1), i = 0; d >= first && i < 7; d = shiftDay(d, -1), i++) if (t.days.includes(weekday(d))) return d;
  return null;
}

/** "Missed yesterday", "4 in a row", or null. */
export function habitNote(t, day) {
  if (!t.days) return null;
  const last = lastDue(t, day);
  if (last && !isDone(t, last)) return isDone(t, day) ? null : { missed: true, text: last === shiftDay(day, -1) ? 'Missed yesterday' : `Missed ${DAY_NAMES[weekday(last)]}` };
  let run = isDone(t, day) ? 1 : 0;
  for (let d = last; d && isDone(t, d); d = lastDue(t, d)) run++;
  return run >= 2 ? { missed: false, text: `${run} in a row` } : null;
}

export function repeatText(days) {
  if (!days) return '';
  if (days.length === 7) return 'Every day';
  if (days.length === 5 && !days.includes(0) && !days.includes(6)) return 'Weekdays';
  return [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => DAY_NAMES[d].slice(0, 3)).join(', ');
}

/** Today's list: open tasks first (repeating, then one-time, oldest first), then finished ones. */
export function todayList(tasks, day = dayKey(), project = null) {
  const due = tasks.filter((t) => (!project || t.project === project) && isDue(t, day));
  const order = (a, b) => Number(!a.days) - Number(!b.days) || a.created.localeCompare(b.created);
  return { open: due.filter((t) => !isDone(t, day)).sort(order), done: due.filter((t) => isDone(t, day)).sort(order) };
}
