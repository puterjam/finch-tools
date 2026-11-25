/**
 * Browser-level UI regression for finch-dataview.
 *
 * The React panel is loaded in real Chromium from `dist/` over HTTP, with the
 * host's `--finch-*` tokens injected exactly like the real webview, and every
 * `finch.postMessage` forwarded into the REAL backend handler. "The grid wrote
 * a record" is therefore checked by reading the Markdown file off disk.
 *
 * The flow under test is the data-first one: create a table with just a name,
 * type straight into the grid, add properties from the header.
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

let failures = 0;
let pageRef = null;

function check(label, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok || !detail ? '' : ` — ${detail}`}`);
}

/** Raw keys are the one failure mode that looks like a styling problem. */
async function assertNoRawKeys(label) {
  const found = await pageRef.evaluate(() => {
    const text = [...document.querySelectorAll('#app *')].map((node) => node.textContent ?? '').join('\n');
    return text.match(/\b(panel|menu|dialog)\.[a-z][A-Za-z.]*/g) ?? [];
  });
  check(`no unresolved keys (${label})`, found.length === 0, [...new Set(found)].join(', '));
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

// ── Seed data through the real tool: a name, then records ───────────────────

const host = makeHost();
const seed = await host.run({
  action: 'create',
  table: 'apps',
  name: 'Mini apps',
  views: [{ id: 'published', name: 'Published', filter: { status: 'Published' }, sort: [{ key: 'title', dir: 'asc' }] }],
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

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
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

// ── 0. Copy ─────────────────────────────────────────────────────────────────

console.log('\n# copy');
{
  const title = await page.locator('#homeTitle').textContent();
  check('zh locale renders Chinese copy', title === '数据表', String(title));
  await assertNoRawKeys('home');
  check('bridge installed without page errors', pageErrors.length === 0, pageErrors.join(' | '));
}

// ── 1. Home ─────────────────────────────────────────────────────────────────

console.log('\n# level 1 — table list');
{
  check('home lists the table', (await page.locator('.doc-card').count()) === 1);
  check('card shows the table name', (await page.locator('.doc-title').first().textContent()) === 'Mini apps');
  const foot = await page.locator('.doc-card .doc-foot').first().textContent();
  check('card shows record and column counts', foot.includes('40 条记录') && foot.includes('4 列'), foot);
  check('the tables folder is visible', ((await page.locator('#rootPath').textContent()) ?? '').includes('tables'));
  check('appView header is shown', await page.locator('#appHeader').isVisible());
  check('header icon is an SVG', (await page.locator('#appHeader svg').count()) > 0);
}

// ── 2. Create a table with only a name, then type into it ───────────────────

console.log('\n# new table → grid');
await page.click('#newTable');
await page.waitForSelector('#modal[open]');
{
  const fields = await page.locator('#modalFields input').count();
  check('the create dialog asks for a name only', fields === 1, String(fields));
  await page.fill('#modal-name', '随手记');
  await page.click('#modalSubmit');
  await sleep(300);
  check('creating a table lands in the grid', await page.locator('#tableView').isVisible());
  const headers = (await page.locator('#recordsHead th').allTextContents()).filter((text) => text.trim());
  check('a new table has just a 标题 column', headers.length === 2 && headers[0] === 'id' && headers[1].includes('标题'), headers.join('|'));
  check('a new table starts empty with one empty row', (await page.locator('#newRecordRow').count()) === 1);

  // Acceptance: type straight into the empty table and a record exists.
  await page.fill('#newRecordRow input[data-field="title"]', '第一条');
  await page.locator('#newRecordRow input[data-field="title"]').press('Enter');
  await sleep(400);
  const rows = await page.locator('#recordsBody tr[data-id]').count();
  check('typing in the empty row creates a record', rows === 1, String(rows));
  const files = readdirSync(join(host.tablesRoot, '随手记')).filter((name) => name.endsWith('.md') && !name.startsWith('_'));
  check('the record is a file on disk', files.length === 1, files.join(','));
  const created = parseFrontmatter(readFileSync(join(host.tablesRoot, '随手记', files[0]), 'utf-8'));
  check('the cell value is in the frontmatter', created.data.title === '第一条', JSON.stringify(created.data));

  // Add a property from the header, then use it.
  await page.click('#addColumnBtn');
  await page.waitForSelector('#columnForm');
  await page.fill('#columnName', '截止日期');
  await page.locator('#columnType button').first().click();
  await page.locator('button').filter({ hasText: '日期' }).last().click();
  await page.click('#columnSubmit');
  await sleep(350);
  const headersAfter = await page.locator('#recordsHead th').allTextContents();
  check('the new property shows up in the header', headersAfter.some((text) => text.includes('截止日期')), headersAfter.join('|'));

  await page.fill('input[data-cell="0:1"]', '2026-12-31');
  await page.locator('input[data-cell="0:1"]').press('Enter');
  await sleep(350);
  const metaFile = join(host.tablesRoot, '随手记/_table.md');
  const metaText = readFileSync(metaFile, 'utf-8');
  check('the property is declared in _table.md', metaText.includes('截止日期') && metaText.includes('date'), metaText);
  const refreshed = parseFrontmatter(readFileSync(join(host.tablesRoot, '随手记', files[0]), 'utf-8'));
  check('the cell edit reached the file', refreshed.data['截止日期'] === '2026-12-31', JSON.stringify(refreshed.data));
}

// ── 3. Table view: search / view / column menu ──────────────────────────────

console.log('\n# level 2 — table');
await page.evaluate(() => window.__emit({ type: 'finch:menu', itemId: 'back' }));
await sleep(200);
await page.locator('.doc-card').filter({ hasText: 'Mini apps' }).click();
await page.waitForSelector('#recordsBody tr[data-id]');
{
  check('table lists every record', (await page.locator('#recordsBody tr[data-id]').count()) === TOTAL);
  const headers = (await page.locator('#recordsHead th').allTextContents()).filter((text) => text.trim());
  check('header follows the data', headers.length === 5 && headers[1].includes('标题'), headers.join('|'));
  check('table title rendered', (await page.locator('#tableName').textContent()) === 'Mini apps');
  check('in-page toolbar icons are SVGs', (await page.locator('#columnsBtn svg').count()) > 0 && (await page.locator('#refreshBtn svg').count()) > 0);

  await page.fill('#searchInput', 'Record 3');
  check('search narrows the rows', (await page.locator('#recordsBody tr[data-id]').count()) < TOTAL);
  await page.fill('#searchInput', '');
  check('clearing search restores the rows', (await page.locator('#recordsBody tr[data-id]').count()) === TOTAL);

  await page.locator('#viewSelect button').first().click();
  await page.locator('button').filter({ hasText: 'Published' }).last().click();
  await sleep(250);
  const published = await page.locator('#recordsBody tr[data-id]').count();
  check('saved view filters the table', published === Math.ceil(TOTAL / 3), String(published));
  await page.locator('#viewSelect button').first().click();
  await page.locator('button').filter({ hasText: '全部记录' }).last().click();
  await sleep(250);

  // Column menu: rename, hide, delete.
  await page.locator('#recordsHead th[data-column="version"] .th-menu-btn').click();
  await page.waitForSelector('#columnMenu');
  await page.fill('#columnRename', '版本号');
  await page.locator('#columnRename').press('Tab');
  await sleep(350);
  const renamed = await page.locator('#recordsHead th').allTextContents();
  check('renaming a property updates the header', renamed.some((text) => text.includes('版本号')), renamed.join('|'));

  if (!(await page.locator('#columnMenu').count())) {
    await page.locator('#recordsHead th[data-column="version"] .th-menu-btn').click();
  }
  await page.locator('#columnMenu [data-action="hide"]').click();
  await sleep(300);
  const afterHide = await page.locator('#recordsHead th').allTextContents();
  check('hiding a property removes it', !afterHide.some((text) => text.includes('版本号')), afterHide.join('|'));

  await page.locator('#recordsHead th[data-column="stars"] .th-menu-btn').click();
  await page.locator('#columnMenu [data-action="delete"]').click();
  await page.waitForSelector('#modal[open]');
  await page.click('#modalSubmit');
  await sleep(350);
  const afterDelete = await page.locator('#recordsHead th').allTextContents();
  check('deleting a property removes the column', !afterDelete.some((text) => text.includes('stars')), afterDelete.join('|'));
  const survivors = readdirSync(join(host.tablesRoot, 'apps')).filter((name) => name.endsWith('.md') && !name.startsWith('_'));
  check('deleting a property keeps every record', survivors.length === TOTAL, String(survivors.length));
  const sample = parseFrontmatter(readFileSync(join(host.tablesRoot, 'apps/record-01.md'), 'utf-8'));
  check('the deleted values are cleared', sample.data.stars === undefined, JSON.stringify(sample.data));
  await assertNoRawKeys('table');
}

// ── 4. Record detail stays for the long form ────────────────────────────────

console.log('\n# record detail');
await page.locator('#recordsBody tr[data-id="record-05"] .id-open').click();
await page.waitForSelector('#bodyEditor');
{
  const inlineKeys = await page.locator('#inlineList .inline-key').allTextContents();
  check('inline fields render read-only', inlineKeys.includes('notes'), inlineKeys.join(','));
  check('inline fields are not editable', (await page.locator('#inlineList input').count()) === 0);
  await page.fill('#bodyEditor', 'Body edited in the detail view.');
  await page.click('#recordSave');
  await sleep(300);
  const saved = readFileSync(join(host.tablesRoot, 'apps/record-05.md'), 'utf-8');
  check('the detail view saves the body', saved.includes('Body edited in the detail view.'), saved.slice(0, 120));
  await page.click('#recordBack');
  await page.waitForSelector('#recordsBody tr[data-id]');
}

// ── 5. Live update + scroll ─────────────────────────────────────────────────

console.log('\n# live update + scroll');
await page.evaluate(() => { document.getElementById('tableScroll').scrollTop = 300; });
const scrollBefore = await page.evaluate(() => document.getElementById('tableScroll').scrollTop);
await host.run({ action: 'upsert', table: 'apps', record: 'record-20', fields: { title: 'Renamed by AI' } });
await flush();
{
  const scrollAfter = await page.evaluate(() => document.getElementById('tableScroll').scrollTop);
  const value = await page.locator('#recordsBody tr[data-id="record-20"] input[data-field="title"]').first().inputValue();
  check('the AI change reaches the open grid', value === 'Renamed by AI', value);
  check('the scroll position is preserved', scrollAfter === scrollBefore && scrollBefore > 0, `${scrollBefore} → ${scrollAfter}`);
}

// ── 6. Conflict and the dirty guard (in the detail view) ────────────────────

console.log('\n# conflict + dirty guard');
await page.locator('#recordsBody tr[data-id="record-06"] .id-open').click();
await page.waitForSelector('#bodyEditor');
{
  await page.fill('#bodyEditor', 'My local draft that must not be lost.');
  await host.run({ action: 'upsert', table: 'apps', record: 'record-06', body: 'The AI rewrote this body.' });
  await flush();
  check('a conflict banner appears', await page.locator('#conflictBanner').isVisible());
  check('the draft is kept', (await page.locator('#bodyEditor').inputValue()).includes('My local draft'));
  await page.click('#conflictMine');
  await sleep(300);
  check('"keep mine" writes the draft', readFileSync(join(host.tablesRoot, 'apps/record-06.md'), 'utf-8').includes('My local draft'));

  await page.fill('#bodyEditor', 'unsaved draft');
  await page.click('#recordBack');
  await page.waitForSelector('#modal[open]');
  check('leaving a dirty record asks first', ((await page.locator('#modalTitle').textContent()) ?? '').includes('未保存'));
  await page.click('#modalCancel');
  await sleep(80);
  check('cancelling keeps the draft', (await page.locator('#bodyEditor').inputValue()).includes('unsaved draft'));
  await page.click('#recordBack');
  await page.waitForSelector('#modal[open]');
  await page.click('#modalSubmit');
  await sleep(200);
  check('discarding leaves the record view', await page.locator('#tableView').isVisible());
  check('the discarded draft never reached disk', !readFileSync(join(host.tablesRoot, 'apps/record-06.md'), 'utf-8').includes('unsaved draft'));
}

// ── 7. Delete goes to .trash ────────────────────────────────────────────────

console.log('\n# delete');
await page.locator('#recordsBody tr[data-id="record-07"] .id-open').click();
await page.waitForSelector('#bodyEditor');
await page.click('#recordDelete');
await page.waitForSelector('#modal[open]');
{
  await page.click('#modalSubmit');
  await sleep(300);
  check('the record file left the table folder', !existsSync(join(host.tablesRoot, 'apps/record-07.md')));
  const trash = readdirSync(join(host.tablesRoot, '.trash/apps'));
  check('the record is recoverable from .trash', trash.some((name) => name.startsWith('record-07')), trash.join(','));
}

// ── 8. CSV ──────────────────────────────────────────────────────────────────

console.log('\n# csv');
{
  await page.evaluate(() => window.__emit({ type: 'finch:menu', itemId: 'import' }));
  await page.waitForSelector('#modal[open]');
  await page.fill('#modal-csv', 'id,title,status,version\ncsv-row,CSV Imported,Draft,0.0.1');
  await page.click('#modalSubmit');
  await sleep(400);
  check('CSV import creates a record file', existsSync(join(host.tablesRoot, 'apps/csv-row.md')));
  const imported = parseFrontmatter(readFileSync(join(host.tablesRoot, 'apps/csv-row.md'), 'utf-8'));
  check('imported frontmatter is typed', imported.data.title === 'CSV Imported', JSON.stringify(imported.data));

  await page.evaluate(() => window.__emit({ type: 'finch:menu', itemId: 'export' }));
  await page.waitForSelector('#modal[open]');
  const csv = await page.locator('#modal-csv').inputValue();
  check('export produces a CSV header', csv.startsWith('id,title'), csv.slice(0, 40));
  check('export contains the imported row', csv.includes('CSV Imported'), csv.slice(0, 80));
  await page.click('#modalCancel');
}

// ── 9. Theme ────────────────────────────────────────────────────────────────

console.log('\n# theme');
{
  const background = (selector) => page.evaluate((sel) => getComputedStyle(document.querySelector(sel)).backgroundColor, selector);
  const color = (selector) => page.evaluate((sel) => getComputedStyle(document.querySelector(sel)).color, selector);

  check('light tokens drive the surface', (await background('#app')) === 'rgb(247, 247, 249)', await background('#app'));
  await page.evaluate((tokens) => window.__setTokens(tokens), TOKENS.dark);
  await sleep(80);
  check('dark tokens drive the surface', (await background('#app')) === 'rgb(22, 23, 26)', await background('#app'));
  check('text follows the dark tokens', (await color('#tableName')) === 'rgb(242, 242, 244)', await color('#tableName'));

  const white = await page.evaluate(() => {
    const parse = (value) => {
      const match = /rgba?\(([^)]+)\)/.exec(value);
      if (!match) return null;
      const parts = match[1].split(',').map((part) => Number(part.trim()));
      return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
    };
    const selectors = ['#app', '.app-header', '.home-head', '.doc-card', '#tableView', '#recordsHead th', '#recordsBody td', '#appHeader'];
    const found = [];
    for (const selector of selectors) {
      const node = document.querySelector(selector);
      if (!node) continue;
      const value = parse(getComputedStyle(node).backgroundColor);
      if (value && value.a > 0.5 && value.r > 240 && value.g > 240 && value.b > 240) found.push(selector);
    }
    return found;
  });
  check('no white board surfaces remain in dark mode', white.length === 0, white.join(','));

  const css = readFileSync(join(root, 'src/panel.css'), 'utf8');
  const literals = css.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\([^)]*\)/g) ?? [];
  check('panel.css has no literal colours', literals.length === 0, literals.slice(0, 5).join(', '));
}

check('no uncaught page errors', pageErrors.length === 0, pageErrors.join(' | '));

await browser.close();
server.close();
host.cleanup();

console.log(`\n${failures === 0 ? 'ui-smoke passed' : `${failures} check(s) failed`}`);
process.exit(failures === 0 ? 0 : 1);
