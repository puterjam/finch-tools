/**
 * Renders icon.png (300×300) from the same Lucide `table` geometry the panel
 * uses, so the Toolcase card and the in-app icons stay one shape.
 *
 * Run with: node tools/make-icon.mjs
 */
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Lucide `table` (24×24 viewBox): a 2px-stroke rounded frame plus three rules.
const glyph = `
<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 300 300">
  <rect width="300" height="300" rx="60" fill="#ffffff"/>
  <g transform="translate(78 78) scale(6)" fill="none" stroke="#1c1c1f" stroke-width="1.7"
     stroke-linecap="round" stroke-linejoin="round">
    <rect width="18" height="18" x="3" y="3" rx="2"/>
    <path d="M3 9h18"/>
    <path d="M3 15h18"/>
    <path d="M12 3v18"/>
  </g>
</svg>`;

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 300, height: 300 }, deviceScaleFactor: 1 });
await page.setContent(`<!doctype html><html><body style="margin:0">${glyph}</body></html>`);
await page.screenshot({ path: join(root, 'icon.png'), omitBackground: false });
await browser.close();
console.log('icon.png written (300×300)');
void writeFile;
