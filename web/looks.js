// A project's look: color, icon and cover. Shared by the map, the editor and the server's checks.

export const COLORS = {
  blue: '#5b8def', teal: '#2fb3a4', violet: '#9080ee', pink: '#e0709f', orange: '#e28d45',
  olive: '#9aab3c', sky: '#4bb2dc', clay: '#c87661', gold: '#cfa935', slate: '#8c97ab',
};
const NAMES = Object.keys(COLORS);

/** Without a choice, every project still gets its own steady color. */
export function autoColor(id) {
  let h = 2166136261;
  for (const c of String(id)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return NAMES[(h >>> 0) % NAMES.length];
}

/** One or two letters to stand in for an icon. */
export function initials(name) {
  const words = String(name || '').split(/[\s_\-.]+/).filter(Boolean);
  const first = (w) => [...w][0]?.toUpperCase() || '';
  return words.length > 1 ? first(words[0]) + first(words[1]) : [...(words[0] || '?')].slice(0, 2).join('').toUpperCase();
}

/** What to draw for a project: { color, icon, mode: 'board'|'image'|'plain'|'none', src, ... } */
export function resolveLook(p) {
  const look = p.look || {};
  const color = COLORS[look.color] || COLORS[autoColor(p.id)];
  const base = { color, icon: look.icon || null, position: look.position ?? 50 };
  const cover = look.cover || 'board';
  if (cover === 'none') return { ...base, mode: 'none' };
  if (cover === 'image' && look.image) return { ...base, mode: 'image', src: `/api/looks/${p.id}/image?v=${look.image}` };
  if (p.board?.preview) return { ...base, mode: 'board', theme: p.board.theme, src: `/api/boards/${p.id}/preview?v=${p.board.preview}` };
  return { ...base, mode: 'plain' };
}
