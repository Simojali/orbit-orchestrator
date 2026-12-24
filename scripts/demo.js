// Orbit with made-up projects, so you can look around without showing (or having) real ones.
// Everything lives in a temporary folder that is deleted when you stop it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-demo-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
const at = (...p) => path.join(dir, ...p);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const HOME = '/Users/demo/projects';
const uuid = () => crypto.randomUUID();
const idOf = (root) => `demo-${crypto.createHash('sha1').update(root).digest('hex').slice(0, 12)}`;

/** One made-up session file. turns: ['user'|'claude', text] or ['tool', name, input, result]. */
function session(project, title, ago, turns, { parent = null, end = null, agents = [] } = {}) {
  const cwd = `${HOME}/${project}`;
  const folder = at('sessions', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const id = uuid();
  const last = Date.now() - ago;
  let clock = last - (turns.length + 2) * 2 * MIN - (parent ? 0 : HOUR);
  const step = Math.max(1000, (last - clock) / (turns.length * 2 + 3));
  const rec = (o) => { clock += step; return { uuid: uuid(), timestamp: new Date(Math.min(clock, last)).toISOString(), cwd, sessionId: id, gitBranch: 'main', isSidechain: false, ...o }; };
  const says = (content, stop) => rec({ type: 'assistant', message: { id: uuid(), role: 'assistant', model: 'claude-demo', stop_reason: stop, content } });
  const out = [{ type: 'ai-title', aiTitle: title, sessionId: id }];
  if (parent) out.push({ type: 'derived-from', v: 1, sessionId: id, sessions: [{ type: 'claude_code_session', id: parent, via: 'launch', started: id }] });
  for (const [kind, a, b, c] of turns) {
    if (kind === 'user') out.push(rec({ type: 'user', message: { role: 'user', content: a } }));
    else if (kind === 'claude') out.push(says([{ type: 'text', text: a }], 'end_turn'));
    else {
      const tid = `toolu_${uuid().slice(0, 12)}`;
      out.push(says([{ type: 'tool_use', id: tid, name: a, input: b }], 'tool_use'));
      out.push(rec({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: c }] } }));
    }
  }
  const tid = `toolu_${uuid().slice(0, 12)}`;
  if (end?.question) out.push(says([{ type: 'tool_use', id: tid, name: 'AskUserQuestion', input: { questions: [end.question] } }], 'tool_use'));
  if (end?.running) out.push(says([{ type: 'tool_use', id: tid, name: 'Bash', input: { description: end.running, command: 'npm test' } }], 'tool_use'), { type: 'call-started', toolUseId: tid, name: 'Bash', sessionId: id });
  if (end?.error) out.push(rec({ type: 'system', subtype: 'api_error', error: { formatted: end.error }, retryAttempt: 10, maxRetries: 10 }));
  // The last record is the last thing that happened, so every time moves up to end there.
  const late = last - Math.min(clock, last);
  for (const o of out) if (o.timestamp) o.timestamp = new Date(new Date(o.timestamp).getTime() + late).toISOString();
  const write = (file, records, when) => { fs.writeFileSync(file, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`); fs.utimesSync(file, new Date(when), new Date(when)); };
  write(path.join(folder, `${id}.jsonl`), out, last);
  if (agents.length) fs.mkdirSync(path.join(folder, id, 'subagents'), { recursive: true });
  agents.forEach(([name, answer], i) => {
    const file = path.join(folder, id, 'subagents', `agent-demo${i}`);
    const side = (o) => ({ ...rec(o), isSidechain: true });
    write(`${file}.jsonl`, [side({ type: 'user', message: { role: 'user', content: name } }), side({ type: 'assistant', message: { id: uuid(), role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: answer }] } })], last - MIN);
    fs.writeFileSync(`${file}.meta.json`, JSON.stringify({ description: name, agentType: 'general-purpose', finished: true }));
  });
  return id;
}

const shop = session('Sunny Shop', 'Online store', 3 * MIN, [
  ['user', 'Add a wishlist to the product page'],
  ['tool', 'Read', { file_path: 'src/ProductPage.jsx' }, 'export function ProductPage() { … }'],
  ['claude', 'I’ll add a heart button that saves to the account, or to this browser for guests.'],
  ['tool', 'Edit', { file_path: 'src/ProductPage.jsx' }, 'Updated'],
], { end: { running: 'Run the store tests' }, agents: [['Compare wishlist designs', 'Three stores keep the heart on the photo.'], ['Check accessibility', 'The button needs a label. Added.'], ['Review the database change', 'Looks safe.']] });
session('Sunny Shop', 'Product photos', 5 * HOUR, [['user', 'Resize all product photos'], ['claude', 'All 48 photos are resized. The page is 1.2 MB lighter.']], { parent: shop });
session('Sunny Shop', 'Checkout fixes', DAY, [['user', 'The total is wrong with a coupon'], ['claude', 'Fixed: the coupon was applied before shipping was added.']], { parent: shop });
session('Travel blog', 'Lisbon guide', 12 * MIN, [['user', 'Write the intro for the Lisbon guide'], ['claude', 'I have two directions for the tone.']], {
  end: { question: { question: 'Which tone should the Lisbon guide use?', header: 'Tone', multiSelect: false, options: [{ label: 'Personal story (Recommended)', description: 'Starts with your first morning there. Warm and easy to read.' }, { label: 'Practical', description: 'Starts with where to stay and what it costs.' }] } },
});
session('Recipe app', 'Weekly meal planner', 2 * HOUR, [['user', 'Plan meals for a week'], ['claude', 'The planner is ready. It fills a week from saved recipes and writes the shopping list.']], { agents: [['Test on a small screen', 'The list button was hidden. Fixed.']] });
const film = session('Short film', 'Storyboard', 9 * HOUR, [['user', 'Turn the script into a storyboard'], ['claude', 'The storyboard has 14 shots. Shots 6 and 9 need your notes.']]);
session('Short film', 'Sound design', 30 * HOUR, [['user', 'List the sounds we need'], ['claude', '23 sounds, grouped by scene.']], { parent: film });
session('Weather widget', 'Forecast API', 3 * DAY, [['user', 'Show the next 5 days'], ['tool', 'WebFetch', { url: 'https://api.example.com/forecast' }, '…']], { end: { error: 'Connection refused' } });
session('Language cards', 'Spaced repetition', 4 * DAY, [['user', 'Cards should come back after a few days'], ['claude', 'Done. Each card returns after 1, 3, 7 and 16 days.']]);
session('Portfolio', 'New homepage', 6 * DAY, [['user', 'Make the homepage simpler'], ['claude', 'It’s now one column with your three best projects.']]);
session('Garden planner', 'Planting calendar', 11 * DAY, [['user', 'When should I plant tomatoes?'], ['claude', 'I added a calendar based on your frost dates.']]);

const project = (name) => idOf(`${HOME}/${name}`);
const look = { 'Sunny Shop': ['orange', '🛒'], 'Travel blog': ['sky', '🌍'], 'Recipe app': ['clay', '🍲'], 'Short film': ['violet', '🎬'], 'Weather widget': ['blue', '⛅'], 'Language cards': ['teal', '💬'], Portfolio: ['pink', '🎨'], 'Garden planner': ['olive', '🌱'] };
fs.mkdirSync(at('looks'), { recursive: true });
fs.writeFileSync(at('looks', 'looks.json'), JSON.stringify(Object.fromEntries(Object.entries(look).map(([n, [color, icon]]) => [project(n), { color, icon }]))));

const day = (n) => { const d = new Date(Date.now() - 4 * HOUR - n * DAY); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const task = (name, text, daily, doneOn = []) => ({ id: uuid(), project: project(name), text, created: new Date(Date.now() - 5 * DAY).toISOString(), days: daily ? [0, 1, 2, 3, 4, 5, 6] : null, doneAt: null, doneDays: Object.fromEntries(doneOn.map((n) => [day(n), 'demo'])) });
fs.writeFileSync(at('todos.json'), JSON.stringify({ tasks: [
  task('Sunny Shop', 'Answer customer questions', true, [1, 2, 3]), task('Sunny Shop', 'Order new packaging', false),
  task('Travel blog', 'Post one photo', true, [2]), task('Short film', 'Send notes on shots 6 and 9', false), task('Language cards', 'Review 20 cards', true, [0, 1, 2, 3]),
] }));

const base = { angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1, strokeStyle: 'solid', roughness: 0, opacity: 100, groupIds: [], frameId: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false };
const note = (id, x, y, color, text) => [
  { ...base, id, type: 'rectangle', x, y, width: 200, height: 160, strokeColor: 'transparent', backgroundColor: color, roundness: { type: 3, value: 8 }, boundElements: [{ id: `${id}t`, type: 'text' }] },
  { ...base, id: `${id}t`, type: 'text', x: x + 20, y: y + 55, width: 160, height: 50, roundness: null, text, originalText: text, fontSize: 20, fontFamily: 6, textAlign: 'center', verticalAlign: 'middle', containerId: id, autoResize: true, lineHeight: 1.25 },
];
const arrow = (id, x, y, dx, dy) => ({ ...base, id, type: 'arrow', x, y, width: Math.abs(dx), height: Math.abs(dy), points: [[0, 0], [dx, dy]], strokeWidth: 2, strokeColor: '#868e96', roundness: { type: 2 }, startBinding: null, endBinding: null, lastCommittedPoint: null, startArrowhead: null, endArrowhead: 'arrow', elbowed: false });
fs.mkdirSync(at('boards', project('Sunny Shop')), { recursive: true });
fs.writeFileSync(at('boards', project('Sunny Shop'), 'board.json'), JSON.stringify({
  rev: 1, updatedAt: new Date().toISOString(), project: { name: 'Sunny Shop', path: `${HOME}/Sunny Shop`, machine: 'DEMO' }, appState: { theme: 'light' },
  elements: [...note('a', 0, 0, '#ffec99', 'Wishlist by email'), ...note('b', 300, 0, '#b2f2bb', 'Gift cards'), ...note('c', 600, 0, '#a5d8ff', 'Summer sale page'), ...note('d', 300, 260, '#fcc2d7', 'Photo reviews'), arrow('e', 210, 80, 80, 0), arrow('f', 510, 80, 80, 0), arrow('g', 400, 170, 0, 80)],
}));

Object.assign(process.env, {
  PORT: process.env.DEMO_PORT || '4320', HOST: '127.0.0.1', MACHINE: 'DEMO', MACHINE_NAME: 'Demo computer', PLANNED_MACHINES: '',
  CLAUDE_PROJECTS_DIR: at('sessions'), CLAUDE_APP_SESSIONS_DIR: at('none'), BOARDS_DIR: at('boards'), LOOKS_DIR: at('looks'), TODOS_FILE: at('todos.json'), PREFS_FILE: at('prefs.json'), BOSS_FILE: at('boss.json'),
});
await import('../server/index.js');
console.log('Demo with made-up projects. Press Ctrl+C to stop.');
