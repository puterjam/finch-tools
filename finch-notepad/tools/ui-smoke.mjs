// Run after build with Playwright and Chromium available (PLAYWRIGHT_MODULE
// can point at another workspace package's Playwright install).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assets = new Map([['/', ['notepad.html', 'text/html']], ['/notepad.css', ['notepad.css', 'text/css']],
  ['/codemirror.js', ['codemirror.js', 'text/javascript']], ['/notepad.js', ['notepad.js', 'text/javascript']],
  ['/fonts/inter-latin-wght-normal.woff2', ['fonts/inter-latin-wght-normal.woff2', 'font/woff2']]]);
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
    const second = { ...note, id: 'three', title: 'Second memo', markdown: 'Second memo' };
    // Long enough to scroll: the scroll position is part of what a note
    // remembers when you switch away and back.
    const long = { ...note, id: 'long', title: 'Long note',
      markdown: Array.from({ length: 140 }, (_, i) => `Line ${i + 1}`).join('\n') };
    const notes = [note, second, ai];
    const log = window.events = [];
    let deliver;
    let lastNote;
    let lastSave;
    window.setScope = (view) => deliver({ type: 'finch:env', locale: 'en-US', view });
    // A delivery card opens the panel with a payload: the host repeats finch:env.
    window.openCard = (noteId) => deliver({ type: 'finch:env', locale: 'en-US', view: 'session', payload: { noteId } });
    window.hostResume = () => deliver({ type: 'resume' });
    window.aiEdit = (markdown) => deliver({ type: 'noteUpdated', note: { ...lastNote, updatedAt: (lastNote?.updatedAt ?? 0) + 60000, markdown } });
    window.failSave = () => deliver({ type: 'saveError', id: lastSave.id, sequence: lastSave.sequence, message: 'disk full' });
    window.showMarkdown = (markdown) => deliver({ type: 'note', note: { ...note, id: 'tasks', markdown }, notes });
    window.openNoteById = (id) => window.finch.postMessage({ type: 'openNote', id });
    window.finch = {
      onMessage(fn) { deliver = (m) => { if (m?.type === 'note') lastNote = m.note; fn(m); }; },
      postMessage(m) {
        log.push(m);
        if (m.type === 'save') lastSave = m;
        queueMicrotask(() => {
          if (m.type === 'ready') { window.setScope('session'); deliver({ type: 'note', note, notes }); }
          if (m.type === 'resume') deliver({ type: 'note', note: lastNote, notes, resume: true });
          if (m.type === 'openNote') deliver({ type: 'note', note: m.id === 'long' ? long : notes.find((n) => n.id === m.id) ?? ai, notes });
          if (m.type === 'newNote') deliver({
            type: 'note', notes, fresh: true,
            note: { ...note, id: 'fresh', title: '未命名笔记', markdown: '# 未命名笔记\n\n' },
          });
          if (m.type === 'pasteImage') deliver({ type: 'pastedImage', requestId: m.requestId, url: 'data:image/png;base64,' + m.data });
          if (m.type === 'toggleFav') {
            const target = notes.find((n) => n.id === m.id);
            if (target) {
              if (m.fav) target.fav = true; else delete target.fav;
            }
            deliver({ type: 'notesChanged', notes });
          }
        if (m.type === 'deleteNote') {
          const index = notes.findIndex((n) => n.id === m.id);
          if (index >= 0) {
            notes.splice(index, 1);
            // Deleting a note the editor isn't showing only refreshes the
            // list; the drawer stays open (the real backend does the same).
            deliver({ type: 'notesChanged', notes });
          }
        }
        });
      },
      composer: {
        async fillText(text, options) { log.push({ type: 'draft', text, options }); },
        async addContexts(contexts, options) { log.push({ type: 'contexts', contexts, options }); },
      },
      ui: { async confirm() { log.push({ type: 'confirm' }); return { confirmed: true }; },
        async toast(options) { log.push({ type: 'toast', ...options }); return { action: 'dismissed' }; } },
      panel: { async setTitle(title) { log.push({ type: 'panelTitle', title }); }, async setIcon() {} },
      navigation: { async openChat({ text }) { log.push({ type: 'chat', text }); } },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.locator('.tbl-table-widget .tbl-table').waitFor();
  // An outside write (the AI) lands as a diff and flashes the lines it touched.
  await page.evaluate(() => window.aiEdit('Selected words here\n\n| Item | Count |\n| --- | --- |\n| A | 2 |\n\n[ ] added by ai'));
  await page.waitForFunction(() => document.querySelectorAll('.cm-line.cm-ai-changed').length > 0);
  assert.match(await page.locator('.cm-content').textContent(), /added by ai/);
  await page.waitForTimeout(2200);
  assert.equal(await page.locator('.cm-line.cm-ai-changed').count(), 0, 'The flash clears itself');
  const line = page.locator('.cm-content > .cm-line').first();
  await line.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  // The affordance is a single button — no comment field to fill in, and no
  // invented icon (only real Lucide paths are allowed in this tool).
  assert.equal(await page.locator('#quotePopup input, #quotePopup textarea').count(), 0);
  assert.equal(await page.locator('#quotePopup svg').count(), 0);
  await page.getByRole('button', { name: 'Quote in composer' }).click();
  // A real annotation chip: the chip title is the excerpt, not "引用".
  const contexts = await page.evaluate(() => window.events.find((m) => m.type === 'contexts'));
  const [annotation] = contexts.contexts;
  assert.equal(annotation.type, 'annotation');
  assert.equal(annotation.label, 'Selected words here');
  assert.equal(annotation.promptText, 'Selected words here');
  assert.match(annotation.reminder, /Selected words here/);
  assert.ok(!annotation.path, 'Notes live outside the workspace, so no path');
  assert.equal(contexts.options?.text, undefined, 'Annotation tokens cannot mix with text');
  await page.evaluate(() => window.setScope('appView'));
  await line.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.getByRole('button', { name: 'Quote in a new chat' }).click();
  assert.match(await page.evaluate(() => window.events.find((m) => m.type === 'chat').text), /Selected words here/);
  // A new note opens as a titled blank page, caret below the heading.
  await page.getByRole('button', { name: 'New note' }).click();
  await page.locator('.cm-content').getByText('未命名笔记').waitFor();
  // Clicking 新建 again while the page is still blank must not stack another
  // empty note on disk.
  const newNotePosts = () => page.evaluate(() => window.events.filter((m) => m.type === 'newNote').length);
  const createdBefore = await newNotePosts();
  await page.getByRole('button', { name: 'New note' }).click();
  await page.waitForTimeout(200);
  assert.equal(await newNotePosts(), createdBefore, 'A blank page is reused instead of stacking notes');
  await page.keyboard.type('第一行');
  assert.match(await page.evaluate(() => window.events.findLast((m) => m.type === 'save').markdown),
    /^# 未命名笔记\n\n第一行$/);
  await page.getByRole('button', { name: 'Open note' }).click();
  // Creator filter as tabs. Nothing is favorited yet, so there is no 「Starred」
  // tab: a tab only appears when the list behind it has something to show.
  const allTab = page.getByRole('tab', { name: 'All' });
  await allTab.waitFor();
  // The panel has no title bar and no close button: the filter tabs are the
  // whole top row — the toolbar toggle closes the list.
  assert.equal(await page.locator('#drawer header').count(), 0);
  assert.deepEqual(await page.locator('.drawer-top > *').evaluateAll((els) => els.map((el) => el.id)),
    ['drawerTabs']);
  assert.equal(await page.locator('.drawer-top button:not([role="tab"])').count(), 0, 'No close button in the list');
  // Chrome is not text: the tabs, titles and timestamps must not be sweep-
  // selectable, while the editor keeps a real selection.
  assert.deepEqual(await page.evaluate(() => ({
    drawer: getComputedStyle(document.querySelector('.drawer')).userSelect,
    toolbar: getComputedStyle(document.querySelector('#toolbar')).userSelect,
    editor: getComputedStyle(document.querySelector('.cm-content')).userSelect,
  })), { drawer: 'none', toolbar: 'none', editor: 'auto' }, 'Only the editor is selectable');
  // Toolbar controls use the small radius, not the card one.
  assert.equal(await page.locator('#btnNew').evaluate((el) => getComputedStyle(el).borderTopLeftRadius), '6px');
  // The list is a column of the same page, not a card: it uses the toolbar's
  // background, so opening it looks like the panel sliding out.
  assert.equal(await page.evaluate(() => {
    const bg = (sel) => getComputedStyle(document.querySelector(sel)).backgroundColor;
    return bg('.drawer') === bg('#toolbar');
  }), true, 'The list shares the toolbar background');
  // Opening the list focuses a row. That focus must read as a note (file
  // icon), not as a star already on offer — the swap is hover-only.
  assert.deepEqual(await page.evaluate(() => {
    const el = document.activeElement;
    if (!el?.classList.contains('note-row')) return null;
    return {
      star: getComputedStyle(el.querySelector('.note-row-fav')).opacity,
      icon: getComputedStyle(el.querySelector('.note-row-icon')).opacity,
    };
  }), { star: '0', icon: '1' }, 'A focused row still shows the file icon');
  await page.getByRole('tab', { name: 'Mine' }).waitFor();
  const byTab = page.getByRole('tab', { name: 'By Finch' });
  await byTab.waitFor();
  assert.deepEqual(await page.getByRole('tab').allTextContents(), ['All', 'Mine', 'By Finch'],
    'No favorites yet, so no Starred tab');
  assert.equal(await allTab.getAttribute('aria-selected'), 'true');
  const totalRows = await page.locator('.note-row').count();
  await byTab.click();
  await page.waitForFunction(() => document.querySelectorAll('.note-row').length === 1);
  assert.match(await page.locator('.note-row .note-row-title').first().textContent(), /AI memo/);
  await page.getByRole('tab', { name: 'Mine' }).click();
  await page.waitForFunction((n) => document.querySelectorAll('.note-row').length === n, totalRows - 1);
  await allTab.click();
  await page.waitForFunction((n) => document.querySelectorAll('.note-row').length === n, totalRows);
  const firstRow = page.locator('.note-row').first();
const rowGap = await page.locator('.note-row').evaluateAll((rows) => {
  const [a, b] = rows;
  return b.getBoundingClientRect().top - a.getBoundingClientRect().bottom;
});
assert.equal(rowGap, 4, 'Rows keep a 4px gap so hover/active blocks do not merge');
  assert.match(await firstRow.locator('.note-row-time').textContent(), /^\d{2}:\d{2}$/, 'Today reads as a clock time');
  assert.match(await firstRow.locator('.note-row-time').getAttribute('datetime'), /T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(await firstRow.locator('.note-row-time').evaluate((el) => getComputedStyle(el).fontSize), '10.5px');
  assert.equal(await firstRow.locator('.note-row-title').evaluate((el) => getComputedStyle(el).fontSize), '13px');
  // Same rendering as the app shell: regular weight and antialiased smoothing,
  // otherwise Chinese reads a step bolder than the conversation next to it.
  assert.equal(await firstRow.locator('.note-row-title').evaluate((el) => getComputedStyle(el).fontWeight), '500');
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).webkitFontSmoothing), 'antialiased');
// No title in the page: the toolbar is actions, then find, then the list
// toggle at the far right where the column it opens lives.
assert.equal(await page.locator('#noteTitle').count(), 0);
assert.deepEqual(await page.locator('#toolbar > *').evaluateAll((els) => els.map((el) => el.id || el.className)),
  ['btnNew', 'btnFav', 'tool-sep', 'btnFind', 'spacer', 'retry', 'btnList']);
