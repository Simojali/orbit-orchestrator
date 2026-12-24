// Turns a board into plain text, so the boss chat can read the user's ideas.
const COLORS = { '#ffec99': 'yellow', '#b2f2bb': 'green', '#a5d8ff': 'blue', '#fcc2d7': 'pink', '#d0bfff': 'purple' };
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** Notes, text, links and pictures in reading order, then the arrows between them. filePath(fileId): where a picture is. */
export function describeBoard(elements, filePath = () => null) {
  const live = elements.filter((e) => !e.isDeleted && !e.customData?.session && !e.customData?.lineage);
  const inside = new Map(live.filter((e) => e.type === 'text' && e.containerId).map((e) => [e.containerId, oneLine(e.originalText || e.text)]));
  const names = new Map();
  const items = [];
  for (const e of live.filter((x) => !(x.type === 'text' && x.containerId)).sort((a, b) => Math.round(a.y / 80) - Math.round(b.y / 80) || a.x - b.x)) {
    let line = null;
    let name = null;
    if (e.type === 'text') { name = oneLine(e.originalText || e.text); line = `text: ${name}`; }
    else if (e.type === 'embeddable') { name = e.link; line = `link: ${e.link}`; }
    else if (e.type === 'image') { name = 'picture'; line = `picture: ${filePath(e.fileId) || e.fileId}`; }
    else if (e.type === 'frame') { name = oneLine(e.name) || 'frame'; line = `frame: ${name}`; }
    else if (['rectangle', 'ellipse', 'diamond'].includes(e.type)) {
      name = inside.get(e.id) || `empty ${e.type}`;
      const color = COLORS[e.backgroundColor];
      line = `${color ? `${color} note` : e.type}: ${name}`;
    }
    if (line) { names.set(e.id, name); items.push(line); }
  }
  const links = live.filter((e) => (e.type === 'arrow' || e.type === 'line') && names.has(e.startBinding?.elementId) && names.has(e.endBinding?.elementId))
    .map((e) => `${names.get(e.startBinding.elementId)} -> ${names.get(e.endBinding.elementId)}${inside.get(e.id) ? ` (${inside.get(e.id)})` : ''}`);
  const drawn = live.filter((e) => e.type === 'freedraw').length;
  return { items, links, drawings: drawn };
}
