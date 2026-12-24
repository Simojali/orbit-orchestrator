// Bundles the board page (React + Excalidraw) into web/board/dist. Runs before `npm start`.
import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const live = path.join(root, 'web', 'board', 'dist');
const outdir = `${live}.new`; // swapped in only if the build succeeds
await fs.rm(outdir, { recursive: true, force: true });
await build({
  entryPoints: [path.join(root, 'board', 'main.jsx')],
  outdir, bundle: true, splitting: true, format: 'esm', minify: true, target: 'es2022',
  jsx: 'automatic', conditions: ['production'], define: { 'process.env.NODE_ENV': '"production"', 'process.env.IS_PREACT': '"false"' },
  loader: { '.woff2': 'file' }, logLevel: 'warning',
});
await fs.rm(live, { recursive: true, force: true });
await fs.rename(outdir, live);
console.log('Board page built');