// No standing save pill: the right end of the toolbar is the list toggle.
assert.equal(await page.locator('#saveStatus').count(), 0, 'The save status is gone');
assert.equal(await page.locator('#toolbar > *').last().getAttribute('id'), 'btnList',
  'The list toggle sits at the far right');
// Its icon is the mirror of the old one: divider on the right, arrow pointing
// back into the list.
const listIcon = await page.locator('#btnList svg').evaluate((el) => el.outerHTML);
assert.match(listIcon, /M15 3v18/, 'The panel divider is on the right');
assert.match(listIcon, /m10 15-3-3 3-3/, 'The arrow points left, into the list');
// Hovering shows our own tooltip under the control, never the native bubble —
// and only after the pointer has rested there for 300ms.
await page.locator('#btnNew').hover();
await page.waitForTimeout(140);
assert.equal(await page.locator('#tip').isVisible(), false, 'No bubble while the pointer is just passing through');
await page.waitForTimeout(400);
assert.equal(await page.locator('#tip').isVisible(), true, 'A rested pointer gets the tooltip');
assert.equal(await page.locator('#tip').textContent(), 'New note');
const tipBox = await page.locator('#tip').boundingBox();
const newBox = await page.locator('#btnNew').boundingBox();
assert.ok(tipBox.y >= newBox.y + newBox.height, 'The tooltip sits below the button');
// Find & replace rides on CodeMirror's own panel (same one the writing editor
// uses), so the localized labels, match highlighting and replace-all all come
// from the editor instead of a second home-grown dialog.
await page.locator('#btnFind').click();
const searchField = page.locator('.cm-panel.cm-search input[name=search]');
await searchField.waitFor();
assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('name')), 'search',
  'The panel opens with the search field focused');
assert.equal(await page.locator('.cm-panel.cm-search h3, .cm-panel.cm-search .cm-search-title').count(), 0);
assert.match(await page.locator('.cm-panel.cm-search').textContent(), /全部替换/, 'Labels are localized');
assert.equal(await page.locator('.cm-panels.cm-panels-bottom').evaluate((el) => getComputedStyle(el).borderTopWidth),
  '1px', 'The bottom-docked panel has its separator on the top edge');
// The panel commits on `keyup`/`change` (not `input`), so type like a person.
// (The open note at this point is the fresh "# 未命名笔记" page.)
await searchField.click();
await page.keyboard.type('未命名');
await page.waitForFunction(() => document.querySelectorAll('.cm-line .cm-searchMatch').length > 0);
// Our accent wash, not the library's yellow/cyan defaults (its theme rules win
// unless the override is written with a leading `&`).
assert.match(await page.locator('.cm-searchMatch').first().evaluate((el) => getComputedStyle(el).backgroundColor),
  /0\.26/, 'Matches are painted in the accent wash');
