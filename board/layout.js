// Where session cards go on a board. Pure functions, no editor needed.

export const CARD = { w: 280, h: 118 };
const GAP_X = 36;
const GAP_Y = 76;
const CLEAR = 140; // space between the session tree and ideas already on the board

const SESSION_LINK = 'https://orchestrator.local/session/'; // a label, never fetched

export const sessionLink = (id) => SESSION_LINK + encodeURIComponent(id);
export function sessionFromLink(link) {
  if (!String(link || '').startsWith(SESSION_LINK)) return null;
  try { return decodeURIComponent(link.slice(SESSION_LINK.length)); } catch { return null; }
}

/** First spot at or to the right of (x, y) where a w×h box overlaps nothing. */
export function clearSpot(boxes, x, y, w, h, gap = 24) {
  for (let i = 0; i <= boxes.length; i++) {
    const hit = boxes.find((b) => b.x < x + w + 12 && b.x + b.width > x - 12 && b.y < y + h && b.y + b.height > y);
    if (!hit) break;
    x = hit.x + hit.width + gap;
  }
  return { x, y };
}

/**
 * Cards to add so the board shows every session of the project.
 * elements: what is on the board. placed: ids of sessions that were put on this board before; if one of
 * those is missing now, the user removed it, so it stays away.
 */
export function planSessions(sessions, elements, placed) {
  const cards = new Map(elements.filter((e) => e.customData?.session).map((e) => [e.customData.session, e]));
  const known = new Set(placed);
  const missing = sessions.filter((s) => !cards.has(s.id) && !known.has(s.id))
    .sort((a, b) => (a.firstTs || '').localeCompare(b.firstTs || '') || a.id.localeCompare(b.id));
  if (!missing.length) return [];
  const card = (s, x, y) => ({ id: s.id, x, y, parentId: s.parentId || null, relation: s.relation || null });

  if (!cards.size) return tree(missing, card, elements);

  // The board is already arranged: put newcomers under their parent, or at the end of the top row.
  const boxes = [...elements];
  const out = [];
  for (const s of missing) {
    const parent = s.parentId && cards.get(s.parentId);
    const all = [...cards.values()];
    const from = parent
      ? { x: parent.x, y: parent.y + parent.height + GAP_Y }
      : { x: Math.max(...all.map((c) => c.x + c.width)) + GAP_X, y: Math.min(...all.map((c) => c.y)) };
    const at = clearSpot(boxes, from.x, from.y, CARD.w, CARD.h, GAP_X);
    const box = { x: at.x, y: at.y, width: CARD.w, height: CARD.h };
    boxes.push(box);
    cards.set(s.id, box);
    out.push(card(s, at.x, at.y));
  }
  return out;
}

/** First visit: the same tree as on the map, above whatever is already on the board. */
function tree(sessions, card, elements) {
  const ids = new Set(sessions.map((s) => s.id));
  const kids = (id) => sessions.filter((s) => (ids.has(s.parentId) ? s.parentId : null) === id);
  const out = [];
  let depthMax = 0;
  const place = (s, left, depth) => {
    depthMax = Math.max(depthMax, depth);
    let x = left;
    const own = card(s, left, depth * (CARD.h + GAP_Y));
    out.push(own);
    const children = kids(s.id);
    if (!children.length) return left + CARD.w;
    const xs = [];
    for (const c of children) {
      const at = out.length;
      const right = place(c, x, depth + 1);
      xs.push(out[at].x);
      x = right + GAP_X;
    }
    own.x = (xs[0] + xs.at(-1)) / 2;
    return x - GAP_X;
  };
  let x = 0;
  for (const s of kids(null)) x = place(s, x, 0) + GAP_X;
  if (elements.length) {
    const minX = Math.min(...elements.map((e) => e.x));
    const minY = Math.min(...elements.map((e) => e.y));
    const height = (depthMax + 1) * (CARD.h + GAP_Y) - GAP_Y;
    for (const c of out) { c.x += minX; c.y += minY - CLEAR - height; }
  }
  return out;
}
