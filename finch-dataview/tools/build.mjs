/**
 * Build: backend bundle (node/ESM), panel bundle (browser, React + @finchtoys/ui
 * inlined once), and the static files the host serves.
 *
 * React is bundled here rather than fetched at runtime: the panel webview has
 * no module loader of its own, and shipping exactly one copy is what keeps
 * hooks working when a component from the UI library and one of ours render in
 * the same tree.
 */
import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');

await mkdir(dist, { recursive: true });

await build({
  entryPoints: [join(root, 'src/index.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: join(dist, 'index.js'),
});

await build({
  entryPoints: [join(root, 'src/panel.tsx')],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'chrome120',
  jsx: 'automatic',
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  outfile: join(dist, 'panel.js'),
});

for (const file of ['panel.html', 'panel.css']) {
  await copyFile(join(root, 'src', file), join(dist, file));
}

// The UI library's prebuilt stylesheet: components and layout utilities in one
// file, all driven by the host's --finch-* tokens.
await copyFile(join(root, 'node_modules/@finchtoys/ui/dist/style.css'), join(dist, 'ui.css'));

console.log('built dist/index.js, dist/panel.js, dist/{panel.html,panel.css,ui.css}');