await page.locator('.cm-panel.cm-search input[name=replace]').click();
await page.keyboard.type('待整理');
await page.getByRole('button', { name: '全部替换' }).click();
assert.match(await page.evaluate(() => window.events.findLast((m) => m.type === 'save').markdown),
  /^# 待整理/, 'Replace-all edits the note and saves it');
// The toolbar entry is a toggle, and Escape closes the panel from anywhere.
await page.locator('#btnFind').click();
assert.equal(await page.locator('.cm-panel.cm-search').count(), 0, 'A second click closes the panel');
// ⌘F from outside the editor: the note list is open and would cover the
// editor, so opening find has to dismiss it rather than build a panel behind.
await page.locator('#btnNew').focus();
await page.keyboard.press('ControlOrMeta+f');
await page.locator('.cm-panel.cm-search').waitFor();
assert.equal(await page.locator('#drawer').evaluate((el) => el.classList.contains('open')), false,
  '⌘F dismisses the note list');
assert.equal(await page.locator('.cm-panel.cm-search').isVisible(), true, 'The panel is not hidden behind the drawer');
await page.keyboard.press('Escape');
assert.equal(await page.locator('.cm-panel.cm-search').count(), 0, 'Esc closes it');
// ⌘F is claimed by the host app, so the shipped chord is Ctrl+Alt+F — and it
// has to work while the caret is in the text, not only from the toolbar.
await page.locator('.cm-content').focus();
await page.keyboard.press('Control+Alt+f');
await page.locator('.cm-panel.cm-search').waitFor();
assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('name')), 'search',
  'Ctrl+Alt+F opens find from inside the editor');
await page.keyboard.press('Escape');
assert.equal(await page.locator('.cm-panel.cm-search').count(), 0);
// Replace-all is one undo step, exactly like typing over the text.
await page.locator('.cm-content').focus();
await page.keyboard.press('ControlOrMeta+z');
assert.match(await page.locator('.cm-content').textContent(), /未命名笔记/, 'Undo restores the replaced text');
// Switching notes keeps the reader's place: the caret line and the scroll
// offset come back when the same note is opened again.
await page.evaluate(() => window.openNoteById('long'));
// CodeMirror only renders the visible slice, so "the note is long" is measured
// on the scroller, not on the number of `.cm-line` elements.
await page.waitForFunction(() => (document.querySelector('.cm-scroller')?.scrollHeight ?? 0) > 1500);
await page.evaluate(() => { document.querySelector('.cm-scroller').scrollTop = 900; });
await page.waitForTimeout(150);
// Click a line that is already in view: Playwright's own click would scroll the
// element into view and move the offset we are about to measure.
const scrollerBox = await page.locator('.cm-scroller').boundingBox();
await page.mouse.click(scrollerBox.x + 80, scrollerBox.y + 120);
await page.waitForTimeout(350);
const leftAt = await page.evaluate(() => ({
  top: document.querySelector('.cm-scroller').scrollTop,
  line: document.querySelector('.cm-activeLine')?.textContent,
}));
assert.ok(leftAt.top > 800, `The long note really scrolled: ${leftAt.top}`);
await page.evaluate(() => window.openNoteById('three'));
await page.waitForFunction(() => document.querySelector('.cm-content').textContent?.includes('Second memo'));
await page.evaluate(() => window.openNoteById('long'));
await page.waitForFunction(() => (document.querySelector('.cm-scroller')?.scrollHeight ?? 0) > 1500);
await page.waitForTimeout(250);
const backAt = await page.evaluate(() => ({
  top: document.querySelector('.cm-scroller').scrollTop,
  line: document.querySelector('.cm-activeLine')?.textContent,
}));
assert.ok(Math.abs(backAt.top - leftAt.top) < 40, `Scroll restored: ${leftAt.top} → ${backAt.top}`);
assert.equal(backAt.line, leftAt.line, 'The caret comes back on the same line');
// A different note still opens at its own place, not the previous one's.
await page.evaluate(() => window.openNoteById('three'));
await page.waitForFunction(() => document.querySelector('.cm-content').textContent?.includes('Second memo'));
assert.equal(await page.evaluate(() => document.querySelector('.cm-scroller').scrollTop), 0, 'A short note is not scrolled');
// A delivery card asks the panel for a note through finch:env's payload.
await page.evaluate(() => window.openNoteById('long'));
await page.waitForFunction(() => (document.querySelector('.cm-scroller')?.scrollHeight ?? 0) > 1500);
await page.evaluate(() => window.openCard('three'));
await page.waitForFunction(() => document.querySelector('.cm-content').textContent?.includes('Second memo'));
assert.equal(await page.evaluate(() => window.events.filter((m) => m.type === 'panelTitle').at(-1).title), 'Second memo',
  'The card switches the panel to its note');
