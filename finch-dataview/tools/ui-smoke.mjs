/**
 * Browser-level UI regression for finch-dataview.
 *
 * The React panel is loaded in real Chromium from `dist/` over HTTP, with the
 * host's `--finch-*` tokens injected exactly like the real webview, and every
 * `finch.postMessage` forwarded into the REAL backend handler. "The UI wrote a
 * record" is therefore checked by reading the Markdown file off disk.
 *
 * Covered (design doc §10 items 4–6 plus the review follow-ups):
 *   · list → table → record, edit and save, file stays valid Markdown
 *   · AI writes reaching an open panel: row updates in place, scroll kept
 *   · concurrent edit: conflict banner, draft preserved, both resolutions
 *   · leaving a dirty record asks first
 *   · light/dark skins: every surface follows the tokens, no white board
 *   · no unresolved i18n keys anywhere in the rendered DOM
 *
 * Run with: npm run ui-smoke   (builds first, then runs this)
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

import { __test__ } from '../dist/index.js';
import { makeHost, sleep } from './fake-host.mjs';

const { parseFrontmatter, parseInlineFields } = __test__;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

let pageRef = null;

/** Raw keys are the one failure mode that looks like a styling problem. */
async function assertNoRawKeys(label) {
  const found = await pageRef.evaluate(() => {
    const text = [...document.querySelectorAll('#app *')].map((node) => node.textContent ?? '').join('\n');
    return text.match(/\b(panel|menu|dialog)\.[a-z][A-Za-z.]*/g) ?? [];
  });
  check(`no unresolved keys (${label})`, found.length === 0, [...new Set(found)].join(', '));
}

