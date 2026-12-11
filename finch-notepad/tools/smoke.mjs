import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activate } from '../dist/index.js';

const storagePath = await mkdtemp(join(tmpdir(), 'finch-notepad-test-'));
let openPanel, execute, composerAction, panelsOpened = 0, lastCreateOptions;
const disposable = () => ({ dispose() {} });
activate({
  storagePath, subscriptions: [], i18n: { t: () => '' },
  app: { getInfo: async () => ({ assistantName: 'Paia' }) },
  ui: { onDidOpenPanel(fn) { openPanel = fn; return disposable(); },
    async createPanel(options) { panelsOpened++; lastCreateOptions = options; return { id: 'composer-panel', payload: options?.payload }; } },
  tools: { register(tool) { execute = tool.execute; return disposable(); } },
  composerActions: { register(id, provider) { composerAction = { id, provider }; return Object.assign(disposable(), { notifyUpdate() {} }); } },
});
function panel(id, payload) {
  let receive, dispose, visible;
  const events = [];
  openPanel({ id, payload, postMessage: async (m) => { events.push(structuredClone(m)); },
    onDidReceiveMessage(fn) { receive = fn; return disposable(); },
    onDidChangeVisibility(fn) { visible = fn; return disposable(); },
    onDidDispose(fn) { dispose = fn; return disposable(); },
  });
  return { send: (type, data) => receive({ type, ...data }), last: (type) => events.findLast((m) => m.type === type),
    dispose: () => dispose(), resume: () => visible(true) };
}

