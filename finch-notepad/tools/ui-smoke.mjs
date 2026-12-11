// Run after build with Playwright and Chromium available (PLAYWRIGHT_MODULE
// can point at another workspace package's Playwright install).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assets = new Map([['/', ['notepad.html', 'text/html']], ['/notepad.css', ['notepad.css', 'text/css']],
  ['/codemirror.js', ['codemirror.js', 'text/javascript']], ['/notepad.js', ['notepad.js', 'text/javascript']]]);
const server = createServer(async (req, res) => {
  const asset = assets.get(req.url);
  if (!asset) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': asset[1] });
  res.end(await readFile(new URL(`../dist/${asset[0]}`, import.meta.url)));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 380, height: 600 }, colorScheme: 'dark' });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const note = { id: 'one', source: 'user', title: 'Selected words here', path: '/notes/one.md',
      updatedAt: Date.now(), markdown: 'Selected words here\n\n| Item | Count |\n| --- | --- |\n| A | 2 |' };
    const ai = { ...note, id: 'two', source: 'ai', title: 'AI memo', markdown: 'AI memo' };
    const notes = [note, ai];
    const log = window.events = [];
    let deliver;
    window.setScope = (view) => deliver({ type: 'finch:env', locale: 'en-US', view });
    window.finch = {
      onMessage(fn) { deliver = fn; },
      postMessage(m) {
        log.push(m);
        queueMicrotask(() => {
          if (m.type === 'ready') { window.setScope('session'); deliver({ type: 'note', note, notes }); }
          if (m.type === 'openNote') deliver({ type: 'note', note: ai, notes });
          if (m.type === 'pasteImage') deliver({ type: 'pastedImage', requestId: m.requestId, url: 'data:image/png;base64,' + m.data });
        });
      },
      composer: { async fillText(text, options) { log.push({ type: 'draft', text, options }); } },
      navigation: { async openChat({ text }) { log.push({ type: 'chat', text }); } },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.locator('.tbl-table-widget .tbl-table').waitFor();
  const line = page.locator('.cm-content > .cm-line').first();
  await line.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.getByRole('button', { name: 'Quote in composer' }).click();
  const draft = await page.evaluate(() => window.events.find((m) => m.type === 'draft'));
  assert.equal(draft.options.mode, 'append');
  assert.match(draft.text, /\[quote src="\/notes\/one\.md"\]Selected words here\[\/quote\]/);
  await page.evaluate(() => window.setScope('appView'));
  await line.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.getByRole('button', { name: 'Quote in a new chat' }).click();
  assert.match(await page.evaluate(() => window.events.find((m) => m.type === 'chat').text), /Selected words here/);
  await page.getByRole('button', { name: 'Open note' }).click();
  await page.getByText('My notes', { exact: true }).waitFor();
  await page.getByText('AI-created', { exact: true }).waitFor();
  await page.getByRole('button', { name: /AI memo/ }).click();
  await page.locator('.cm-content').getByText('AI memo').waitFor();
  await page.locator('.cm-content').evaluate((el) => {
    const image = new DataTransfer();
    image.items.add(new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6ikAAAAASUVORK5CYII='), (c) => c.charCodeAt(0))], 'clipboard.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: image, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => window.events.some((m) => m.type === 'save' && m.id === 'two' && m.markdown.includes('![Pasted image](')));
  assert.deepEqual(errors, []);
  console.log('Notepad Chromium smoke passed: table, selection quotes in both scopes, creator groups, clipboard image.');
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
