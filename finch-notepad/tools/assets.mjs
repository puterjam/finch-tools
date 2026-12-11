// Copies the page shell and its bundled webfont into dist. esbuild writes the
// JS bundles; everything else the webview loads (html, css, fonts) is copied
// here so `dist/` alone is a complete, publishable page.
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');

mkdirSync(dist, { recursive: true });
for (const file of ['notepad.html', 'notepad.css']) {
  copyFileSync(join(root, 'src', file), join(dist, file));
}

// Inter is only the Latin face; CJK still falls back to the system font.
const fonts = join(root, 'assets', 'fonts');
mkdirSync(join(dist, 'fonts'), { recursive: true });
for (const file of readdirSync(fonts)) copyFileSync(join(fonts, file), join(dist, 'fonts', file));
