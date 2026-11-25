/**
 * Browser-level UI regression for finch-dataview.
 *
 * The page is loaded in real Chromium from `dist/` over HTTP, with a bridge
 * that forwards every `finch.postMessage` into the REAL backend handler (the
 * same `handlePanelMessage` that runs inside Finch). So "the UI wrote a record"
 * is checked by reading the Markdown file off disk, not by trusting a stub.
 *
 * Covered here (design doc §10 items 4–6):
 *   · list → table → record, edit and save, file stays valid Markdown
 *   · AI writes reaching an open panel: row updates in place, scroll kept
 *   · concurrent edit: conflict banner, draft preserved, both resolutions
 *   · light/dark: every surface follows, no white board left behind
 *
 * Run with: npm run ui-smoke   (builds first, then runs this)
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

import { __test__ } from '../dist/index.js';
import { makeHost, sleep } from './fake-host.mjs';

const { parseFrontmatter, parseInlineFields } = __test__;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
function check(label, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok || !detail ? '' : ` — ${detail}`}`);
}

// ── Seed data through the real tool ─────────────────────────────────────────

const host = makeHost();
const seed = await host.run({
  action: 'create',
  table: 'apps',
  name: 'Mini apps',
  description: 'Acceptance fixtures',
  columns: [
    { key: 'title', label: 'Title', type: 'text', required: true },
    { key: 'status', label: 'Status', type: 'select', options: ['Draft', 'Published', 'Archived'] },
    { key: 'version', label: 'Version', type: 'text' },
    { key: 'stars', label: 'Stars', type: 'number' },
  ],
  views: [
    { id: 'published', name: 'Published', filter: { status: 'Published' }, sort: [{ key: 'title', dir: 'asc' }] },
  ],
});
if (seed.isError) throw new Error(host.text(seed));

const TOTAL = 40;
for (let i = 0; i < TOTAL; i += 1) {
  const result = await host.run({
    action: 'upsert',
    table: 'apps',
    record: `record-${String(i).padStart(2, '0')}`,
    fields: {
      title: `Record ${i}`,
      status: i % 3 === 0 ? 'Published' : i % 3 === 1 ? 'Draft' : 'Archived',
      version: `0.1.${i}`,
      stars: i,
    },
    body: `Notes for record ${i}.\n\nnotes:: seeded inline value`,
  });
  if (result.isError) throw new Error(host.text(result));
}

// ── Static server + browser with a forwarding bridge ────────────────────────

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname.includes('..')) {
    res.writeHead(403).end();
    return;
  }
  try {
    const body = await readFile(join(root, 'dist', pathname === '/' ? 'panel.html' : pathname));
    res.setHeader('Content-Type', MIME[extname(pathname)] || 'text/html');
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.message));
page.on('console', (message) => {
  if (message.type() === 'error') pageErrors.push(message.text());
});

// The page talks to the fake panel; the fake panel is the real backend.
const panel = host.openPanel('appView');
let forwarded = 0;

async function flush() {
  const messages = panel.messages.slice(forwarded);
  forwarded = panel.messages.length;
  for (const message of messages) {
    await page.evaluate((payload) => window.__emit(payload), message);
  }
  await sleep(30);
}

await page.exposeFunction('__hostCall', async (json) => {
  const message = JSON.parse(json);
  const reply = await panel.send(message);
  return reply ?? null;
});

await page.addInitScript(() => {
  const listeners = [];
  window.finch = {
    onMessage(listener) {
      listeners.push(listener);
      return () => {};
    },
    postMessage(message) {
      window.__hostCall(JSON.stringify(message))
        .then((reply) => {
          if (reply) listeners.forEach((listener) => listener(reply));
        })
        .catch(() => {});
    },
    panel: {
      setTitle() {},
      setIcon() {},
      updateToolbarItem() { return Promise.resolve(); },
      setToolbar() { return Promise.resolve(); }
    }
  };
  window.__emit = (message) => listeners.forEach((listener) => listener(message));
  window.__rows = () => [...document.querySelectorAll('#recordsBody tr')];
});

await page.goto(`${origin}/panel.html`);
await page.waitForSelector('.doc-card', { timeout: 5000 });
await flush();

// ── 1. Level 1: table list ──────────────────────────────────────────────────

console.log('\n# level 1 — table list');
{
  const cards = await page.locator('.doc-card').count();
  check('home lists the table', cards === 1, String(cards));
  const title = await page.locator('.doc-title').first().textContent();
  check('card shows the table name', title === 'Mini apps', String(title));
  const foot = await page.locator('.doc-card .doc-foot').first().textContent();
  check('card shows record and column counts', foot.includes('40 records') && foot.includes('4 columns'), foot);
  const rootPath = await page.locator('#rootPath').textContent();
  check('the tables folder is visible', rootPath.includes('tables'), String(rootPath));
  check('appView header is shown', await page.locator('#appHeader').isVisible());
}

// ── 2. Level 2: table ───────────────────────────────────────────────────────

console.log('\n# level 2 — table');
await page.locator('.doc-card').first().click();
await page.waitForSelector('#recordsBody tr');
{
  const rows = await page.locator('#recordsBody tr').count();
  check('table lists every record', rows === TOTAL, String(rows));
  const headers = await page.locator('#recordsHead th').allTextContents();
  check('header follows the schema', headers.length === 5 && headers[1].includes('Title'), headers.join('|'));
  const name = await page.locator('#tableName').textContent();
  check('table title rendered', name === 'Mini apps', String(name));

  await page.fill('#searchInput', 'Record 3');
  const visible = await page.locator('#recordsBody tr:visible').count();
  check('search narrows the rows', visible > 0 && visible < TOTAL, String(visible));
  await page.fill('#searchInput', '');
  const restored = await page.locator('#recordsBody tr:visible').count();
  check('clearing search restores the rows', restored === TOTAL, String(restored));

  await page.selectOption('#viewSelect', 'published');
  await sleep(80);
  const published = await page.locator('#recordsBody tr:visible').count();
  check('saved view filters the table', published === Math.ceil(TOTAL / 3), String(published));
  const tags = await page.locator('#recordsBody tr:visible .cell-tag').allTextContents();
  check('filtered rows all match the view', tags.every((tag) => tag === 'Published'), [...new Set(tags)].join(','));
  await page.selectOption('#viewSelect', '');
  await sleep(80);

  // Column visibility is a panel-only concern and must survive a reload of rows.
  await page.click('#columnsBtn');
  await page.locator('#columnsMenu .menu-row input').nth(2).uncheck();
  await sleep(60);
  const afterHide = await page.locator('#recordsHead th').count();
  check('hiding a column removes its header', afterHide === 4, String(afterHide));
  await page.locator('#columnsMenu .menu-row input').nth(2).check();
  await sleep(60);
}

// ── 3. Level 3: record create / edit ────────────────────────────────────────

console.log('\n# level 3 — record');
await page.click('#newRecord');
await page.waitForSelector('#recordForm input');
{
  await page.fill('#recordForm input[data-key="title"]', 'Written by the panel');
  await page.selectOption('#recordForm select[data-key="status"]', 'Draft');
  await page.fill('#recordForm input[data-key="version"]', '1.0.0');
  await page.fill('#recordForm input[data-key="stars"]', '12');
  await page.fill('#bodyEditor', 'Body written in the panel.\n\nnotes:: panel inline');
  await page.click('#recordSave');
  await sleep(120);

  const created = join(host.tablesRoot, 'apps', 'written-by-the-panel.md');
  check('new record is written to disk', existsSync(created));
  const parsed = parseFrontmatter(readFileSync(created, 'utf-8'));
  check('saved file is valid Markdown frontmatter', parsed.hasFrontmatter && parsed.data.title === 'Written by the panel', JSON.stringify(parsed.data));
  check('field types survive the round trip', parsed.data.stars === 12 && parsed.data.status === 'Draft', JSON.stringify(parsed.data));
  check('body is kept', parsed.body.includes('Body written in the panel.'), parsed.body);
  check('inline field is present in the body', parseInlineFields(parsed.body)[0]?.key === 'notes');

  const inlineKeys = await page.locator('#inlineList .inline-key').allTextContents();
  check('inline fields render read-only in the panel', inlineKeys.includes('notes'), inlineKeys.join(','));
  const inlineInputs = await page.locator('#inlineList input').count();
  check('inline fields are not editable in v0.1.0', inlineInputs === 0, String(inlineInputs));
  const toast = await page.locator('#toast').textContent();
  check('saving reports success', toast.includes('Saved'), String(toast));
}

// Back to the table: the new record must be there without a manual refresh.
await page.click('#recordBack');
await page.waitForSelector('#recordsBody tr');
{
  const rows = await page.locator('#recordsBody tr').count();
  check('the list shows the new record', rows === TOTAL + 1, String(rows));
}

// ── 4. AI updates a record while the table is open ──────────────────────────

console.log('\n# live update + scroll');
await page.evaluate(() => { document.getElementById('tableScroll').scrollTop = 300; });
const scrollBefore = await page.evaluate(() => document.getElementById('tableScroll').scrollTop);
await host.run({ action: 'upsert', table: 'apps', record: 'record-20', fields: { title: 'Renamed by AI' } });
await flush();
{
  const scrollAfter = await page.evaluate(() => document.getElementById('tableScroll').scrollTop);
  check('the AI change reaches the open table', (await page.locator('tr[data-id="record-20"] td').nth(1).textContent()) === 'Renamed by AI');
  check('the scroll position is preserved', scrollAfter === scrollBefore && scrollBefore > 0, `${scrollBefore} → ${scrollAfter}`);
  const rows = await page.locator('#recordsBody tr').count();
  check('an in-place update does not rebuild the table', rows === TOTAL + 1, String(rows));
}

// ── 5. Conflict: user draft vs AI write ─────────────────────────────────────

console.log('\n# conflict');
await page.locator('tr[data-id="record-05"]').click();
await page.waitForSelector('#bodyEditor');
{
  await page.fill('#bodyEditor', 'My local draft that must not be lost.');
  await host.run({ action: 'upsert', table: 'apps', record: 'record-05', fields: { status: 'Archived' }, body: 'The AI rewrote this body.' });
  await flush();

  check('a conflict banner appears instead of clobbering the draft', await page.locator('#conflictBanner').isVisible());
  const draft = await page.locator('#bodyEditor').inputValue();
  check('the user draft is still in the editor', draft.includes('My local draft'), draft);
  const diskBefore = readFileSync(join(host.tablesRoot, 'apps/record-05.md'), 'utf-8');
  check('the file still holds the AI version until the user chooses', diskBefore.includes('The AI rewrote this body.'), diskBefore.slice(0, 120));

  await page.click('#conflictDiff');
  const diff = await page.locator('#conflictDiffView').textContent();
  check('the diff view explains the difference', diff.includes('+') || diff.includes('-'), diff.slice(0, 120));

  await page.click('#conflictMine');
  await sleep(150);
  const diskAfter = readFileSync(join(host.tablesRoot, 'apps/record-05.md'), 'utf-8');
  check('"keep mine" writes the draft', diskAfter.includes('My local draft that must not be lost.'), diskAfter.slice(0, 120));
  check('the banner is dismissed after saving', !(await page.locator('#conflictBanner').isVisible()));
}

// The other resolution: take the AI version and drop the draft.
await page.click('#recordBack');
await page.waitForSelector('#recordsBody tr');
await page.locator('tr[data-id="record-07"]').click();
await page.waitForSelector('#bodyEditor');
{
  await page.fill('#bodyEditor', 'draft to be discarded');
  await host.run({ action: 'upsert', table: 'apps', record: 'record-07', body: 'AI version wins.' });
  await flush();
  await page.click('#conflictTheirs');
  await sleep(80);
  const body = await page.locator('#bodyEditor').inputValue();
  check('"use the AI version" replaces the draft', body.includes('AI version wins.'), body);
  check('the banner disappears after choosing', !(await page.locator('#conflictBanner').isVisible()));
}

// ── 6. Delete goes to .trash ────────────────────────────────────────────────

console.log('\n# delete');
await page.click('#recordDelete');
await page.waitForSelector('#modal[open]');
{
  const title = await page.locator('#modalTitle').textContent();
  check('delete asks for confirmation', title.toLowerCase().includes('trash'), title);
  await page.click('#modalSubmit');
  await sleep(150);
  check('the record file left the table folder', !existsSync(join(host.tablesRoot, 'apps/record-07.md')));
  const trash = readdirSync(join(host.tablesRoot, '.trash/apps'));
  check('the record is recoverable from .trash', trash.some((name) => name.startsWith('record-07')), trash.join(','));
  check('the table view is shown again', await page.locator('#tableView').isVisible());
}

// ── 6b. Leaving a dirty record asks first ───────────────────────────────────

console.log('\n# unsaved draft guard');
await page.locator('tr[data-id="record-20"]').click();
await page.waitForSelector('#bodyEditor');
{
  await page.fill('#bodyEditor', 'unsaved draft that must not vanish silently');
  await page.click('#recordBack');
  await page.waitForSelector('#modal[open]');
  check('leaving a dirty record asks first', (await page.locator('#modalTitle').textContent()).toLowerCase().includes('change'));
  check('the editor and the draft are still there', await page.locator('#bodyEditor').isVisible() && (await page.locator('#bodyEditor').inputValue()).includes('unsaved draft'));
  await page.click('#modalCancel');
  await sleep(60);
  check('cancelling keeps the draft', (await page.locator('#bodyEditor').inputValue()).includes('unsaved draft'));

  await page.click('#recordBack');
  await page.waitForSelector('#modal[open]');
  await page.click('#modalSubmit');
  await sleep(120);
  check('discarding leaves the record view', await page.locator('#tableView').isVisible());
  check('the discarded draft never reached disk', !readFileSync(join(host.tablesRoot, 'apps/record-20.md'), 'utf-8').includes('unsaved draft'));
}

// ── 7. Import / export through the panel ────────────────────────────────────

console.log('\n# csv');
{
  await page.click('#columnsBtn');
  await page.evaluate(() => {
    const message = { type: 'finch:menu', itemId: 'import' };
    window.__emit(message);
  });
  await page.waitForSelector('#modal[open]');
  await page.fill('#modal-csv', 'id,title,status,version,stars\ncsv-row,CSV Imported,Draft,0.0.1,1');
  await page.click('#modalSubmit');
  await sleep(200);
  check('CSV import creates a record file', existsSync(join(host.tablesRoot, 'apps/csv-row.md')));
  const imported = parseFrontmatter(readFileSync(join(host.tablesRoot, 'apps/csv-row.md'), 'utf-8'));
  check('imported frontmatter is typed', imported.data.title === 'CSV Imported' && imported.data.stars === 1, JSON.stringify(imported.data));

  await page.evaluate(() => window.__emit({ type: 'finch:menu', itemId: 'export' }));
  await page.waitForSelector('#modal[open]');
  const csv = await page.locator('#modal-csv').inputValue();
  check('export produces a CSV header', csv.startsWith('id,title'), csv.slice(0, 40));
  check('export contains the imported row', csv.includes('CSV Imported'), csv.slice(0, 80));
  await page.click('#modalCancel');
}

// ── 8. Theme: host tokens and the dark fallback ─────────────────────────────

console.log('\n# theme');
{
  const applyTokens = async (tokens) => {
    await page.evaluate((values) => {
      const style = document.getElementById('test-tokens') || document.createElement('style');
      style.id = 'test-tokens';
      style.textContent = ':root{' + Object.entries(values).map(([key, value]) => `${key}:${value}`).join(';') + '}';
      document.head.appendChild(style);
    }, tokens);
    await sleep(30);
  };
  const background = (selector) => page.evaluate((sel) => getComputedStyle(document.querySelector(sel)).backgroundColor, selector);

  await page.evaluate(() => window.__emit({ type: 'finch:menu', itemId: 'back' }));
  await sleep(60);
  await page.evaluate(() => window.__emit({ type: 'finch:menu', itemId: 'back' }));

  await applyTokens({ '--finch-bg-root': '#f7f7f9', '--finch-bg-main': '#ffffff', '--finch-bg-elevated': '#f0f1f4', '--finch-text-primary': '#1c1c1f' });
  const lightRoot = await background('#app');
  check('light tokens drive the surface', lightRoot === 'rgb(247, 247, 249)', lightRoot);

  await applyTokens({ '--finch-bg-root': '#16171a', '--finch-bg-main': '#1b1c20', '--finch-bg-elevated': '#26272c', '--finch-text-primary': '#f2f2f4' });
  const darkRoot = await background('#app');
  check('dark tokens drive the surface', darkRoot === 'rgb(22, 23, 26)', darkRoot);

  const surfaces = await page.evaluate(() => {
    const parse = (value) => {
      const match = /rgba?\(([^)]+)\)/.exec(value);
      if (!match) return null;
      const parts = match[1].split(',').map((part) => Number(part.trim()));
      return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
    };
    const selectors = ['#app', '.app-header', '.home-head', '.doc-card', '.home-grid', '#tableView', '#recordsHead th', '#recordsBody td', '.control', '.btn-primary'];
    const white = [];
    for (const selector of selectors) {
      const node = document.querySelector(selector);
      if (!node) continue;
      const color = parse(getComputedStyle(node).backgroundColor);
      if (color && color.a > 0.5 && color.r > 240 && color.g > 240 && color.b > 240) white.push(selector);
    }
    return white;
  });
  check('no white board surfaces remain in dark mode', surfaces.length === 0, surfaces.join(','));
  const textColor = await page.evaluate(() => getComputedStyle(document.body).color);
  check('text follows the dark tokens', textColor === 'rgb(242, 242, 244)', textColor);

  // The page must also be readable before the host injects anything.
  const darkPage = await browser.newPage({ colorScheme: 'dark' });
  await darkPage.goto(`${origin}/panel.html`);
  const fallback = await darkPage.evaluate(() => getComputedStyle(document.body).backgroundColor);
  check('CSS dark fallback is dark, not white', fallback === 'rgb(22, 23, 26)', fallback);
  await darkPage.close();
}

// ── 9. No page errors ───────────────────────────────────────────────────────

check('no uncaught page errors', pageErrors.length === 0, pageErrors.join(' | '));

await browser.close();
server.close();
host.cleanup();

console.log(`\n${failures === 0 ? 'ui-smoke passed' : `${failures} check(s) failed`}`);
process.exit(failures === 0 ? 0 : 1);