// A narrow panel must not strand a control on a line of its own: the replace
// buttons stay with their field and the option checkboxes follow them.
await page.setViewportSize({ width: 300, height: 600 });
await page.locator('#btnFind').click();
await page.locator('.cm-panel.cm-search input[name=search]').waitFor();
const findRows = await page.evaluate(() => {
  const panel = document.querySelector('.cm-panel.cm-search');
  const top = (selector) => Math.round(panel.querySelector(selector).getBoundingClientRect().top);
  return { field: top('input[name=replace]'), all: top('button[name=replaceAll]'), option: top('label') };
});
assert.ok(Math.abs(findRows.field - findRows.all) <= 2, 'Replace-all shares the replacement field row');
assert.ok(findRows.option > findRows.all + 6, 'Options come after the replace row');
// The × belongs to the replace row, wherever the panel wraps to.
const closeOffset = await page.evaluate(() => {
  const centre = (el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
  return Math.round(centre(document.querySelector('.cm-panel.cm-search [name=close]'))
    - centre(document.querySelector('.cm-panel.cm-search button[name=replaceAll]')));
});
assert.ok(Math.abs(closeOffset) <= 1, `The close button sits on the replace row (${closeOffset}px off)`);
await page.locator('#btnFind').click();
await page.setViewportSize({ width: 380, height: 600 });
// Every find entry point dismisses the list; the row assertions below need it
// open again.
await page.getByRole('button', { name: 'Open note' }).click();
await page.locator('.cm-content').focus();
await page.locator('#btnFav').click();
await page.waitForTimeout(120);
assert.equal(await page.locator('#tip').isVisible(), false, 'Opening the menu dismisses the tooltip');
const menuBox = await page.locator('#favMenu').boundingBox();
const favBox = await page.locator('#btnFav').boundingBox();
assert.equal(Math.round(menuBox.x), Math.round(favBox.x), 'The menu lines up with the button left edge');
assert.equal(Math.round(menuBox.y), Math.round(favBox.y + favBox.height + 2),
  'The menu hangs 2px below the button');
// The button owning the open menu stays lit, and goes quiet once it closes.
const toolBg = (id) => page.locator(id).evaluate((el) => getComputedStyle(el).backgroundColor);
assert.notEqual(await toolBg('#btnFav'), 'rgba(0, 0, 0, 0)', 'An open menu keeps its button lit');
await page.keyboard.press('Escape');
assert.equal(await page.locator('#favMenu').isVisible(), false);
await page.mouse.move(2, 2);
assert.equal(await toolBg('#btnFav'), 'rgba(0, 0, 0, 0)', 'Closing the menu clears the button');
// The editor's prose is the bundled Inter: the woff2 is served from the
// package and the text actually renders in it (CJK keeps the system fallback).
await page.evaluate(() => document.fonts.ready);
assert.equal(await page.evaluate(() => document.fonts.check('13px "Inter Notepad"')), true);
assert.match(await page.locator('.cm-content').evaluate((el) => getComputedStyle(el).fontFamily), /Inter Notepad/);
assert.equal(await page.locator('.cm-content').evaluate((el) => getComputedStyle(el).fontWeight), '500', 'Prose is font-medium');
// The Panel tab is labelled with the open note, not the tool name.
const panelTitles = await page.evaluate(() => window.events.filter((m) => m.type === 'panelTitle').map((m) => m.title));
assert.ok(panelTitles.includes('Selected words here'), 'The first note names the tab');
assert.ok(panelTitles.indexOf('未命名笔记') > panelTitles.indexOf('Selected words here'),
  'A new blank note renames the tab');
  // Hovering a row swaps the timestamp for the row actions, in place.
  const secondRow = page.locator('.note-row').nth(1);
  await secondRow.hover();
  assert.equal(await secondRow.locator('.note-row-delete').isVisible(), true);
  assert.equal(await secondRow.locator('.note-row-time').isVisible(), false);
  // Reveal sits left of the trash, one row-actions pair, same hover reveal.
  const reveal = secondRow.locator('.note-row-reveal');
  assert.equal(await reveal.isVisible(), true, 'The reveal button appears with the trash');
  const order = await secondRow.evaluate((row) => {
    const box = row.getBoundingClientRect();
    const at = (sel) => row.querySelector(sel).getBoundingClientRect().left - box.left;
    return { reveal: at('.note-row-reveal'), delete: at('.note-row-delete'), right: at('.note-row-delete') + 22 };
  });
  assert.ok(order.reveal < order.delete, 'Reveal is left of the trash');
  assert.equal(Math.round(order.delete - (order.reveal + 22)), 2, 'The two icons sit 2px apart');
  assert.match(await reveal.evaluate((el) => el.querySelector('svg').outerHTML), /m6 14 1\.5-2\.9/, 'Real Lucide folder-open geometry');
  await reveal.click();
  assert.equal(await page.evaluate(() => window.events.some((m) => m.type === 'reveal')), true, 'The row asks the backend to reveal the file');
  assert.equal(await page.locator('.cm-content').count(), 1, 'Revealing does not disturb the editor');
  // An old backend that never answers must not look like a dead click: after
  // 1.5s the page says so in a toast.
  await page.waitForTimeout(1700);
  assert.equal(await page.evaluate(() => window.events.some((m) => m.type === 'toast' && /重新加载|reload/i.test(`${m.title} ${m.description}`))), true,
    'A silent reveal is reported as a stale backend');
  const rowsBefore = await page.locator('.note-row').count();
  // The first click only turns the trash into a text button: no dialog, no
  // deletion. Leaving the row puts the trash back.
  await secondRow.locator('.note-row-delete').click();
  assert.equal(await secondRow.locator('.note-row-confirm').isVisible(), true);
  assert.equal(await secondRow.locator('.note-row-confirm').textContent(), 'Delete');
  assert.equal(await page.locator('.note-row').count(), rowsBefore, 'Nothing is deleted on the first click');
  assert.equal(await page.evaluate(() => window.events.some((m) => m.type === 'confirm')), false, 'Deleting never opens a dialog');
  await page.mouse.move(2, 2);
  await page.waitForTimeout(150);
  assert.equal(await secondRow.locator('.note-row-confirm').isVisible(), true, 'Moving the pointer away does not cancel it');
  // Only a click elsewhere puts the trash back.
  await page.mouse.click(150, 430);
  await page.waitForTimeout(100);
  assert.equal(await secondRow.locator('.note-row-confirm').isVisible(), false, 'A click elsewhere restores the trash');
  await secondRow.hover();
  await secondRow.locator('.note-row-delete').click();
  await secondRow.locator('.note-row-confirm').click();
  await page.waitForFunction((expected) => document.querySelectorAll('.note-row').length === expected, rowsBefore - 1);
  assert.equal(await page.evaluate(() => window.events.some((m) => m.type === 'deleteNote')), true);
  // Row titles read at 70% of the primary colour; the open note is the one at
  // full strength. The accent is never used for a selected title.
  const titleColor = (locator) => locator.evaluate((el) => getComputedStyle(el).color);
  assert.notEqual(await titleColor(page.locator('.note-row-title').first()), 'rgb(58, 109, 240)', 'No accent on titles');
  assert.notEqual(await titleColor(page.locator('.note-row-title').first()), 'rgb(236, 236, 238)', 'Unselected titles are dimmed');
  // Left slot: file icon at rest, the same cell becomes the star on hover, and
  // a favorited note keeps a filled yellow star instead of the icon.
  const markRow = page.locator('.note-row').first();
  const opacityOf = (locator) => locator.evaluate((el) => getComputedStyle(el).opacity);
  // Park the pointer off the list first: the row that slid up into the click
  // position is still hovered, and the fade takes a frame to settle.
  await page.mouse.move(2, 2);
  await page.waitForTimeout(200);
  assert.equal(await opacityOf(markRow.locator('.note-row-icon')), '1');
  assert.equal(await opacityOf(markRow.locator('.note-row-fav')), '0');
  await markRow.hover();
  await page.waitForTimeout(200);
  assert.equal(await opacityOf(markRow.locator('.note-row-fav')), '1');
  assert.equal(await opacityOf(markRow.locator('.note-row-icon')), '0');
  await markRow.locator('.note-row-fav').click();
  await page.waitForFunction(() => document.querySelector('.note-row.fav') !== null);
  assert.deepEqual(await page.evaluate(() => window.events.filter((m) => m.type === 'toggleFav').at(-1)),
    { type: 'toggleFav', id: 'one', fav: true });
  // Favoriting is what conjures the Starred tab — and it lists just that note.
  assert.deepEqual(await page.getByRole('tab').allTextContents(), ['All', 'Starred', 'Mine', 'By Finch']);
  const rowsWithFav = await page.locator('.note-row').count();
  await page.getByRole('tab', { name: 'Starred' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.note-row').length === 1);
  assert.match(await page.locator('.note-row .note-row-title').first().textContent(), /Selected words here/);
  await page.getByRole('tab', { name: 'All' }).click();
  await page.waitForFunction((n) => document.querySelectorAll('.note-row').length === n, rowsWithFav);
  await page.mouse.move(2, 2);
  assert.equal(await opacityOf(page.locator('.note-row.fav .note-row-icon')), '0', 'A favorite keeps the bookmark, not the file icon');
  assert.equal(await page.locator('.note-row.fav .note-row-fav svg').evaluate((el) => getComputedStyle(el).fill),
    'rgb(229, 165, 10)', 'The bookmark fills in');
  // Real Lucide geometry: bookmark on the row, folder-bookmark in the toolbar.
  assert.match(await page.locator('.note-row.fav .note-row-fav svg').evaluate((el) => el.innerHTML),
    /M17 3a2 2 0 0 1 2 2v15/, 'The row mark is Lucide bookmark');
  assert.match(await page.locator('#btnFav svg').evaluate((el) => el.innerHTML),
    /M12 6v7\.751/, 'The toolbar entry is Lucide folder-bookmark');
  // The toolbar entry lists what was favorited, and picks it.
  await page.locator('#btnFav').click();
  const favMenu = page.locator('#favMenu');
  assert.equal(await favMenu.isVisible(), true);
  assert.equal(await favMenu.locator('.fav-item').count(), 1);
  assert.match(await favMenu.locator('.fav-item-title').first().textContent(), /Selected words here/);
  // Each favorite carries its time on the right; the title yields width to it.
  assert.match(await favMenu.locator('.fav-item-time').first().textContent(), /^\d{2}:\d{2}$/);
  const favLayout = await favMenu.locator('.fav-item').first().evaluate((item) => {
    const title = item.querySelector('.fav-item-title').getBoundingClientRect();
    const time = item.querySelector('.fav-item-time').getBoundingClientRect();
    const box = item.getBoundingClientRect();
    const style = getComputedStyle(item);
    return {
      gap: Math.round(time.left - title.right),
      rightInset: Math.round(box.right - time.right),
      paddingRight: parseFloat(style.paddingRight),
      ellipsis: getComputedStyle(item.querySelector('.fav-item-title')).textOverflow,
    };
  });
  assert.ok(favLayout.gap >= 4, `The time keeps a gap from the title (${favLayout.gap}px)`);
  assert.equal(favLayout.ellipsis, 'ellipsis', 'A long title truncates instead of pushing the time out');
  assert.equal(favLayout.rightInset, Math.round(favLayout.paddingRight), 'The time sits on the row padding');
  await page.keyboard.press('Escape');
  assert.equal(await favMenu.isVisible(), false);
  assert.equal(await page.locator('#btnFav').getAttribute('aria-expanded'), 'false');
  // The app has no font-size setting to follow: the editor is a fixed 16px
  // (medium) until the type menu says otherwise, even when the host's message
  // token says 15px.
  assert.equal(await page.locator('.cm-editor').first().evaluate((el) => getComputedStyle(el).fontSize),
    '16px', 'Editor keeps its own 16px default instead of following the host');
  await page.getByRole('button', { name: /AI memo/ }).click();
  await page.locator('.cm-content').getByText('AI memo').waitFor();
assert.equal(await page.evaluate(() => window.events.filter((m) => m.type === 'panelTitle').at(-1).title), 'AI memo');
  await page.locator('#btnList').click();
  await page.waitForTimeout(150);
  assert.equal(await page.locator('.note-row.active .note-row-title').evaluate((el) => getComputedStyle(el).color),
    'rgb(236, 236, 238)', 'The open note reads at full primary colour');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'btnList', 'Esc returns focus to the list button');
  // That focus must not paint an accent ring: every control focuses with a
  // light 20% tint.
  const ring = await page.locator('#btnList').evaluate((el) => {
    const style = getComputedStyle(el);
    return { style: style.outlineStyle, color: style.outlineColor };
  });
  assert.equal(ring.style, 'solid');
  assert.match(ring.color, /0?\.2\b/, 'The focus ring is a 20% tint');
  assert.doesNotMatch(ring.color, /58, 109, 240/, 'The focus ring never uses the accent');
// Only icon buttons carry a tooltip: the editing surface must stay quiet.
await page.locator('.cm-content').hover();
await page.waitForTimeout(150);
assert.equal(await page.locator('#tip').isVisible(), false, 'The editor surface has no tooltip');
  await page.locator('.cm-content').evaluate((el) => {
    const image = new DataTransfer();
    image.items.add(new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6ikAAAAASUVORK5CYII='), (c) => c.charCodeAt(0))], 'clipboard.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: image, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => window.events.some((m) => m.type === 'save' && m.id === 'two' && m.markdown.includes('![Pasted image](')));
// Pasted images render as the picture alone: the writing editor's editable
// caption row is not part of a quick memo.
assert.equal(await page.locator('.cm-md-image-wrapper .cm-md-image-caption').count(), 0);
assert.equal(await page.locator('.cm-md-image-wrapper img').count(), 1);
// The image must still be clickable: CodeMirror's widget default swallows
// every event, which silently kills both selection and the preview click.
await page.evaluate((src) => window.showMarkdown(`hello\n\n![Pasted image|200](${src})\n\nafter`),
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6ikAAAAASUVORK5CYII=');
const wrapper = page.locator('.cm-md-image-wrapper');
await wrapper.waitFor();
await page.waitForTimeout(200);
await wrapper.click();
await page.waitForTimeout(150);
assert.equal(await page.locator('.cm-md-image-selected').count(), 1, 'Click selects the image');
assert.equal(await wrapper.getAttribute('aria-selected'), 'true');
  await page.evaluate(() => window.showMarkdown('- [ ] First task\n- [X] Done already\n  continuation text\n  - [ ] Nested task\n- [-] Cancelled task\n[ ] Bare task\n[x] Bare done\n\n```md\n- [ ] Text in code\n[ ] Bare in code\n```\n\n'));
  // Measure from the gutter, the way the eye does: the air between the numbers
  // and the text has to equal the air between the text and the pane's right
  // edge. (The gutter is chrome, so it does not count as left margin.) Once the
  // pane is wider than the reading measure, the column is capped and centred
  // instead — then what has to match is the space on either side of the box.
  const layout = () => page.locator('#editor > .cm-editor').evaluate((root) => {
    const scroller = root.querySelector(':scope > .cm-scroller');
    const content = scroller.querySelector(':scope > .cm-content');
    const gutter = scroller.querySelector(':scope > .cm-gutters');
    const line = content.querySelector(':scope > .cm-line');
    const style = getComputedStyle(content);
    const linePad = parseFloat(getComputedStyle(root).getPropertyValue('--note-line-pad')) || 0;
    const scrollerBox = scroller.getBoundingClientRect();
    const contentBox = content.getBoundingClientRect();
    return {
      left: line.getBoundingClientRect().left - gutter.getBoundingClientRect().right,
      right: scrollerBox.right - line.getBoundingClientRect().right,
      padLeft: parseFloat(style.paddingLeft),
      padRight: parseFloat(style.paddingRight),
      // What a plain paragraph sees: content padding plus the line box's own
      // inline padding. (List lines add their own indent on top, by design.)
      visible: parseFloat(style.paddingLeft) + linePad,
      // The column centres on its own; the numbers stay pinned to the pane.
      outsideLeft: contentBox.left - scrollerBox.left,
      outsideRight: scrollerBox.right - contentBox.right,
      gutterLeft: gutter.getBoundingClientRect().left - scrollerBox.left,
      textWidth: contentBox.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      ai: !!root.querySelector('.cm-ai-gutter, .cm-ai-hint-line'),
    };
  });
  for (const width of [300, 560, 1100, 1400]) {
    await page.setViewportSize({ width, height: 600 });
    const box = await layout();
    assert.ok(Math.abs(box.padLeft - box.padRight) < 0.5, `Uneven padding at ${width}px: ${box.padLeft} / ${box.padRight}`);
    assert.ok(Math.abs(box.visible - 18) < 0.5, `The visible inset is ${box.visible}px, not 18px`);
    assert.equal(box.ai, false);
    if (box.textWidth >= 708) {
      // Capped: the reading column is 710 wide and centred, while the line
      // numbers stay pinned to the pane's left edge. The column still reserves
      // the gutter's box, so its centre sits half a gutter (14px) right of the
      // pane's — the tolerance is the gutter width, not slop.
      assert.ok(Math.abs(box.textWidth - 710) < 2, `The column is ${box.textWidth}px wide, not 710px`);
      assert.ok(Math.abs(box.outsideLeft - box.outsideRight) <= 30, `The capped column is off centre: ${box.outsideLeft} / ${box.outsideRight}`);
      assert.ok(Math.abs(box.gutterLeft) < 1, `The numbers must stay on the left, at ${box.gutterLeft}px`);
    } else {
      assert.ok(Math.abs(box.left - box.right) < 1, `Uneven margins at ${width}px: ${box.left} / ${box.right}`);
    }
  }
  // Wide pane: the active-line highlight spans the whole editor, not just the
  // centred column. The old ±25vw box-shadow copies stopped short once the
  // pane was wider than ~2.5 measures, leaving a gap at both edges.
  await page.setViewportSize({ width: 1400, height: 600 });
  await page.locator('.cm-content').click({ position: { x: 20, y: 10 } });
  await page.waitForTimeout(150);
  const activeBand = await page.evaluate(() => {
    const line = document.querySelector('.cm-line.cm-activeLine');
    if (!line) return null;
    const before = getComputedStyle(line, '::before');
    const scroller = document.querySelector('.cm-scroller').getBoundingClientRect();
    return { content: before.content, width: parseFloat(before.width), position: before.position,
      shadow: getComputedStyle(line).boxShadow, scrollerWidth: scroller.width };
  });
  assert.ok(activeBand && activeBand.content !== 'none', 'The active line paints a highlight');
  assert.equal(activeBand.position, 'absolute');
  assert.ok(activeBand.width >= activeBand.scrollerWidth,
    `The highlight (${activeBand.width}px) covers the whole ${activeBand.scrollerWidth}px editor`);
  assert.equal(activeBand.shadow, 'none', 'The ±25vw shadow-copy hack is gone');
  const boxes = page.getByRole('checkbox', { name: 'Toggle task completion' });
  await boxes.nth(2).waitFor();
  assert.equal(await boxes.count(), 6, 'Fenced code must stay literal');
  assert.equal(await boxes.nth(1).isChecked(), true);
  assert.equal(await page.locator('.cm-line:has(.cm-note-task-box) .cm-md-bullet').count(), 0);
  assert.equal(await boxes.nth(2).isChecked(), false, 'Nested item has its own status');
  // `[-]` is a third state: recognised as a task, dash in the box, dashed out.
  const cancelBox = boxes.nth(3);
  assert.equal(await cancelBox.isChecked(), false);
  assert.equal(await cancelBox.evaluate((el) => el.indeterminate), true, '[-] renders the dash');
  const cancelledText = page.locator('.cm-note-task-cancelled').getByText('Cancelled task');
  assert.equal(await cancelledText.evaluate((el) => getComputedStyle(el).textDecorationStyle), 'dashed');
  await cancelBox.click();
  assert.match(await page.evaluate(() => window.events.findLast((m) => m.type === 'save').markdown), /^- \[ \] Cancelled task/m);
  await page.getByText('Cancelled task', { exact: true }).click();
  await page.keyboard.press('ControlOrMeta+Enter');
  assert.match(await page.evaluate(() => window.events.findLast((m) => m.type === 'save').markdown), /^- \[x\] Cancelled task/m);
  await page.keyboard.press('ControlOrMeta+Enter');
  assert.match(await page.evaluate(() => window.events.findLast((m) => m.type === 'save').markdown), /^- \[-\] Cancelled task/m);
  await page.keyboard.press('ControlOrMeta+Enter');
  assert.match(await page.evaluate(() => window.events.findLast((m) => m.type === 'save').markdown), /^- \[ \] Cancelled task/m);
  // Bare `[ ] text` (no list dash) is a task too, and stays literal in code.
assert.equal(await boxes.nth(4).isChecked(), false);
assert.equal(await boxes.nth(5).isChecked(), true, 'Bare [x] is recognised');
await boxes.nth(4).click();
assert.match(await page.evaluate(() => window.events.findLast((m) => m.type === 'save').markdown), /^\[x\] Bare task$/m);
await page.getByText('Bare task', { exact: true }).click();
await page.keyboard.press('End');
await page.keyboard.press('Enter');
assert.match(await page.evaluate(() => window.events.findLast((m) => m.type === 'save').markdown), /^\[x\] Bare task\n\[ \] $/m);
await page.keyboard.press('Enter');
assert.match(await page.evaluate(() => window.events.findLast((m) => m.type === 'save').markdown), /^\[x\] Bare task\n$/m);
// A bare `[ ]` row is styled as a checklist row, exactly like `- [ ]`.
const rowPads = await page.locator('.cm-content > .cm-line').evaluateAll((lines) => {
  const pick = (needle) => {
    const row = lines.find((line) => line.textContent.includes(needle));
    return row ? [getComputedStyle(row).paddingLeft, row.classList.contains('cm-md-list-line')] : null;
  };
  return { list: pick('First task'), bare: pick('Bare task') };
});
assert.equal(rowPads.bare[0], rowPads.list[0], 'Bare task keeps the list indent');
assert.equal(rowPads.list[1], true);
assert.equal(rowPads.bare[1], true);
const firstCheckbox = boxes.first();
  await firstCheckbox.click();
  assert.equal(await firstCheckbox.isChecked(), true);
  const firstTask = page.locator('.cm-note-task-completed').getByText('First task');
  assert.equal(await firstTask.evaluate((el) => getComputedStyle(el).textDecorationLine), 'line-through');
  assert.match(await page.evaluate(() => window.events.findLast((m) => m.type === 'save').markdown), /^- \[x\] First task/);
  await page.getByText('First task', { exact: true }).click();
  await page.keyboard.press('ControlOrMeta+z');
  assert.equal(await firstCheckbox.isChecked(), false);
  await page.getByText('First task', { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  assert.match(await page.evaluate(() => window.events.findLast((m) => m.type === 'save').markdown), /First task\n- \[ \] \n- \[X\]/);
  await page.keyboard.press('Enter');
  assert.match(await page.evaluate(() => window.events.findLast((m) => m.type === 'save').markdown), /First task\n\n- \[X\]/);
  await page.locator('#editor > .cm-editor .cm-content').press('ControlOrMeta+End');
  await page.keyboard.type('/');
  const firstOption = page.getByRole('option').first();
  await firstOption.waitFor();
  assert.match(await firstOption.textContent(), /Task list/, 'Task list is the first slash block');
  assert.match(await firstOption.textContent(), /\[ \]/, '…and offers the bare marker, no list dash');
  assert.equal(await firstOption.locator('svg').count(), 1, 'Task row carries a list icon');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('/todo');
  await page.getByRole('option', { name: /Task list/ }).click();
  const lastSave = () => page.evaluate(() => window.events.findLast((m) => m.type === 'save').markdown);
  await page.waitForFunction(() => /\n\[ \] $/.test(window.events.findLast((m) => m.type === 'save').markdown));
  assert.equal(await boxes.count(), 7, 'A new empty task already shows a checkbox');
  await page.keyboard.type('One more');
  await page.keyboard.press('ControlOrMeta+Enter');
  assert.match(await lastSave(), /\n\[x\] One more$/);
  await boxes.last().click();
  assert.match(await lastSave(), /\n\[ \] One more$/);
  await page.evaluate(() => window.showMarkdown('1. [x] Ordered task'));
  await page.getByText('Ordered task', { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  assert.equal(await lastSave(), '1. [x] Ordered task\n2. [ ] ');
  await page.keyboard.press('Enter');
  assert.equal(await lastSave(), '1. [x] Ordered task\n');
  await page.keyboard.type('- [ ] Typed task');
  assert.equal(await lastSave(), '1. [x] Ordered task\n- [ ] Typed task');
  await page.getByText('Typed task', { exact: true }).waitFor();
  assert.equal(await boxes.count(), 2);
  // Tab indents by one unit, and the unit is four spaces (CodeMirror's
  // default is two, which is not a real Markdown nesting level).
  await page.evaluate(() => window.showMarkdown('alpha'));
  await page.getByText('alpha', { exact: true }).click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Tab');
  await page.waitForTimeout(250);
  assert.equal(await lastSave(), '    alpha', 'Tab indents by four spaces');
  // A list item swallows the following lines as lazy continuation; a
  // completed task must still strike only its own line, not its neighbours.
  await page.evaluate(() => window.showMarkdown('- [x] One\n[ ] Two\nThree'));
  await page.waitForFunction(() => document.querySelectorAll('.cm-content > .cm-line').length === 3);
  assert.deepEqual(await page.locator('.cm-content > .cm-line').evaluateAll((lines) => lines.map((line) => [
    line.querySelectorAll('.cm-note-task-completed, .cm-note-task-cancelled').length,
    line.querySelectorAll('.cm-note-task-box').length,
  ])), [[1, 1], [0, 1], [0, 0]], 'Strike-through stops at the line end');
  // Re-opening a single panel resets the host tab label to the tool name; a
  // resume must re-apply the note title even though the text is unchanged.
  const titlesBefore = await page.evaluate(() => window.events.filter((m) => m.type === 'panelTitle').length);
  await page.evaluate(() => window.hostResume());
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.events.filter((m) => m.type === 'panelTitle').length), titlesBefore + 1, 'A resume re-applies the tab title');
  // With the standing save pill gone, a failed save is the one state the
  // toolbar still reports: the retry button appears, carrying the reason.
  await page.evaluate(() => window.failSave());
  assert.equal(await page.locator('#retry').isVisible(), true, 'A failed save surfaces as retry');
  assert.equal(await page.locator('#retry').getAttribute('title'), 'disk full', '…with the reason on it');
  assert.deepEqual(errors, []);
  // Wide enough for both columns: the list docks on the right, sits in the
  // layout (no scrim), and the toolbar button becomes a toggle for it.
  await page.setViewportSize({ width: 1400, height: 700 });
  await page.waitForFunction(() => document.querySelector('#app').classList.contains('docked'));
  const dockedDrawer = page.locator('#drawer');
  assert.equal(await dockedDrawer.isVisible(), true, 'The list is there without asking');
  assert.equal(await page.locator('#drawerBackdrop').isVisible(), false, 'No scrim behind a docked column');
  const boxesNow = await page.evaluate(() => {
    const editor = document.querySelector('#editor').getBoundingClientRect();
    const drawer = document.querySelector('#drawer').getBoundingClientRect();
    const toolbar = document.querySelector('#toolbar').getBoundingClientRect();
    const statusbar = document.querySelector('#statusbar').getBoundingClientRect();
    return { editorRight: editor.right, drawerLeft: drawer.left, drawerRight: drawer.right,
      editorWidth: editor.width, toolbarRight: toolbar.right, statusbarRight: statusbar.right };
  });
  assert.ok(boxesNow.drawerLeft >= boxesNow.editorRight - 1, 'The list sits beside the editor, not over it');
  assert.equal(Math.round(boxesNow.drawerRight), Math.round(boxesNow.toolbarRight), 'The column ends at the panel edge');
  // The status bar belongs to the text column only; the list runs full height.
  assert.equal(Math.round(boxesNow.statusbarRight), Math.round(boxesNow.editorRight), 'The status bar stops at the list');
  assert.ok(boxesNow.editorWidth >= 750, `A 1400px panel leaves the editor room, got ${boxesNow.editorWidth}`);
  // Choosing a note must not fold the column away.
  await page.locator('.note-row').first().click();
  await page.waitForTimeout(200);
  assert.equal(await dockedDrawer.isVisible(), true, 'A docked list stays after choosing a note');
  // The toolbar button toggles it, and says so.
  await page.locator('#btnList').click();
  await page.waitForTimeout(150);
  assert.equal(await dockedDrawer.isVisible(), false, 'The toggle folds the column');
  assert.equal(await page.locator('#btnList').getAttribute('aria-expanded'), 'false');
  assert.ok((await page.evaluate(() => document.querySelector('#editor').getBoundingClientRect().width)) > boxesNow.editorWidth,
    'The editor takes the space back');
  await page.locator('#btnList').click();
  await page.waitForTimeout(150);
  assert.equal(await dockedDrawer.isVisible(), true, 'The toggle brings it back');
  assert.equal(await page.locator('#btnList').getAttribute('aria-expanded'), 'true');
  // The threshold is 900px, not "editor + list": exactly 900 still slides,
  // 901 docks.
  await page.setViewportSize({ width: 900, height: 700 });
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => document.querySelector('#app').classList.contains('docked')), false,
    '900px is still a sheet');
  assert.equal(await page.locator('#drawer').evaluate((el) => el.classList.contains('open')), false,
    'Nothing is pinned at 900px');
  await page.setViewportSize({ width: 901, height: 700 });
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => document.querySelector('#app').classList.contains('docked')), true,
    '901px pins the list');
  assert.equal(await page.locator('#drawer').isVisible(), true);
  // ---- Status bar: word count, focus mode, type --------------------------------
  await page.setViewportSize({ width: 380, height: 600 });
  await page.waitForTimeout(150);
  assert.deepEqual(await page.locator('#statusbar > *').evaluateAll((els) => els.map((el) => el.id || el.className)),
    ['btnCount', 'btnType', 'status-spacer', 'btnFocusMode'], 'Count and type on the left, focus on the right');
    // Ported count: Markdown scaffolding is not prose. 10 Latin letters + 2 CJK.
  await page.evaluate(() => window.showMarkdown('hello world 中文'));
  await page.waitForTimeout(250);
  assert.equal(await page.locator('#countValue').textContent(), '12', 'Characters: 10 Latin + 2 CJK');
  assert.match(await page.locator('#countIcon').evaluate((el) => el.innerHTML), /<line/, 'Character mode uses the hash');
  // A status-bar tooltip has no room below the bar: it opens upward, clear of
  // the control, instead of clamping on top of the numbers.
  await page.locator('#btnCount').hover();
  await page.waitForTimeout(420);
  const statusTip = await page.evaluate(() => {
    const tip = document.querySelector('#tip').getBoundingClientRect();
    const button = document.querySelector('#btnCount').getBoundingClientRect();
    return { hidden: document.querySelector('#tip').hidden, bottom: tip.bottom, top: button.top };
  });
  assert.equal(statusTip.hidden, false, 'The status-bar control still has a tooltip');
  assert.ok(statusTip.bottom <= statusTip.top, `The tooltip sits above the status bar (bottom ${statusTip.bottom} vs ${statusTip.top})`);
  await page.mouse.move(2, 2);
  await page.waitForTimeout(100);
  await page.locator('#btnCount').click();
  await page.locator('#countMenu').waitFor();
  assert.deepEqual(await page.locator('#countMenu .status-item').allTextContents(), ['By character', 'By word']);
  assert.equal(await page.locator('#countMenu .status-item').first().getAttribute('aria-checked'), 'true');
  await page.locator('#countMenu .status-item').nth(1).click();
  await page.waitForTimeout(150);
  assert.equal(await page.locator('#countValue').textContent(), '4', 'Words: 2 Latin + 2 CJK');
  assert.match(await page.locator('#countIcon').evaluate((el) => el.innerHTML), /<circle/, 'Word mode uses the whole-word icon');
  assert.equal(await page.locator('#countMenu').isVisible(), false, 'Choosing closes the menu');
  // Focus mode: toolbar and list go, the active line stays bright and centred.
  await page.locator('#btnFocusMode').click();
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => document.body.classList.contains('focus-mode')), true);
  assert.equal(await page.locator('#toolbar').isVisible(), false, 'The toolbar leaves in focus mode');
  assert.equal(await page.locator('#statusbar').isVisible(), true, 'The status bar stays so the leaf can be toggled back');
  assert.equal(await page.evaluate(() => document.querySelector('#editor > .cm-editor').style.getPropertyValue('--md-focus-opacity')), '0.5');
  assert.equal(await page.locator('#btnFocusMode').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#btnFocusMode').getAttribute('data-tip'), 'Exit focus mode', 'The tooltip says what clicking it does');
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('cm-content') ?? false), true,
    'Focus mode lands the caret back in the text');
  // A one-line note still centres its line: the editor pads the content by
  // (viewport - line) / 2, and the stylesheet's padding-block has to let that
  // through (it reads --md-focus-pad-y).
  await page.waitForTimeout(150);
  const lineCentre = await page.evaluate(() => {
    const scroller = document.querySelector('.cm-scroller').getBoundingClientRect();
    const line = document.querySelector('.cm-activeLine')?.getBoundingClientRect();
    return line ? Math.round((line.top + line.height / 2) - (scroller.top + scroller.height / 2)) : null;
  });
  assert.ok(lineCentre !== null && Math.abs(lineCentre) <= 2,
    `The active line sits at screen centre in a short note (off by ${lineCentre}px)`);
  assert.ok(parseFloat(await page.evaluate(() => getComputedStyle(document.querySelector('.cm-content')).paddingTop)) > 100,
    'Focus mode pads the content to make room for centring');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => document.body.classList.contains('focus-mode')), false, 'Esc leaves focus mode');
  assert.equal(await page.locator('#toolbar').isVisible(), true);
  assert.equal(await page.locator('#btnFocusMode').getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('#btnFocusMode').getAttribute('data-tip'), 'Focus mode', 'The tooltip returns to the way in');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.cm-content')).paddingTop), '24px',
    'Leaving focus mode restores the ordinary 24px padding');
  // The type menu: compact / comfortable, then the three sizes. No "match app"
  // option — the app has no font-size setting to match.
  await page.locator('#btnType').click();
  await page.locator('#typeMenu').waitFor();
  assert.deepEqual(await page.locator('#typeMenu .status-item').allTextContents(),
    ['Compact', 'Comfortable', 'Small', 'Medium', 'Large']);
  assert.equal(await page.locator('#typeMenu .status-item').nth(3).getAttribute('aria-checked'), 'true',
    'Medium (16px) is the default');
  await page.locator('#typeMenu .status-item').nth(4).click();
  await page.waitForTimeout(120);
  assert.equal(await page.evaluate(() => document.querySelector('#editor > .cm-editor').style.fontSize), '18px', 'Large is 18px');
  assert.equal(await page.evaluate(() => localStorage.getItem('notepad.fontSize')), '18');
  await page.locator('#btnType').click();
  await page.locator('#typeMenu .status-item').nth(1).click();
  await page.waitForTimeout(120);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#editor > .cm-editor')).getPropertyValue('--md-line-ratio').trim()),
    '2', 'Comfortable opens the line spacing to 2.0');
  assert.equal(await page.evaluate(() => localStorage.getItem('notepad.comfort')), '1');
  await page.locator('#btnType').click();
  await page.locator('#typeMenu .status-item').nth(0).click();
  await page.waitForTimeout(120);
  assert.equal(await page.evaluate(() => localStorage.getItem('notepad.comfort')), null, 'Compact clears the flag');
  // A panel reopened while focus mode was on must show the button lit: the
  // pressed state is reapplied with the label on every load, not only when
  // the button is clicked.
  await page.locator('#btnFocusMode').click();
  await page.waitForTimeout(120);
  await page.reload();
  await page.locator('.cm-content .cm-line').first().waitFor();
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => document.body.classList.contains('focus-mode')), true, 'Focus mode survives a reopen');
  assert.equal(await page.locator('#btnFocusMode').getAttribute('aria-pressed'), 'true', 'Reopened focus button is lit');
  assert.equal(await page.locator('#btnFocusMode').getAttribute('data-tip'), 'Exit focus mode');
  assert.equal(await page.evaluate(() => document.querySelector('#editor > .cm-editor').style.getPropertyValue('--md-focus-opacity')), '0.5');
  await page.locator('#btnFocusMode').click();
  await page.waitForTimeout(120);
  assert.equal(await page.locator('#btnFocusMode').getAttribute('aria-pressed'), 'false');
  assert.equal(await page.evaluate(() => localStorage.getItem('notepad.focusMode')), null, 'Leaving focus mode clears the flag');
  console.log('Notepad Chromium smoke passed: table, scoped quotes, creator groups, clipboard image, equal insets, editable tasks, find/replace, docked list and the status bar.');
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