let failures = 0;
function check(label, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok || !detail ? '' : ` — ${detail}`}`);
}

// ── Host tokens (the values Finch injects into every webview) ───────────────

const TOKENS = {
  light: {
    '--finch-bg-root': '#f7f7f9',
    '--finch-bg-main': '#ffffff',
    '--finch-bg-sidebar': '#f6f6f8',
    '--finch-bg-elevated': '#f0f1f4',
    '--finch-bg-hover': 'rgba(20, 22, 28, 0.06)',
    '--finch-bg-active': 'rgba(20, 22, 28, 0.1)',
    '--finch-border': '#e3e4e9',
    '--finch-border-subtle': '#ececf0',
    '--finch-border-strong': '#cfd1d9',
    '--finch-text-primary': '#1c1c1f',
    '--finch-text-secondary': '#5b5d66',
    '--finch-text-tertiary': '#8d8f99',
    '--finch-accent': '#2f6fed',
    '--finch-accent-hover': '#2560d4',
    '--finch-accent-dim': '#e2ebfd',
    '--finch-danger': '#d9534f',
    '--finch-info': '#2f6fed',
    '--finch-info-strong': '#1c50c0',
    '--finch-positive': '#1a9c63',
    '--finch-warning': '#c47f17',
    '--finch-radius-sm': '6px',
    '--finch-radius-md': '10px',
    '--finch-radius-lg': '14px',
    '--finch-radius-full': '999px',
    '--finch-shadow-sm': '0 1px 2px rgba(17, 20, 28, 0.08)',
    '--finch-shadow-md': '0 8px 24px rgba(17, 20, 28, 0.12)',
    '--finch-font-body': '-apple-system, "PingFang SC", sans-serif',
    '--finch-font-mono': 'ui-monospace, Menlo, monospace',
  },
  dark: {
    '--finch-bg-root': '#16171a',
    '--finch-bg-main': '#1b1c20',
    '--finch-bg-sidebar': '#212227',
    '--finch-bg-elevated': '#26272c',
    '--finch-bg-hover': 'rgba(255, 255, 255, 0.08)',
    '--finch-bg-active': 'rgba(255, 255, 255, 0.14)',
    '--finch-border': '#2f3037',
    '--finch-border-subtle': '#26272c',
    '--finch-border-strong': '#3d3f48',
    '--finch-text-primary': '#f2f2f4',
    '--finch-text-secondary': '#a7a8b2',
    '--finch-text-tertiary': '#7a7b86',
    '--finch-accent': '#6d8cff',
    '--finch-accent-hover': '#8099ff',
    '--finch-accent-dim': '#262a4a',
    '--finch-danger': '#e2696a',
    '--finch-info': '#6d8cff',
    '--finch-info-strong': '#93aaff',
    '--finch-positive': '#38b57f',
    '--finch-warning': '#d9a04a',
  },
};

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

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};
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
pageRef = page;
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.message));
page.on('console', (message) => {
  if (message.type() === 'error') pageErrors.push(message.text());
});

const panel = host.openPanel('appView');
let forwarded = 0;

async function flush() {
  const messages = panel.messages.slice(forwarded);
  forwarded = panel.messages.length;
  for (const message of messages) await page.evaluate((payload) => window.__emit(payload), message);
  await sleep(40);
}

await page.exposeFunction('__hostCall', async (json) => {
  const message = JSON.parse(json);
  const reply = await panel.send(message);
  return reply ?? null;
});

await page.addInitScript(({ light }) => {
  const listeners = [];
  let queued = null;
  const paint = (tokens) => {
    const target = document.documentElement;
    if (!target) {
      queued = tokens;
      return;
    }
    for (const [key, value] of Object.entries(tokens)) target.style.setProperty(key, value);
  };
  const apply = (tokens) => {
    queued = tokens;
    paint(tokens);
  };
  document.addEventListener('readystatechange', () => {
    if (queued) paint(queued);
  });
  apply(light);
  window.__setTokens = apply;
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
      setToolbar() { return Promise.resolve(); },
    },
  };
  window.__emit = (message) => listeners.forEach((listener) => listener(message));
}, { light: TOKENS.light });

await page.goto(`${origin}/panel.html`);
try {
  await page.waitForSelector('.doc-card', { timeout: 8000 });
} catch (error) {
  console.error('panel did not render. page errors:', pageErrors);
  console.error((await page.locator('#root').innerHTML()).slice(0, 600));
  throw error;
}
await flush();

// ── 0. Copy is localized and fully resolved ─────────────────────────────────

console.log('\n# copy');
{
  const title = await page.locator('#homeTitle').textContent();
  check('zh locale renders Chinese copy', title === '数据表', String(title));
  const unresolved = await page.evaluate(() => {
    const text = document.body.innerText;
    const keys = [...document.querySelectorAll('button, h1, h2, h3, p, span, label, td, th')]
      .map((node) => node.textContent ?? '')
      .join('\n');
    return `${text}\n${keys}`.match(/\b(panel|menu|dialog)\.[a-z][A-Za-z.]*/g) ?? [];
  });
  check('no unresolved i18n keys in the DOM', unresolved.length === 0, unresolved.join(', '));
  const errors = await page.evaluate(() => window.__errors ?? []);
  check('bridge installed without page errors', pageErrors.length === 0 && errors.length === 0, pageErrors.join(' | '));
}

// ── 1. Level 1: table list ──────────────────────────────────────────────────

console.log('\n# level 1 — table list');
{
  const cards = await page.locator('.doc-card').count();
  check('home lists the table', cards === 1, String(cards));
  const cardTitle = await page.locator('.doc-title').first().textContent();
  check('card shows the table name', cardTitle === 'Mini apps', String(cardTitle));
  const foot = await page.locator('.doc-card .doc-foot').first().textContent();
  check('card shows record and column counts', foot.includes('40 条记录') && foot.includes('4 列'), foot);
  const rootPath = await page.locator('#rootPath').textContent();
  check('the tables folder is visible', rootPath.includes('tables'), String(rootPath));
  check('appView header is shown', await page.locator('#appHeader').isVisible());
  check('header icon is an SVG, not literal text', (await page.locator('#appHeader svg').count()) > 0);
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
  check('in-page toolbar icons are SVGs', (await page.locator('#columnsBtn svg').count()) > 0 && (await page.locator('#refreshBtn svg').count()) > 0);

  await page.fill('#searchInput', 'Record 3');
  const visible = await page.locator('#recordsBody tr').count();
  check('search narrows the rows', visible > 0 && visible < TOTAL, String(visible));
  await page.fill('#searchInput', '');
  const restored = await page.locator('#recordsBody tr').count();
  check('clearing search restores the rows', restored === TOTAL, String(restored));

  await page.locator('#viewSelect button').first().click();
  await page.locator('button').filter({ hasText: 'Published' }).last().click();
  await sleep(120);
  const published = await page.locator('#recordsBody tr').count();
  check('saved view filters the table', published === Math.ceil(TOTAL / 3), String(published));
  const tags = await page.locator('#recordsBody tr td:nth-child(3)').allTextContents();
  check('filtered rows all match the view', tags.every((tag) => tag.includes('Published')), [...new Set(tags)].join(','));

  await page.locator('#viewSelect button').first().click();
  await page.locator('button').filter({ hasText: '全部记录' }).last().click();
  await sleep(120);

  await page.click('#columnsBtn');
  await page.locator('#columnsMenu [data-column="version"] [role="button"]').click();
  await sleep(80);
  const afterHide = await page.locator('#recordsHead th').count();
  check('hiding a column removes its header', afterHide === 4, String(afterHide));
  await page.locator('#columnsMenu [data-column="version"] [role="button"]').click();
  await sleep(80);
  const restoredColumns = await page.locator('#recordsHead th').count();
  check('showing it again restores the header', restoredColumns === 5, String(restoredColumns));
  await assertNoRawKeys('table');
}

// ── 3. Level 3: record create / edit ────────────────────────────────────────

console.log('\n# level 3 — record');
await page.click('#newRecord');
await page.waitForSelector('#recordForm input');
{
  await page.fill('#field-title', 'Written by the panel');
  await page.locator('.field[data-key="status"] button').first().click();
  await page.locator('button').filter({ hasText: 'Draft' }).last().click();
  await page.fill('#field-version', '1.0.0');
  await page.fill('#field-stars', '12');
  await page.fill('#bodyEditor', 'Body written in the panel.\n\nnotes:: panel inline');
  await page.click('#recordSave');
  await sleep(200);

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
  check('saving reports success', (toast ?? '').includes('已保存'), String(toast));
  await assertNoRawKeys('record');
  await assertNoRawKeys('conflict-free record');
}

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
  await assertNoRawKeys('conflict banner');
  const draft = await page.locator('#bodyEditor').inputValue();
  check('the user draft is still in the editor', draft.includes('My local draft'), draft);
  const diskBefore = readFileSync(join(host.tablesRoot, 'apps/record-05.md'), 'utf-8');
  check('the file still holds the AI version until the user chooses', diskBefore.includes('The AI rewrote this body.'), diskBefore.slice(0, 120));

  await page.click('#conflictDiff');
  const diff = await page.locator('#conflictDiffView').textContent();
  check('the diff view explains the difference', (diff ?? '').includes('+') || (diff ?? '').includes('-'), (diff ?? '').slice(0, 120));

  await page.click('#conflictMine');
  await sleep(250);
  const diskAfter = readFileSync(join(host.tablesRoot, 'apps/record-05.md'), 'utf-8');
  check('"keep mine" writes the draft', diskAfter.includes('My local draft that must not be lost.'), diskAfter.slice(0, 120));
  check('the banner is dismissed after saving', !(await page.locator('#conflictBanner').isVisible()));
}

await page.click('#recordBack');
await page.waitForSelector('#recordsBody tr');
await page.locator('tr[data-id="record-07"]').click();
await page.waitForSelector('#bodyEditor');
{
  await page.fill('#bodyEditor', 'draft to be discarded');
  await host.run({ action: 'upsert', table: 'apps', record: 'record-07', body: 'AI version wins.' });
  await flush();
  await page.click('#conflictTheirs');
  await sleep(100);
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
  check('delete asks for confirmation', (title ?? '').includes('.trash'), String(title));
  await page.click('#modalSubmit');
  await sleep(250);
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
  check('leaving a dirty record asks first', ((await page.locator('#modalTitle').textContent()) ?? '').includes('未保存'));
  check('the editor and the draft are still there', await page.locator('#bodyEditor').isVisible() && (await page.locator('#bodyEditor').inputValue()).includes('unsaved draft'));
  await page.click('#modalCancel');
  await sleep(80);
  check('cancelling keeps the draft', (await page.locator('#bodyEditor').inputValue()).includes('unsaved draft'));

  await page.click('#recordBack');
  await page.waitForSelector('#modal[open]');
  await page.click('#modalSubmit');
  await sleep(150);
  check('discarding leaves the record view', await page.locator('#tableView').isVisible());
  check('the discarded draft never reached disk', !readFileSync(join(host.tablesRoot, 'apps/record-20.md'), 'utf-8').includes('unsaved draft'));
}

// ── 7. Import / export through the panel ────────────────────────────────────

console.log('\n# csv');
{
  await page.evaluate(() => window.__emit({ type: 'finch:menu', itemId: 'import' }));
  await page.waitForSelector('#modal[open]');
  await page.fill('#modal-csv', 'id,title,status,version,stars\ncsv-row,CSV Imported,Draft,0.0.1,1');
  await page.click('#modalSubmit');
  await sleep(300);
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

// ── 8. Theme: host tokens drive every surface ───────────────────────────────

console.log('\n# theme');
{
  const background = (selector) => page.evaluate((sel) => getComputedStyle(document.querySelector(sel)).backgroundColor, selector);
  const text = (selector) => page.evaluate((sel) => getComputedStyle(document.querySelector(sel)).color, selector);

  await page.evaluate(() => window.__emit({ type: 'finch:menu', itemId: 'back' }));
  await sleep(120);
  await page.evaluate(() => window.__emit({ type: 'finch:menu', itemId: 'back' }));
  await sleep(120);

  check('light tokens drive the surface', (await background('#app')) === 'rgb(247, 247, 249)', await background('#app'));

  await page.evaluate((tokens) => window.__setTokens(tokens), TOKENS.dark);
  await sleep(80);
  check('dark tokens drive the surface', (await background('#app')) === 'rgb(22, 23, 26)', await background('#app'));
  check('text follows the dark tokens', (await text('#homeTitle')) === 'rgb(242, 242, 244)', await text('#homeTitle'));

  const white = await page.evaluate(() => {
    const parse = (value) => {
      const match = /rgba?\(([^)]+)\)/.exec(value);
      if (!match) return null;
      const parts = match[1].split(',').map((part) => Number(part.trim()));
      return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
    };
    const selectors = ['#app', '.app-header', '.home-head', '.doc-card', '.home-grid', '#tableView', '#recordsHead th', '#recordsBody td', '#appHeader'];
    const found = [];
    for (const selector of selectors) {
      const node = document.querySelector(selector);
      if (!node) continue;
      const color = parse(getComputedStyle(node).backgroundColor);
      if (color && color.a > 0.5 && color.r > 240 && color.g > 240 && color.b > 240) found.push(selector);
    }
    return found;
  });
  check('no white board surfaces remain in dark mode', white.length === 0, white.join(','));

  // A skin switch must not be hard-coded around: the stylesheet may only use
  // tokens, so the panel keeps following whatever Finch applies next.
  const css = readFileSync(join(root, 'src/panel.css'), 'utf8');
  const literals = css.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\([^)]*\)/g) ?? [];
  check('panel.css has no literal colours', literals.length === 0, literals.slice(0, 5).join(', '));
}

// ── 9. No page errors ───────────────────────────────────────────────────────

check('no uncaught page errors', pageErrors.length === 0, pageErrors.join(' | '));

await browser.close();
server.close();
host.cleanup();

console.log(`\n${failures === 0 ? 'ui-smoke passed' : `${failures} check(s) failed`}`);
process.exit(failures === 0 ? 0 : 1);