try {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.finch.contributes.appPanel.instanceMode, 'multiple', 'Notepad panels open side by side');
  const a = panel('app-view'), b = panel('session-panel');
  await Promise.all([a.send('ready'), b.send('ready')]);
  const first = a.last('note').note;
  assert.equal('assistant' in a.last('note'), false, 'The creator tab is a fixed label, not the assistant name');
  assert.equal(b.last('note').note.id, first.id);
  assert.equal(b.last('note').notes.length, 1);
  a.send('save', { id: first.id, sequence: 1, markdown: '# First' });
  const markdown = '# First\n\n| A | B |\n| --- | --- |\n| 1 | 2 |';
  a.send('save', { id: first.id, sequence: 2, markdown });
  await a.send('newNote');
  const second = a.last('note').note;
  assert.notEqual(second.id, first.id);
  // A new note is a titled blank page, and the page is told it is fresh so it
  // can put the caret below the heading.
  assert.equal(second.markdown, '# Untitled note\n\n');
  assert.equal(a.last('note').fresh, true);
  assert.equal(await readFile(first.path, 'utf8'), markdown);
  assert.equal(b.last('noteUpdated').note.markdown, markdown);
  assert.equal(a.last('saved').sequence, 2);
  await execute({ action: 'create', content: '# Assistant memo' });
  assert.equal(a.last('notesChanged').notes[0].source, 'ai');
  assert.equal(a.last('note').note.id, second.id);
  b.resume();
  assert.equal(b.last('resume').type, 'resume');
  await b.send('resume');
  assert.equal(b.last('note').note.id, second.id, 'AI create must not replace last-open note');
  await b.send('openNote', { id: first.id });
  assert.equal(b.last('note').note.markdown, markdown);
  b.send('save', { id: first.id, sequence: 1, markdown: '# Saved on close' });
  b.dispose();
  const read = await execute({ action: 'read', id: first.id });
  assert.match(read.content[0].text, /Saved on close/);
  assert.match((await execute({ action: 'list' })).content[0].text, /Assistant memo · ai/);
  // Omitting the id must read the most recently updated note.
  const listed = (await execute({ action: 'list' })).content[0].text;
  const newestId = /\[([a-z0-9-]+)\]/.exec(listed)[1];
  assert.match((await execute({ action: 'read' })).content[0].text, new RegExp(`^id: ${newestId}$`, 'm'));
  assert.equal((await execute({ action: 'read', id: '../notes' })).isError, true);
  const fresh = panel('another-session');
  await fresh.send('ready');
  assert.equal(fresh.last('note').note.id, first.id);
  assert.equal(fresh.last('note').note.markdown, '# Saved on close');
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6ikAAAAASUVORK5CYII=';
  await fresh.send('pasteImage', { requestId: 1, data, mimeType: 'image/png' });
  await fresh.send('pasteImage', { requestId: 2, data, mimeType: 'image/png' });
  const url = new URL(fresh.last('pastedImage').url);
  assert.equal(url.protocol, 'finch-file:');
  assert.equal((await readFile(url.searchParams.get('path'))).toString('base64'), data);
  assert.equal((await readdir(join(storagePath, 'assets'))).length, 1);
  await fresh.send('pasteImage', { requestId: 3, data, mimeType: 'image/svg+xml' });
  assert.equal(fresh.last('pasteImageError').requestId, 3);
  // Favorites are a property of the note, not of the panel: they are written
  // to the index, broadcast to every panel, and marked in the AI's listing.
  const favTarget = fresh.last('note').notes.find((n) => n.id === second.id);
  await fresh.send('toggleFav', { id: favTarget.id, fav: true });
  assert.equal(fresh.last('notesChanged').notes.find((n) => n.id === favTarget.id).fav, true);
  assert.equal(a.last('notesChanged').notes.find((n) => n.id === favTarget.id).fav, true,
    'Every panel hears about a favorite');
  assert.equal(JSON.parse(await readFile(join(storagePath, 'notes.json'), 'utf8'))
    .notes.find((n) => n.id === favTarget.id).fav, true, 'Favorites survive on disk');
  assert.match((await execute({ action: 'list' })).content[0].text, /★/);
  await fresh.send('toggleFav', { id: favTarget.id, fav: false });
  assert.equal(fresh.last('notesChanged').notes.find((n) => n.id === favTarget.id).fav, undefined);
  assert.equal('fav' in JSON.parse(await readFile(join(storagePath, 'notes.json'), 'utf8'))
    .notes.find((n) => n.id === favTarget.id), false, 'Unfavoriting drops the flag instead of storing false');
  // A multi-instance panel can be pinned to a note through its payload; an
  // unknown or missing id falls back to the last-opened note.
  const pinned = panel('pinned', { noteId: second.id });
  await pinned.send('ready');
  assert.equal(pinned.last('note').note.id, second.id, 'payload.noteId picks the note');
  const fallback = panel('fallback', { noteId: '../nope' });
  await fallback.send('ready');
  assert.equal(fallback.last('note').notes.length > 0, true, 'A bad payload still opens a note');
  // AI edits rewrite the file, retitle the note, and tell an open panel to
  // refresh; append keeps what was there.
  const edited = await execute({ action: 'edit', id: first.id, content: '# Edited\n\nbody' });
  assert.equal(edited.isError, false);
  assert.equal(await readFile(first.path, 'utf8'), '# Edited\n\nbody');
  assert.equal(fresh.last('noteUpdated').note.markdown, '# Edited\n\nbody');
  assert.equal(fresh.last('noteUpdated').note.title, 'Edited');
  assert.equal(a.last('notesChanged').notes.find((n) => n.id === first.id).title, 'Edited');
  await execute({ action: 'append', id: first.id, content: '- more' });
  assert.equal(await readFile(first.path, 'utf8'), '# Edited\n\nbody\n\n- more\n');
  assert.equal((await execute({ action: 'edit', id: 'not-a-note', content: 'x' })).isError, true);
  assert.equal((await execute({ action: 'edit', id: first.id })).isError, true);
  assert.equal((await execute({ action: 'append', id: first.id, content: '   ' })).isError, true);
  // Deleting a note another panel has open only refreshes the list…
  const aiNote = fresh.last('note').notes.find((n) => n.source === 'ai');
  await fresh.send('deleteNote', { id: second.id });
  assert.equal(fresh.last('notesChanged').notes.some((n) => n.id === second.id), false);
  assert.equal(fresh.last('note').note.id, first.id, 'Deleting a background note keeps the open one');
  // …while deleting the open note falls back to the newest remaining one.
  await fresh.send('deleteNote', { id: first.id });
  assert.notEqual(fresh.last('note').note.id, first.id);
  assert.equal(fresh.last('note').note.id, aiNote.id);
  assert.equal(composerAction.id, 'notepad-open');
  assert.equal(typeof composerAction.provider.onClick, 'function');
  await composerAction.provider.onClick({}, {});
  assert.equal(panelsOpened, 1, 'Composer button opens the panel directly, without a menu');
  assert.equal(lastCreateOptions.instanceMode, 'single', 'The Composer button reuses the panel; side-by-side comes from the launcher');
  console.log('Notepad smoke passed: autosave/switch/close, global restore, AI provenance, image persistence, composer entry.');
} finally {
  // The debounced save queue can still be flushing when the test ends; a
  // retrying rm avoids a flaky ENOTEMPTY without hiding real failures.
  await rm(storagePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
