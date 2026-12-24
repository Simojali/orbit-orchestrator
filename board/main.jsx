import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Excalidraw, MainMenu, restoreElements, newElementWith, getSceneVersion, CaptureUpdateAction, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import './board.css';
import { CARD, clearSpot, planSessions, sessionFromLink, sessionLink } from './layout.js';
import { LiveProject, SessionCard, SessionsMenu, useLive } from './sessions.jsx';
import { ChatPanel, panelElement } from '../web/chat.js';
import { drawPreview } from './preview.js';
import { TodoPanel } from '../web/todos.js';
import { todayList } from '../web/todo-rules.js';
import { adoptPrefs, savePref } from '../web/prefs.js';
import { placeDots } from '../web/util.js';
import { linksOnly, linkLabel, parseLink, resolveEmbed } from './embeds.js';

const params = new URLSearchParams(location.search);
const id = params.get('id') || '';
const api = `/api/boards/${encodeURIComponent(id)}`;
const SAVE_AFTER_MS = 700;
const KEEP_STATE = ['scrollX', 'scrollY', 'zoom', 'theme', 'gridModeEnabled', 'currentItemFontFamily'];

const NOTES = [
  ['Yellow', '#ffec99'], ['Green', '#b2f2bb'], ['Blue', '#a5d8ff'], ['Pink', '#fcc2d7'], ['Purple', '#d0bfff'],
];

