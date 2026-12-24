// Small shared helpers for the dashboard.

export const $ = (sel, root = document) => root.querySelector(sel);

export const STATUS_LABEL = { active: 'Active', waiting: 'Waiting on me', error: 'Error', idle: 'Idle' };

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'html') n.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(n.style, v);
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) n.append(c);
  return n;
}

export function svg(tag, attrs = {}) {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v);
  return n;
}

/** Move and scale a dotted background with the canvas on it. Zoomed far out, dots thin out instead of turning to mush. */
export function placeDots(node, x, y, zoom) {
  let gap = 24 * zoom;
  while (gap < 14) gap *= 2;
  node.style.backgroundSize = `${gap}px ${gap}px`;
  node.style.backgroundPosition = `${x}px ${y}px`;
}

export function ago(iso) {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function fullTime(iso) {
  return iso ? new Date(iso).toLocaleString() : '';
}

export function shortPath(p) {
  if (!p) return '';
  const m = /^(\/Users\/[^/]+|\/home\/[^/]+|\/root|[A-Za-z]:\\Users\\[^\\]+)(?=[\\/]|$)/.exec(p);
  return m ? '~' + p.slice(m[0].length) : p;
}

// ---------- tiny, safe markdown (escape first, then add a few constructs) ----------

function inline(s) {
  return esc(s)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
}

function tableHtml(rows) {
  const cells = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  const [head, , ...body] = rows;
  const th = cells(head).map((c) => `<th dir="auto">${inline(c)}</th>`).join('');
  const tb = body.map((r) => `<tr>${cells(r).map((c) => `<td dir="auto">${inline(c)}</td>`).join('')}</tr>`).join('');
  return `<table><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table>`;
}

function mdText(part) {
  const lines = part.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*\|/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
      i--;
      out.push(tableHtml(rows));
      continue;
    }
    const h = /^(#{1,4}) (.+)$/.exec(line);
    out.push(h ? `<span class="h">${inline(h[2])}</span>` : inline(line));
  }
  return out.join('\n').replace(/\n?(<table>[\s\S]*?<\/table>)\n?/g, '$1');
}

export function md(text) {
  return String(text ?? '').split(/```/).map((part, i) => {
    if (i % 2 === 1) return `<pre><code>${esc(part.replace(/^[\w+-]*\n/, '').replace(/\n$/, ''))}</code></pre>`;
    return mdText(part);
  }).join('');
}
