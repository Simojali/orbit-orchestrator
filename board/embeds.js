// Turns a pasted link into something a board can show: a live embed for sites that offer one,
// or a simple link card for everything else (most sites refuse to be shown inside another page).
//
// SAFETY: embeds always load from the other site's own origin, in a sandboxed frame. They are never
// written into this page (no srcdoc, no third-party scripts here), because this page's origin can
// read every session transcript.

const LINK_RE = /^https?:\/\/[^\s]+$/i;

export function parseLink(text) {
  const t = String(text ?? '').trim();
  if (!LINK_RE.test(t)) return null;
  try { return new URL(t); } catch { return null; }
}

/** Every link in a pasted text, if the text is nothing but links (one per line or space-separated). */
export function linksOnly(text) {
  const parts = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length || parts.length > 30) return null;
  return parts.every(parseLink) ? parts : null;
}

const frame = (site, src, w, h) => ({ kind: 'frame', site, src, w, h });

/** ownHost: this dashboard's host, which must never be framed. */
export function resolveEmbed(link, ownHost = '') {
  const u = parseLink(link);
  if (!u) return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m|mobile)\./, '');
  const seg = u.pathname.split('/').filter(Boolean);
  const card = { kind: 'card', site: host, w: 340, h: 116 };
  const is = (d) => host === d || host.endsWith(`.${d}`);
  const idOk = (s) => typeof s === 'string' && /^[\w-]+$/.test(s);

  if (host === 'youtu.be' || is('youtube.com') || is('youtube-nocookie.com')) {
    const short = seg[0] === 'shorts';
    const id = host === 'youtu.be' ? seg[0] : ['shorts', 'embed', 'live'].includes(seg[0]) ? seg[1] : u.searchParams.get('v');
    const start = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(u.searchParams.get('t') || u.searchParams.get('start') || '');
    const secs = start ? (+start[1] || 0) * 3600 + (+start[2] || 0) * 60 + (+start[3] || 0) : 0;
    if (idOk(id) && id !== 'videoseries') return frame('YouTube', `https://www.youtube.com/embed/${id}${secs ? `?start=${secs}` : ''}`, short ? 315 : 560, short ? 560 : 315);
    const list = u.searchParams.get('list');
    if (idOk(list)) return frame('YouTube', `https://www.youtube.com/embed/videoseries?list=${list}`, 560, 315);
    return card;
  }
  if (is('vimeo.com')) {
    const id = seg.find((s) => /^\d+$/.test(s));
    return id ? frame('Vimeo', `https://player.vimeo.com/video/${id}`, 560, 315) : card;
  }
  if (is('tiktok.com')) {
    const i = seg.indexOf('video');
    const id = i >= 0 ? seg[i + 1] : null;
    return /^\d+$/.test(id || '') ? frame('TikTok', `https://www.tiktok.com/player/v1/${id}`, 325, 578) : card;
  }
  if (is('instagram.com')) {
    const i = seg.findIndex((s) => ['p', 'reel', 'reels', 'tv'].includes(s));
    const id = i >= 0 ? seg[i + 1] : null;
    if (!idOk(id)) return card;
    return frame('Instagram', `https://www.instagram.com/${seg[i] === 'reels' ? 'reel' : seg[i]}/${id}/embed`, 400, 640);
  }
  if (host === 'x.com' || is('twitter.com')) {
    const i = seg.indexOf('status');
    const id = i >= 0 ? seg[i + 1] : null;
    return /^\d+$/.test(id || '') ? frame('X', `https://platform.twitter.com/embed/Tweet.html?id=${id}&theme=dark&dnt=true`, 480, 480) : card;
  }
  if (host === 'pin.it') return card;
  if (/(^|\.)pinterest\.[a-z.]+$/.test(host)) {
    const id = seg[0] === 'pin' ? (seg[1] || '').match(/(\d+)$/)?.[1] : null;
    return id ? frame('Pinterest', `https://assets.pinterest.com/ext/embed.html?id=${id}`, 345, 560) : card;
  }
  if (host === 'open.spotify.com') {
    const s = seg[0]?.startsWith('intl-') ? seg.slice(1) : seg;
    return ['track', 'album', 'playlist', 'episode', 'show', 'artist'].includes(s[0]) && idOk(s[1])
      ? frame('Spotify', `https://open.spotify.com/embed/${s[0]}/${s[1]}`, 420, s[0] === 'track' ? 152 : 352) : card;
  }
  if (is('loom.com')) return idOk(seg[1]) && ['share', 'embed'].includes(seg[0]) ? frame('Loom', `https://www.loom.com/embed/${seg[1]}`, 560, 350) : card;
  if (is('figma.com')) return seg.length > 1 ? frame('Figma', `https://www.figma.com/embed?embed_host=orchestrator&url=${encodeURIComponent(u.href)}`, 640, 450) : card;
  if (host === 'miro.com') {
    const i = seg.indexOf('board');
    return i >= 0 && /^[\w=-]+$/.test(seg[i + 1] || '') ? frame('Miro', `https://miro.com/app/live-embed/${seg[i + 1]}/`, 640, 450) : card;
  }
  if (host === 'docs.google.com') {
    const kind = { document: 'Google Docs', spreadsheets: 'Google Sheets', presentation: 'Google Slides' }[seg[0]];
    return kind && seg[1] === 'd' && idOk(seg[2]) ? frame(kind, `https://docs.google.com/${seg[0]}/d/${seg[2]}/preview`, 640, seg[0] === 'presentation' ? 400 : 560) : card;
  }
  if (host === 'drive.google.com') return seg[0] === 'file' && idOk(seg[2]) ? frame('Google Drive', `https://drive.google.com/file/d/${seg[2]}/preview`, 560, 400) : card;
  if (['localhost', '127.0.0.1'].includes(u.hostname)) {
    // Your own dev servers show live. Not this dashboard: a frame of it would share its access.
    const ownPort = ownHost.split(':')[1] || '80';
    return (u.port || (u.protocol === 'https:' ? '443' : '80')) === ownPort ? null : frame('Local site', u.href, 800, 560);
  }
  return card;
}

/** "youtube.com/watch…" style label for a card. */
export function linkLabel(link) {
  const u = parseLink(link);
  if (!u) return { host: '', path: '' };
  let p = u.pathname.replace(/\/$/, '');
  try { p = decodeURIComponent(p); } catch { /* keep as is */ }
  const last = p.split('/').filter(Boolean).at(-1) || '';
  return { host: u.hostname.replace(/^www\./, ''), path: last.replace(/\.\w{2,5}$/, '').replace(/[-_+]+/g, ' ').trim() };
}