// New boards open in the theme you last chose on any board.
const THEME_KEY = 'orchestrator.boardTheme';
const lastTheme = () => (localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light');

const live = new LiveProject(id);

/** Things the user put here, as opposed to session cards and the lines between them. */
const isOwn = (e) => !e.customData?.session && !e.customData?.lineage && !(e.type === 'text' && e.containerId);

/** Session cards plus the arrows from the session that started each one. */
function buildCards(plan, scene) {
  const stamp = Date.now().toString(36); // a card that is put back must not reuse a deleted element's id
  const cardIds = new Map(scene.filter((e) => e.customData?.session && !e.isDeleted).map((e) => [e.customData.session, e.id]));
  const at = new Map(scene.map((e) => [e.id, e]));
  const cards = [];
  const arrows = [];
  const bound = new Map(); // element id -> arrows to attach
  for (const c of plan) {
    const card = {
      id: `session-${c.id}-${stamp}`, type: 'embeddable', x: c.x, y: c.y, width: CARD.w, height: CARD.h, link: sessionLink(c.id),
      strokeColor: 'transparent', backgroundColor: 'transparent', roundness: { type: 3, value: 12 }, customData: { session: c.id },
    };
    cards.push(card);
    cardIds.set(c.id, card.id);
    at.set(card.id, card);
  }
  for (const c of plan) {
    const from = at.get(cardIds.get(c.parentId));
    const to = at.get(cardIds.get(c.id));
    if (!from) continue;
    const arrow = { id: `lineage-${c.id}-${stamp}`, type: 'arrow' };
    const x = from.x + from.width / 2;
    const y = from.y + from.height + 4;
    const dx = to.x + to.width / 2 - x;
    const dy = to.y - 4 - y;
    arrows.push({
      ...arrow, x, y, width: Math.abs(dx), height: Math.abs(dy), points: [[0, 0], [dx, dy]], endArrowhead: 'arrow',
      strokeColor: '#868e96', strokeWidth: 1, strokeStyle: c.relation === 'forked' ? 'dashed' : 'solid', roughness: 0,
      startBinding: { elementId: from.id, focus: 0, gap: 4 }, endBinding: { elementId: to.id, focus: 0, gap: 4 },
      customData: { lineage: c.id },
    });
    for (const e of [from, to]) bound.set(e.id, [...(bound.get(e.id) || []), arrow]);
  }
  for (const c of cards) c.boundElements = bound.get(c.id) || [];
  const kept = scene.map((e) => (bound.has(e.id) ? newElementWith(e, { boundElements: [...(e.boundElements || []), ...bound.get(e.id)] }) : e));
  return [...kept, ...restoreElements([...arrows, ...cards], null)];
}

// ---------- embeds ----------

function Embed({ link }) {
  const e = resolveEmbed(link, location.host);
  if (e?.kind === 'frame') {
    return (
      <iframe
        className="embed" src={e.src} title={`${e.site} embed`} loading="lazy" allowFullScreen
        allow="autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-write"
        referrerPolicy="strict-origin-when-cross-origin"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation"
      />
    );
  }
  const { host, path } = linkLabel(link);
  return (
    <a className="linkcard" href={parseLink(link) ? link : undefined} target="_blank" rel="noreferrer noopener">
      <span className="lc-host">{host}</span>
      <span className="lc-path" dir="auto">{path || host}</span>
      <span className="lc-open">Open link</span>
    </a>
  );
}

// ---------- saving ----------

/** Saves the newest scene, one request at a time, pictures before the drawing that uses them. */
function createSaver({ rev, savedFiles, onStatus, onSaved }) {
  let current = rev;
  let pending = null;
  let running = false;
  let timer = null;
  let stopped = false;
  let retry = 0;

  async function flush() {
    clearTimeout(timer);
    timer = null;
    if (running || !pending || stopped) return;
    running = true;
    const job = pending;
    pending = null;
    onStatus('saving');
    try {
      const used = new Set(job.elements.filter((e) => e.type === 'image' && e.fileId).map((e) => e.fileId));
      for (const fid of used) {
        const f = job.files[fid];
        if (savedFiles.has(fid) || !f?.dataURL) continue;
        const blob = await (await fetch(f.dataURL)).blob();
        const r = await fetch(`${api}/files/${encodeURIComponent(fid)}`, { method: 'PUT', headers: { 'Content-Type': f.mimeType }, body: blob });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Picture not saved (${r.status})`);
        savedFiles.add(fid);
      }
      const r = await fetch(api, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseRev: current, elements: job.elements, appState: job.appState }),
      });
      if (r.status === 409) { stopped = true; onStatus('conflict'); return; }
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Not saved (${r.status})`);
      current = (await r.json()).rev;
      retry = 0;
      onStatus(pending ? 'saving' : 'saved');
      onSaved(job);
    } catch (e) {
      pending ||= job;
      onStatus('error', e.message);
      timer = setTimeout(flush, Math.min(15000, 1000 * 2 ** retry++));
      return;
    } finally {
      running = false;
    }
    if (pending) flush();
  }

  return {
    queue(job) {
      if (stopped) return;
      pending = job;
      onStatus('saving');
      clearTimeout(timer);
      timer = setTimeout(flush, SAVE_AFTER_MS);
    },
    flush,
    /** Resolves once everything is on disk, or after ms. */
    async settle(ms) {
      const end = Date.now() + ms;
      flush();
      while (!stopped && (running || pending) && Date.now() < end) await new Promise((r) => setTimeout(r, 30));
    },
    dirty: () => !stopped && (running || !!pending),
  };
}

// ---------- page ----------

const STATUS = { saved: 'Saved', saving: 'Saving…', conflict: 'Changed in another tab' };

function Board({ data, files }) {
  const [ex, setEx] = useState(null);
  const [status, setStatus] = useState({ kind: 'saved' });
  const [count, setCount] = useState((data.board?.elements || []).filter(isOwn).length);
  const [onBoard, setOnBoard] = useState(new Set());
  const [ready, setReady] = useState(false);
  const [cardSelected, setCardSelected] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [theme, setTheme] = useState(data.board?.appState?.theme || lastTheme());
  const [linkOpen, setLinkOpen] = useState(false);
  const saver = useRef(null);
  const canvas = useRef(null);
  const placed = useRef(new Set(data.board?.appState?.placedSessions || [])); // sessions this board has been given
  const last = useRef(null); // fingerprint of what was last saved or loaded

  // The map shows a small picture of the board. Redraw it shortly after changes, and before leaving.
  const drawing = useRef({ timer: null, job: null });
  const sendPreview = useCallback(async () => {
    const d = drawing.current;
    clearTimeout(d.timer);
    const job = d.job;
    d.job = null;
    if (!job) { await d.busy; return; }
    d.busy = (async () => {
    try {
      const blob = await drawPreview({ elements: job.elements, files: job.files, theme: job.appState.theme, titleOf: (sid) => live.index.byId.get(sid)?.title });
      if (blob) await fetch(`${api}/preview`, { method: 'PUT', headers: { 'Content-Type': blob.type }, body: blob });
    } catch (e) { console.warn('Preview not updated', e); } // cosmetic: never in the way of saving
    })();
    await d.busy;
  }, []);
  const queuePreview = useCallback((job, ms = 1500) => {
    drawing.current.job = job;
    clearTimeout(drawing.current.timer);
    drawing.current.timer = setTimeout(sendPreview, ms);
  }, [sendPreview]);

  saver.current ||= createSaver({
    onSaved: queuePreview,
    rev: data.board?.rev ?? 0,
    savedFiles: new Set(data.files.map((f) => f.id)),
    onStatus: (kind, message) => setStatus({ kind, message }),
  });

  const initialData = useMemo(() => ({
    elements: data.board?.elements || [],
    appState: { theme: lastTheme(), currentItemRoughness: 0, currentItemFontFamily: 6, ...data.board?.appState, placedSessions: undefined, collaborators: undefined, viewBackgroundColor: 'transparent' }, // the dots behind show through
    files,
    scrollToContent: !data.board?.appState?.zoom,
  }), []);

  const onChange = useCallback((elements, appState, sceneFiles) => {
    if (canvas.current) placeDots(canvas.current, appState.scrollX * appState.zoom.value, appState.scrollY * appState.zoom.value, appState.zoom.value);
    if (appState.isLoading) return;
    const shown = elements.filter((e) => !e.isDeleted);
    setCount(shown.filter(isOwn).length);
    const ids = shown.map((e) => e.customData?.session).filter(Boolean);
    setOnBoard((prev) => (prev.size === ids.length && ids.every((i) => prev.has(i)) ? prev : new Set(ids)));
    const sel = shown.filter((e) => appState.selectedElementIds[e.id]);
    setCardSelected(sel.length > 0 && sel.every((e) => e.customData?.session));
    setReady(true);
    setTheme(appState.theme);
    savePref('boardTheme', appState.theme);
    // Pictures are ready to save only once their data has loaded.
    const ready = shown.filter((e) => e.type === 'image' && e.fileId && sceneFiles[e.fileId]).length;
    const print = `${getSceneVersion(elements)}:${shown.length}:${ready}:${appState.theme}:${appState.gridModeEnabled}`;
    if (last.current === null) { last.current = print; return; }
    if (print === last.current) return;
    last.current = print;
    saver.current.queue({ elements: shown, files: sceneFiles, appState: { ...Object.fromEntries(KEEP_STATE.map((k) => [k, appState[k]])), placedSessions: [...placed.current] } });
  }, []);

  useEffect(() => {
    const hide = () => { if (document.visibilityState === 'hidden') saver.current.flush(); };
    const leave = (e) => { if (saver.current.dirty()) { saver.current.flush(); e.preventDefault(); } };
    document.addEventListener('visibilitychange', hide);
    addEventListener('beforeunload', leave);
    return () => { document.removeEventListener('visibilitychange', hide); removeEventListener('beforeunload', leave); };
  }, []);

  /** Middle of the visible board, or the nearest free space to the right of what is already there. */
  const freeSpot = useCallback((w, h) => {
    const s = ex.getAppState();
    const c = viewportCoordsToSceneCoords({ clientX: s.offsetLeft + s.width / 2, clientY: s.offsetTop + s.height / 2 }, s);
    return clearSpot(ex.getSceneElements(), c.x - w / 2, c.y - h / 2, w, h);
  }, [ex]);

  const place = useCallback((skeletons) => {
    const added = restoreElements(skeletons, null); // fills in every property a shape needs
    ex.updateScene({
      elements: [...ex.getSceneElementsIncludingDeleted(), ...added],
      appState: { selectedElementIds: Object.fromEntries(added.filter((e) => !e.containerId).map((e) => [e.id, true])) },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    ex.setActiveTool({ type: 'selection' });
    // Follow the new item if it landed off screen.
    const st = ex.getAppState();
    const z = st.zoom.value;
    const off = added.some((e) => (e.x + st.scrollX) * z < 0 || (e.x + e.width + st.scrollX) * z > st.width || (e.y + st.scrollY) * z < 0 || (e.y + e.height + st.scrollY) * z > st.height);
    if (off) ex.scrollToContent(added, { animate: true, duration: 250, fitToViewport: false });
  }, [ex]);

  // ---------- sessions ----------

  const project = useLive(live);

  /** Put sessions the board doesn't have yet on it. Not undoable: Cmd+Z should undo ideas, not this. */
  const addSessions = useCallback((sessions, ids) => {
    const scene = ex.getSceneElements();
    const plan = planSessions(sessions, scene, [...placed.current].filter((x) => !ids?.has(x))).filter((c) => !ids || ids.has(c.id));
    if (!plan.length) return false;
    const first = !scene.some((e) => e.customData?.session);
    for (const c of plan) placed.current.add(c.id);
    ex.updateScene({ elements: buildCards(plan, ex.getSceneElementsIncludingDeleted()), captureUpdate: CaptureUpdateAction.NEVER });
    if (first && !ids) ex.scrollToContent(undefined, { fitToViewport: true, viewportZoomFactor: 0.8, maxZoom: 1 });
    return true;
  }, [ex]);

  useEffect(() => {
    if (!ex || !ready || !project) return undefined;
    let timer;
    const sync = () => {
      const st = ex.getAppState();
      // Never change the board under the user's hands.
      if (st.editingTextElement || st.newElement || st.selectedElementsAreBeingDragged || st.isResizing) timer = setTimeout(sync, 1000);
      else addSessions(project.sessions);
    };
    sync();
    return () => clearTimeout(timer);
  }, [ex, ready, project, addSessions]);

  const panel = useRef(null);
  const toggleTodos = () => {
    live.todoPanel ||= new TodoPanel({ fixed: id, getProjects: () => [live.project] });
    if (live.todoPanel.isOpen) { live.todoPanel.close(); return; }
    panel.current?.close();
    live.todoPanel.setTasks(live.todos);
    live.todoPanel.open();
  };

  const openChat = useCallback((sid) => {
    const info = live.index.byId.get(sid);
    if (!info) return;
    live.todoPanel?.close();
    if (!panel.current) {
      const root = panelElement();
      document.body.append(root);
      panel.current = live.panel = new ChatPanel(root, {
        ws: live.ws,
        findSubagentByToolUse: (t) => live.index.byToolUse.get(t) || null,
        onNavigate: (x) => openChat(x),
        onClose: () => {},
      });
      void root.offsetWidth; // so it slides in the first time too
    }
    panel.current.open(info);
  }, []);

  /** Bring a session's card into view (putting it back first if it was removed), and open its chat. */
  const showSession = useCallback((sid) => {
    const find = () => ex.getSceneElements().find((e) => e.customData?.session === sid);
    if (!find()) addSessions(live.project.sessions, new Set([sid]));
    const card = find();
    if (card) {
      const st = ex.getAppState();
      const zoom = Math.max(0.6, Math.min(1, st.zoom.value));
      const room = Math.max(300, st.width - 540); // the chat covers the right side
      ex.updateScene({ appState: {
        zoom: { value: zoom }, scrollX: room / 2 / zoom - (card.x + card.width / 2), scrollY: st.height / 2 / zoom - (card.y + card.height / 2),
        selectedElementIds: { [card.id]: true },
      } });
    }
    openChat(sid);
  }, [ex, addSessions, openChat]);

  // A click on a card opens its chat; dragging moves it.
  useEffect(() => ex?.onPointerUp((tool, down, event) => {
    const sid = down.hit.element?.customData?.session;
    if (sid && tool.type === 'selection' && event.button === 0 && !event.shiftKey && !down.drag.hasOccurred && !down.resize.isResizing) openChat(sid);
  }), [ex, openChat]);

  const asked = useRef(params.get('session'));
  useEffect(() => {
    if (!asked.current || !onBoard.size || !project) return;
    const sid = asked.current;
    asked.current = null;
    if (project.sessions.some((x) => x.id === sid)) showSession(sid);
  }, [onBoard, project, showSession]);

  useEffect(() => {
    const esc = (e) => { if (e.key === 'Escape' && panel.current?.isOpen && !e.target.closest('input, textarea')) panel.current.close();
      if (e.key === 'Escape') live.todoPanel?.close(); };
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, []);

  // Boards from before previews existed get theirs the first time they are opened.
  useEffect(() => {
    if (!ex || !project || data.board?.preview || !onBoard.size) return;
    if (!drawing.current.job) queuePreview({ elements: ex.getSceneElements(), files: ex.getFiles(), appState: ex.getAppState() });
  }, [ex, project, onBoard, queuePreview]);

  const toMap = async (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    await saver.current.settle(2000);
    await Promise.race([sendPreview(), new Promise((r) => setTimeout(r, 1500))]);
    location.href = '/';
  };

  const addNote = (color) => {
    place([{
      type: 'rectangle', ...freeSpot(200, 200), width: 200, height: 200, backgroundColor: color, fillStyle: 'solid',
      strokeColor: 'transparent', strokeWidth: 1, roughness: 0, roundness: { type: 3, value: 8 },
    }]);
    // Enter on a selected shape starts typing inside it.
    requestAnimationFrame(() => {
      const box = document.querySelector('.excalidraw');
      box?.focus();
      setTimeout(() => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })), 30);
    });
  };

  const addLinks = useCallback((links) => {
    const good = links.map((l) => [l, resolveEmbed(l, location.host)]).filter(([, e]) => e);
    if (!good.length) { ex.setToast({ message: 'That link can’t be placed on a board' }); return; }
    const spot = freeSpot(good.reduce((sum, [, e]) => sum + e.w + 24, -24), Math.max(...good.map(([, e]) => e.h)));
    let { x } = spot;
    place(good.map(([link, e]) => {
      const el = { type: 'embeddable', x, y: spot.y, width: e.w, height: e.h, link, strokeColor: 'transparent', backgroundColor: 'transparent', roundness: { type: 3, value: 12 } };
      x += e.w + 24;
      return el;
    }));
  }, [ex, freeSpot, place]);

  const onPaste = useCallback((clip) => {
    const links = linksOnly(clip.text);
    if (!links) return true;
    addLinks(links);
    return false;
  }, [addLinks]);

  return (
    <>
      <header className="bbar">
        <a className="back" href="/" onClick={toMap}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3 5 8l5 5" /></svg>Map
        </a>
        <h1 dir="auto" title={data.project.path}>{data.project.name}</h1>
        <span className={`bstatus b-${status.kind}`} role="status" title={status.message || ''}>
          {status.kind === 'error' ? `Not saved, retrying: ${status.message}` : STATUS[status.kind]}
          {status.kind === 'conflict' && <button className="blink" onClick={() => location.reload()}>Load the newer version</button>}
        </span>
        <div className="bspace" />
        {project && live.index.byId.has(live.boss) && (
          <button className={`boss-btn s-${live.index.byId.get(live.boss).status}`} title="The chat that runs all your projects" onClick={() => (panel.current?.cur?.id === live.boss ? panel.current.close() : openChat(live.boss))}><i className="dot" />Boss</button>
        )}
        <button className="bbtn" disabled={!project} onClick={toggleTodos}>To-do <span className="td-count">{todayList(live.todos, undefined, id).open.length || ''}</span></button>
        <div className="linkwrap">
          <button className="bbtn" disabled={!ex} aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}>Sessions{project ? ` ${project.sessions.length}` : ''}</button>
          {menuOpen && <SessionsMenu live={live} onBoard={onBoard} onPick={(sid) => { setMenuOpen(false); showSession(sid); }} />}
        </div>
        <div className="notes" role="group" aria-label="Add a note">
          <span>Note</span>
          {NOTES.map(([name, color]) => (
            <button key={name} style={{ background: color }} title={`Add a ${name.toLowerCase()} note`} aria-label={`Add a ${name.toLowerCase()} note`} disabled={!ex} onClick={() => addNote(color)} />
          ))}
        </div>
        <button className="bbtn" disabled={!ex || !(count || onBoard.size)} title="See the whole board" onClick={() => { ex.updateScene({ appState: { selectedElementIds: {} } }); ex.scrollToContent(undefined, { fitToViewport: true, viewportZoomFactor: 0.85, maxZoom: 1, animate: true, duration: 250 }); }}>Fit</button>
        <button className="bbtn" disabled={!ex} onClick={() => ex.setActiveTool({ type: 'image', insertOnCanvasDirectly: true })}>Picture</button>
        <div className="linkwrap">
          <button className="bbtn" disabled={!ex} aria-expanded={linkOpen} onClick={() => setLinkOpen((v) => !v)}>Link or embed</button>
          {linkOpen && (
            <form className="linkform" onSubmit={(e) => {
              e.preventDefault();
              const raw = new FormData(e.currentTarget).get('link').trim();
              const links = linksOnly(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
              if (!links) { e.currentTarget.elements.link.setCustomValidity('Paste a full link, like https://youtu.be/…'); e.currentTarget.reportValidity(); return; }
              setLinkOpen(false);
              addLinks(links);
            }}>
              <input name="link" autoFocus placeholder="Paste a link" autoComplete="off" onInput={(e) => e.currentTarget.setCustomValidity('')} onKeyDown={(e) => { if (e.key === 'Escape') setLinkOpen(false); }} />
              <button className="bbtn primary">Add</button>
              <p>Plays or previews on the board: YouTube, TikTok, Instagram, Pinterest, X, Vimeo, Spotify, Figma, Google Docs and Loom. Other sites become a link card.</p>
            </form>
          )}
        </div>
      </header>
      <div ref={canvas} className={`canvas on-${theme}${cardSelected ? ' card-selected' : ''}`} onPointerDownCapture={() => { setMenuOpen(false); setLinkOpen(false); }}>
        <Excalidraw
          excalidrawAPI={setEx} initialData={initialData} onChange={onChange} onPaste={onPaste} name={data.project.name}
          validateEmbeddable={(link) => !!sessionFromLink(link) || !!resolveEmbed(link, location.host)}
          renderEmbeddable={(el) => {
            const sid = sessionFromLink(el.link);
            return sid ? <SessionCard live={live} id={sid} /> : <Embed link={el.link} />;
          }}
          onLinkOpen={(el, event) => {
            const sid = sessionFromLink(el.link);
            if (sid) { event.preventDefault(); openChat(sid); }
          }}
          UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false } }}
          autoFocus
        >
          <MainMenu>
            <MainMenu.DefaultItems.SaveAsImage />
            <MainMenu.DefaultItems.Export />
            <MainMenu.DefaultItems.SearchMenu />
            <MainMenu.DefaultItems.Help />
            <MainMenu.DefaultItems.ClearCanvas />
            <MainMenu.Separator />
            <MainMenu.DefaultItems.ToggleTheme />
          </MainMenu>
        </Excalidraw>
        {count === 0 && <div className="bempty"><b>Add your ideas</b><span>Drop in pictures, paste a link, or add a note from the top bar.</span></div>}
      </div>
    </>
  );
}

