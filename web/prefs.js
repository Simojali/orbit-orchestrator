// Settings that should survive: saved in the browser for speed and on the server for good.
const KEYS = { order: 'orchestrator.order', view: 'orchestrator.orientation', todoProjects: 'orchestrator.todoProjects', boardTheme: 'orchestrator.boardTheme' };

const text = (v) => (typeof v === 'string' ? v : JSON.stringify(v));

export function savePref(name, value) {
  if (localStorage.getItem(KEYS[name]) === text(value)) return;
  localStorage.setItem(KEYS[name], text(value));
  fetch('/api/prefs', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [name]: value }) }).catch(() => {});
}

/** The server's copy wins over whatever this browser remembers. */
export function adoptPrefs(prefs) {
  for (const [name, value] of Object.entries(prefs || {})) if (KEYS[name]) localStorage.setItem(KEYS[name], text(value));
}
