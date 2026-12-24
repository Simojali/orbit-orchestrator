// Quick look at everything, for the boss chat. Reads the running Orbit; never touches projects.
//   node scripts/boss.js status            what is running, waiting or broken, and what was used in the last day
//   node scripts/boss.js projects          every project with its folder and chats
//   node scripts/boss.js board <project>   the ideas on a project's board
//   node scripts/boss.js todo [project]                    today's to-dos
//   node scripts/boss.js todo add <project> <text> [--daily | --days mon,wed]
//   node scripts/boss.js todo done|undo|delete <words from the to-do>
//   node scripts/boss.js log <project> <action> <detail>   record what the boss did
import fs from 'node:fs/promises';
import path from 'node:path';
import { config, ROOT } from '../server/config.js';
import { DAY_NAMES, EVERY_DAY, dayKey, habitNote, isDone, repeatText, todayList } from '../web/todo-rules.js';
import { describeBoard } from '../server/boards/describe.js';

const base = `http://127.0.0.1:${config.port}`;
const [cmd = 'status', ...args] = process.argv.slice(2);

async function send(method, url, body) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const out = await r.json();
  if (!r.ok) { console.error(out.error); process.exit(1); }
  return out;
}
async function get(url) {
  let r;
  try { r = await fetch(base + url); } catch { console.error(`Orbit is not running on ${base}. Start it with: npm start`); process.exit(1); }
  if (!r.ok) { console.error((await r.json().catch(() => ({}))).error || r.status); process.exit(1); }
  return r.json();
}
const ago = (iso) => { const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`; };
const chatId = (s) => s.app?.link?.split('/').pop() || '(not in the Claude app)';
function find(projects, q) {
  const n = String(q || '').trim().toLowerCase();
  const folder = (p) => path.basename(p.path).trim().toLowerCase(); // still findable after a rename on the map
  const exact = projects.filter((p) => p.id === n || p.name.trim().toLowerCase() === n || folder(p) === n);
  const hits = exact.length ? exact : projects.filter((p) => p.name.toLowerCase().includes(n) || folder(p).includes(n) || p.sessions.some((s) => s.title.toLowerCase().includes(n)));
  if (n && hits.length === 1) return hits[0];
  console.error(hits.length ? `Which one? ${hits.map((p) => p.name).join(', ')}` : `No project matches "${q}"`);
  process.exit(1);
}

if (cmd === 'log') {
  const [project, action, ...detail] = args;
  await fs.mkdir(path.join(ROOT, 'logs'), { recursive: true });
  await fs.appendFile(path.join(ROOT, 'logs', 'activity.jsonl'), `${JSON.stringify({ time: new Date().toISOString(), machine: config.machine, project, action, detail: detail.join(' ') })}\n`);
} else {
  const { projects } = await get('/api/projects');
  if (cmd === 'status') {
    const rows = projects.flatMap((p) => p.sessions.map((s) => ({ p, s })));
    const show = (title, list) => { if (list.length) console.log(`\n${title}`, ...list.map(({ p, s }) => `\n  ${p.name} / ${s.title} [${chatId(s)}] ${ago(s.lastActivity)} ago${s.status === 'idle' ? '' : ` - ${s.reason}`}`)); };
    show('WAITING ON THE USER', rows.filter((r) => r.s.status === 'waiting'));
    show('RUNNING', rows.filter((r) => r.s.status === 'active'));
    show('ERROR', rows.filter((r) => r.s.status === 'error'));
    show('IDLE, used in the last day', rows.filter((r) => r.s.status === 'idle' && Date.now() - new Date(r.s.lastActivity) < 86400000));
  } else if (cmd === 'projects') {
    for (const p of projects) console.log(`${p.name} | ${p.path}\n${p.sessions.map((s) => `    ${s.title} [${chatId(s)}] ${s.status}, ${ago(s.lastActivity)} ago`).join('\n')}`);
  } else if (cmd === 'todo') {
    const name = (id) => projects.find((p) => p.id === id)?.name.trim() || id;
    const day = dayKey();
    const line = (t) => `${isDone(t, day) ? '[x]' : '[ ]'} ${name(t.project)}: ${t.text}${t.days ? ` (${repeatText(t.days)}${habitNote(t, day) ? `, ${habitNote(t, day).text.toLowerCase()}` : ''})` : ''}`;
    const [sub, ...rest] = args;
    if (sub === 'add') {
      const [project, ...words] = rest;
      let days = null;
      const at = words.findIndex((w) => w === '--daily' || w === '--days');
      if (at >= 0) {
        days = words[at] === '--daily' ? EVERY_DAY : String(words[at + 1]).split(',').map((d) => DAY_NAMES.findIndex((n) => n.toLowerCase().startsWith(d.trim().toLowerCase().slice(0, 3))));
        words.splice(at, words[at] === '--daily' ? 1 : 2);
      }
      console.log(`Added ${line(await send('POST', '/api/todos', { project: find(projects, project).id, text: words.join(' '), days }))}`);
    } else if (['done', 'undo', 'delete'].includes(sub)) {
      const q = rest.join(' ').toLowerCase();
      const hits = (await get('/api/todos')).tasks.filter((t) => t.text.toLowerCase().includes(q));
      if (hits.length !== 1) { console.error(hits.length ? `Which one?\n${hits.map(line).join('\n')}` : 'No to-do matches'); process.exit(1); }
      console.log(line(await send('PATCH', `/api/todos/${hits[0].id}`, sub === 'delete' ? { deleted: true } : { done: sub === 'done' })), sub === 'delete' ? '- deleted' : '');
    } else {
      const { open, done } = todayList((await get('/api/todos')).tasks, day, args.length ? find(projects, args.join(' ')).id : null);
      console.log([...open, ...done].map(line).join('\n') || 'Nothing on the list today.');
    }
  } else if (cmd === 'board') {
    const p = find(projects, args.join(' '));
    const { board } = await get(`/api/boards/${p.id}`);
    const files = await fs.readdir(path.join(config.boardsDir, p.id, 'files')).catch(() => []);
    const d = describeBoard(board?.elements || [], (id) => { const f = files.find((x) => path.parse(x).name === id); return f && path.join(config.boardsDir, p.id, 'files', f); });
    console.log(`Board of ${p.name}${board ? `, last changed ${ago(board.updatedAt)} ago` : ''}`);
    console.log(d.items.length ? d.items.map((i) => `- ${i}`).join('\n') : '(no ideas on it yet)');
    if (d.links.length) console.log(`Arrows:\n${d.links.map((l) => `- ${l}`).join('\n')}`);
    if (d.drawings) console.log(`Plus ${d.drawings} freehand strokes.`);
  } else { console.error('Commands: status, projects, board <project>, todo, log <project> <action> <detail>'); process.exit(1); }
}