function Message({ title, text }) {
  return <div className="bmsg"><h1>{title}</h1><p>{text}</p><a className="bbtn" href="/">Back to the map</a></div>;
}

/** If the editor ever crashes, say so and offer a way back instead of leaving a blank page. */
class Guard extends React.Component {
  state = { error: null };
  static getDerivedStateFromError(error) { return { error }; }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="bmsg">
        <h1>The board ran into a problem</h1>
        <p>Everything up to your last save is safe on disk. ({String(this.state.error.message)})</p>
        <button className="bbtn primary" onClick={() => location.reload()}>Reload the board</button>
      </div>
    );
  }
}

async function toDataURL(blob) {
  return new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(blob); });
}

async function start() {
  const root = createRoot(document.getElementById('app'));
  try {
    adoptPrefs(await (await fetch('/api/prefs')).json().catch(() => ({})));
    const res = await fetch(api, { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok) { root.render(<Message title="This board can’t be opened" text={data.error} />); return; }
    document.title = `${data.project.name} board · Orbit`;
    const wanted = new Set((data.board?.elements || []).map((e) => e.fileId).filter(Boolean));
    const files = {};
    await Promise.all(data.files.filter((f) => wanted.has(f.id)).map(async (f) => {
      const r = await fetch(`${api}/files/${encodeURIComponent(f.id)}`);
      if (r.ok) files[f.id] = { id: f.id, mimeType: f.mimeType, dataURL: await toDataURL(await r.blob()), created: Date.now() };
    }));
    live.ws.connect();
    root.render(<Guard><Board data={data} files={files} /></Guard>);
  } catch (e) {
    root.render(<Message title="Orbit isn’t answering" text={`Check that it is running, then reload this page. (${e.message})`} />);
  }
}
start();
