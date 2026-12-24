// Loads .env (no dependency) and exposes settings. Secrets live only in .env.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (/^(['"]).*\1$/.test(val)) val = val.slice(1, -1);
    if (!(key in process.env)) process.env[key] = val;
  }
}
loadEnv(path.join(ROOT, '.env'));

const HERE = { darwin: ['MAC', 'This Mac'], win32: ['PC', 'This PC'] }[process.platform] || ['LINUX', 'This computer'];
const tag = (v) => String(v || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 8);
// The tag is part of every project's id, so changing it later separates projects from their boards.
const machine = tag(process.env.MACHINE).length > 1 ? tag(process.env.MACHINE) : HERE[0];
// Computers to show as "not connected yet", e.g. PLANNED_MACHINES=PC:Windows PC
const planned = Object.fromEntries((process.env.PLANNED_MACHINES || '').split(',').map((x) => x.split(':')).filter(([t]) => tag(t).length > 1).map(([t, name]) => [tag(t), (name || t).trim()]));

const untilde = (p) => (/^~(?=$|[\\/])/.test(p) ? path.join(os.homedir(), p.slice(1)) : p);

/** Folders Claude Code keeps sessions in. Set by hand, or the usual places. */
export function sessionDirs(env = process.env) {
  const set = (env.CLAUDE_PROJECTS_DIR || '').split(path.delimiter).map((x) => x.trim()).filter(Boolean).map(untilde);
  const homes = [env.CLAUDE_CONFIG_DIR && untilde(env.CLAUDE_CONFIG_DIR), path.join(os.homedir(), '.claude'), path.join(os.homedir(), '.config', 'claude')].filter(Boolean);
  // Naming the Claude folder itself, such as ~/.claude-work, works too.
  const dirs = set.length ? set.map((d) => (fs.existsSync(path.join(d, 'projects')) && path.basename(d) !== 'projects' ? path.join(d, 'projects') : d)) : homes.map((d) => path.join(d, 'projects'));
  const real = (d) => { try { return fs.realpathSync(d); } catch { return path.resolve(d); } };
  return [...new Map(dirs.map((d) => [real(d), path.resolve(d)])).values()];
}

export const config = {
  port: Number(process.env.PORT || 4317),
  host: process.env.HOST || '127.0.0.1',
  machine,
  machines: { [machine]: process.env.MACHINE_NAME || HERE[1], ...planned },
  boardsDir: process.env.BOARDS_DIR || path.join(ROOT, 'data', 'boards'),
  bossFile: process.env.BOSS_FILE || path.join(ROOT, 'data', 'boss.json'),
  todosFile: process.env.TODOS_FILE || path.join(ROOT, 'data', 'todos.json'),
  prefsFile: process.env.PREFS_FILE || path.join(ROOT, 'data', 'prefs.json'),
  looksDir: process.env.LOOKS_DIR || path.join(ROOT, 'data', 'looks'),
  projectsDirs: sessionDirs(),
};
