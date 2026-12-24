// Draws a small picture of the board for its card on the map.
import { convertToExcalidrawElements, exportToBlob } from '@excalidraw/excalidraw';
import { resolveEmbed } from './embeds.js';
import { sessionFromLink } from './layout.js';

const short = (s, n) => ([...s].length > n ? `${[...s].slice(0, n - 1).join('')}…` : s);

/**
 * Embeds and session cards live outside the drawing, so the export can't see them. Swap each for a plain
 * block with its name. Dark mode inverts the drawing, hence the light fill there.
 */
function standIns(elements, theme, titleOf) {
  const dark = theme === 'dark';
  const blocks = elements.filter((e) => e.type === 'embeddable').map((e) => {
    const sid = sessionFromLink(e.link);
    const label = sid ? titleOf(sid) || 'Session' : resolveEmbed(e.link)?.site || 'Link';
    return {
      type: 'rectangle', x: e.x, y: e.y, width: e.width, height: e.height, angle: 0, roughness: 0, fillStyle: 'solid', strokeWidth: 2,
      roundness: { type: 3, value: 12 }, strokeColor: sid ? '#adb5bd' : '#e8590c', backgroundColor: sid ? (dark ? '#e9ecef' : '#343a40') : '#ffd8a8',
      label: { text: short(label, sid ? 26 : 18), fontSize: sid ? 26 : 34, fontFamily: 6, strokeColor: sid && !dark ? '#ffffff' : '#1e1e1e' },
    };
  });
  return [...elements.filter((e) => e.type !== 'embeddable'), ...convertToExcalidrawElements(blocks)];
}

export async function drawPreview({ elements, files, theme, titleOf }) {
  const live = elements.filter((e) => !e.isDeleted);
  if (!live.length) return null;
  return exportToBlob({
    elements: standIns(live, theme, titleOf), files, mimeType: 'image/webp', quality: 0.85, exportPadding: 24, maxWidthOrHeight: 720,
    appState: { exportBackground: false, exportWithDarkMode: theme === 'dark', viewBackgroundColor: 'transparent' },
  });
}
