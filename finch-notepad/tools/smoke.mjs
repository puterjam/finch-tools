import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { activate, documentsDirFor, fileNameFor, openFolderCommand, revealCommand, xdgDocumentsDir } from '../dist/index.js';

// Notes live in `~/Documents/Finch Notepad` on purpose, so the test moves HOME
// instead of pointing production code at a special test path.
const home = await mkdtemp(join(tmpdir(), 'finch-notepad-home-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
const notesRoot = join(home, 'Documents', 'Finch Notepad');
const storagePath = join(home, 'extension-data');
await mkdir(storagePath, { recursive: true });
let openPanel, execute, composerAction, panelsOpened = 0, lastCreateOptions;
const disposable = () => ({ dispose() {} });
activate({
  storagePath, subscriptions: [], i18n: { t: () => '' }, logger: { warn() {}, info() {} },
  app: { getInfo: async () => ({ assistantName: 'Paia' }) },
  ui: { onDidOpenPanel(fn) { openPanel = fn; return disposable(); },
    async createPanel(options) { panelsOpened++; lastCreateOptions = options; return { id: 'composer-panel', payload: options?.payload }; } },
  tools: { register(tool) { execute = tool.execute; return disposable(); } },
  settingsMenu: { register() { return Object.assign(disposable(), { notifyUpdate() {} }); } },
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
  assert.equal(manifest.finch.contributes.appPanel.instanceMode, 'single', 'One notepad panel: the docked list is the way between notes');
  // The folder is real, so the tool has to ask for the two permissions that
  // make it real: writing outside app storage, and handing a file to Finder.
  assert.equal(manifest.finch.permissions.filesystem, 'readwrite');
  assert.equal(manifest.finch.permissions.shell, true);
  assert.equal(manifest.finch.contributes.settingsMenu.icon, 'settings');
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
  // The heading is the title, and the title is the file name — so a blank note
  // is `Untitled note.md` and saving "# First" renames it to `First.md`.
  assert.equal(basename(first.path), 'Untitled note.md');
  assert.equal(await readFile(join(notesRoot, 'First.md'), 'utf8'), markdown);
  assert.equal(a.last('saved').note.path, join(notesRoot, 'First.md'), 'The saved reply carries the new path');
  assert.equal(b.last('noteUpdated').note.markdown, markdown);
  assert.equal(a.last('saved').sequence, 2);
  await execute({ action: 'create', content: '# Assistant memo' });
  assert.equal(a.last('notesChanged').notes[0].source, 'ai');
  assert.equal(a.last('note').note.id, second.id);
  const memoId = a.last('notesChanged').notes.find((n) => n.source === 'ai').id;
  b.resume();
  assert.equal(b.last('resume').type, 'resume');
  await b.send('resume');
  // Resuming keeps whatever this panel was showing — the panel beside it has
  // moved on, and an AI-created memo is nobody's "current note".
  assert.equal(b.last('note').note.id, first.id, 'A resume keeps the panel’s own note');
  assert.notEqual(b.last('note').note.id, memoId, 'A resume never jumps to the AI memo');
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
  assert.equal(await readFile(join(notesRoot, 'Edited.md'), 'utf8'), '# Edited\n\nbody');
  assert.equal((await readdir(notesRoot)).includes('First.md'), false, 'Renaming the note removes the old file');
  assert.equal(fresh.last('noteUpdated').note.markdown, '# Edited\n\nbody');
  assert.equal(fresh.last('noteUpdated').note.title, 'Edited');
  assert.equal(a.last('notesChanged').notes.find((n) => n.id === first.id).title, 'Edited');
  await execute({ action: 'append', id: first.id, content: '- more' });
  assert.equal(await readFile(join(notesRoot, 'Edited.md'), 'utf8'), '# Edited\n\nbody\n\n- more\n');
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
  assert.equal(lastCreateOptions.instanceMode, 'single', 'The Composer button reuses the one panel');

  // ---- File names are the titles ------------------------------------------------
  const slashed = panel('slashed');
  await slashed.send('ready');
  await slashed.send('newNote');
  const squash = slashed.last('note').note;
  slashed.send('save', { id: squash.id, sequence: 1, markdown: '# 周会/要点: 2026\n\n正文' });
  await slashed.send('newNote');
  assert.equal(basename(slashed.last('saved').note.path), '周会 要点 2026.md',
    'Characters a filesystem rejects become spaces');
  const twin = slashed.last('note').note;
  slashed.send('save', { id: twin.id, sequence: 1, markdown: '# 周会/要点: 2026\n\n另一个' });
  await slashed.send('newNote');
  assert.equal(basename(slashed.last('saved').note.path), '周会 要点 2026-2.md', 'Two notes never share a file');
  assert.equal((await execute({ action: 'read' })).content[0].text.includes('file: '), true,
    'The AI sees which file a note lives in');

  // ---- The folder is shared with Finder ----------------------------------------
  await writeFile(join(notesRoot, '外部笔记.md'), '# 外部笔记\n\n从 Finder 新建的\n');
  await slashed.send('resume');
  const imported = slashed.last('note').notes.find((n) => n.title === '外部笔记');
  assert.ok(imported, 'A Markdown file dropped into the folder becomes a note');
  assert.equal(imported.source, 'user', 'Imported files count as the user\'s');
  await rm(join(notesRoot, '外部笔记.md'));
  await slashed.send('resume');
  assert.equal(slashed.last('note').notes.some((n) => n.title === '外部笔记'), false,
    'Deleting the file in Finder removes the row');

  // ---- Reveal in Finder ---------------------------------------------------------
  assert.deepEqual(revealCommand('/tmp/a.md', 'darwin'), { command: 'open', args: ['-R', '/tmp/a.md'] });
  assert.deepEqual(revealCommand('/tmp/a.md', 'win32'), { command: 'explorer.exe', args: ['/select,', '/tmp/a.md'] });
  assert.deepEqual(revealCommand('/tmp/a.md', 'linux'), { command: 'xdg-open', args: ['/tmp'] });
  assert.deepEqual(openFolderCommand('/tmp/notes', 'darwin'), { command: 'open', args: ['/tmp/notes'] });
  await slashed.send('reveal', { id: 'not-a-note' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(slashed.last('revealError').id, 'not-a-note', 'A failed jump is reported, not swallowed');

  // ---- Two panels, two notes ----------------------------------------------------
  // Opening a note in one panel must not drag another panel along when the host
  // resumes it: "the last note you opened" is global, the panel's own note is not.
  const left = panel('indep-left'), right = panel('indep-right');
  await left.send('ready');
  const leftNote = left.last('note').note.id;
  await right.send('ready');
  const otherNote = left.last('note').notes.find((note) => note.id !== leftNote);
  await right.send('openNote', { id: otherNote.id });
  assert.equal(right.last('note').note.id, otherNote.id);
  // The left panel moves on, which makes its note the global "last opened".
  await left.send('openNote', { id: leftNote });
  right.resume();
  await right.send('resume');
  assert.equal(right.last('note').note.id, otherNote.id, 'A resumed panel keeps the note it was showing');
  // Switching tabs re-mounts the page, which says `ready` again — that must not
  // repoint the panel at the last-opened note either.
  await right.send('ready');
  assert.equal(right.last('note').note.id, otherNote.id, 'A re-mounted panel keeps its own note');
  const indexAfter = JSON.parse(await readFile(join(storagePath, 'notes.json'), 'utf8'));
  assert.equal(indexAfter.lastNoteId, leftNote, 'A waking panel does not rewrite the last-opened note');
  // Two tabs handed the *same* id are still two panels: identity is the handle,
  // not the string the host prints on it.
  const sameA = panel('shared-id'), sameB = panel('shared-id');
  await sameA.send('ready');
  const sameNote = sameA.last('note').note.id;
  await sameB.send('ready');
  const otherInB = sameA.last('note').notes.find((note) => note.id !== sameNote);
  await sameB.send('openNote', { id: otherInB.id });
  assert.equal(sameB.last('note').note.id, otherInB.id, 'The second panel with the same id opens its own note');
  await sameA.send('ready');
  assert.equal(sameA.last('note').note.id, sameNote, 'The first panel keeps its note when ids collide');
  // A tab that is closed and re-created under the same id comes back to the
  // note it was showing, not to whatever was opened last.
  const closing = panel('reopen-id');
  await closing.send('ready');
  await closing.send('openNote', { id: otherNote.id });
  await left.send('openNote', { id: leftNote });
  closing.dispose();
  const reopened = panel('reopen-id');
  await reopened.send('ready');
  assert.equal(reopened.last('note').note.id, otherNote.id, 'A reopened tab returns to its own note');
  // The page's own memory: a brand-new handle that says "I was on X" opens X,
  // even though the global last-opened note is something else.
  const remounted = panel('brand-new-handle');
  await remounted.send('ready', { id: otherNote.id });
  assert.equal(remounted.last('note').note.id, otherNote.id, 'A re-mounted page restores the note it hands back');
  const indexAfterHint = JSON.parse(await readFile(join(storagePath, 'notes.json'), 'utf8'));
  assert.equal(indexAfterHint.lastNoteId, leftNote, 'A hint does not rewrite the last-opened note');

  // ---- Turn delivery cards ------------------------------------------------------
  // A note the AI writes is a deliverable: the card is written during the tool
  // call, so this has to happen before `execute` returns.
  const deliveries = [];
  const exec = {
    logger: { warn() {} },
    ui: { async deliver(card) { deliveries.push(structuredClone(card)); } },
  };
  await execute({ action: 'create', content: '# Carded memo' }, exec);
  const card = deliveries.at(-1);
  assert.equal(card.fileType, 'md');
  assert.match(card.id, /^note-[a-z0-9-]{1,80}$/);
  assert.equal(card.title, 'Carded memo');
  assert.match(card.description, /Carded memo\.md$/);
  assert.equal(card.payload.file, 'Carded memo.md');
  assert.ok(JSON.stringify(card.payload).length < 16 * 1024, 'The payload stays well under the 16 KiB cap');
  const cardedId = card.payload.noteId;
  // Editing the same note reuses the card instead of stacking a second one.
  await execute({ action: 'append', id: cardedId, content: '- more' }, exec);
  assert.equal(deliveries.at(-1).id, card.id, 'The same note updates the same card');
  assert.match(deliveries.at(-1).description, /已追加内容|appended|Content appended/i);
  // The capability is optional: no `deliver`, or a deliver that throws, must
  // leave the save itself untouched.
  await execute({ action: 'create', content: '# No card' });
  const failing = { logger: { warn() {} }, ui: { async deliver() { throw new Error('host said no'); } } };
  const survived = await execute({ action: 'create', content: '# Still saved' }, failing);
  assert.equal(survived.isError, false, 'A failed card never fails the tool');

  // ---- Upgrading from the old private layout ------------------------------------
  const legacyHome = await mkdtemp(join(tmpdir(), 'finch-notepad-legacy-'));
  const legacyStorage = join(legacyHome, 'extension-data');
  const legacyId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  await mkdir(join(legacyStorage, 'notes'), { recursive: true });
  await writeFile(join(legacyStorage, 'notes', `${legacyId}.md`), '# 旧记事\n\n老内容\n');
  await writeFile(join(legacyStorage, 'notes.json'), JSON.stringify({
    notes: [{ id: legacyId, title: '旧记事', source: 'user', createdAt: 1, updatedAt: 1 }],
    lastNoteId: legacyId,
  }));
  process.env.HOME = legacyHome;
  process.env.USERPROFILE = legacyHome;
  activate({
    storagePath: legacyStorage, subscriptions: [], i18n: { t: () => '' }, logger: { warn() {}, info() {} },
    app: { getInfo: async () => ({ assistantName: 'Paia' }) },
    ui: { onDidOpenPanel(fn) { openPanel = fn; return disposable(); },
      async createPanel() { return { id: 'legacy-panel' }; } },
    tools: { register() { return disposable(); } },
    settingsMenu: { register() { return disposable(); } },
    composerActions: { register() { return disposable(); } },
  });
  const upgraded = panel('upgraded');
  await upgraded.send('ready');
  assert.equal(upgraded.last('note').note.markdown, '# 旧记事\n\n老内容\n');
  assert.equal(await readFile(join(legacyHome, 'Documents', 'Finch Notepad', '旧记事.md'), 'utf8'),
    '# 旧记事\n\n老内容\n', 'Old uuid files are moved out under their title');
  await assert.rejects(readdir(join(legacyStorage, 'notes')), 'The legacy folder is cleaned up');

  // ---- Fresh install whose private storage folder was never created ---------
  // A new host hands over storagePath before anything exists there. The first
  // open used to write the note file, then die ENOENT on notes.json.<uuid>.tmp
  // — the editor showed "retry" and an empty list.
  const freshHome = await mkdtemp(join(tmpdir(), 'finch-notepad-fresh-'));
  const freshStorage = join(freshHome, 'extension-data', 'finch-notepad');
  process.env.HOME = freshHome;
  process.env.USERPROFILE = freshHome;
  activate({
    storagePath: freshStorage, subscriptions: [], i18n: { t: () => '' }, logger: { warn() {}, info() {} },
    app: { getInfo: async () => ({ assistantName: 'Paia' }) },
    ui: { onDidOpenPanel(fn) { openPanel = fn; return disposable(); },
      async createPanel() { return { id: 'fresh-panel' }; } },
    tools: { register() { return disposable(); } },
    settingsMenu: { register() { return disposable(); } },
    composerActions: { register() { return disposable(); } },
  });
  const brandNew = panel('brand-new');
  await brandNew.send('ready');
  assert.equal(brandNew.last('error'), undefined, 'No retry screen on a fresh install');
  assert.equal(brandNew.last('note').note.markdown, '# Untitled note\n\n');
  const freshIndex = JSON.parse(await readFile(join(freshStorage, 'notes.json'), 'utf8'));
  assert.equal(freshIndex.notes.length, 1, 'The index lands in a storage folder created on demand');
  assert.equal(await readFile(join(freshHome, 'Documents', 'Finch Notepad', 'Untitled note.md'), 'utf8'),
    '# Untitled note\n\n');

  // ---- Platform folder and file-name rules -------------------------------------
  // Windows device names are reserved everywhere; a note saved to CON.md used
  // to fail on Windows only.
  assert.equal(fileNameFor('CON', 'Untitled note'), 'CON-.md');
  assert.equal(fileNameFor('lpt1', 'x'), 'lpt1-.md');
  assert.equal(fileNameFor('conference notes', 'x'), 'conference notes.md', 'Only exact device names are reserved');
  assert.equal(fileNameFor('a/b:c*d?e"f<g>h|i', 'x'), 'a b c d e f g h i.md', 'Windows-illegal characters become spaces');
  assert.equal(fileNameFor('...', 'Untitled note'), 'Untitled note.md', 'Only dots falls back');
  assert.equal(fileNameFor('  trailing dots...  ', 'x'), 'trailing dots.md', 'Windows refuses trailing dots and spaces');
  // Documents lives where the platform says: XDG on Linux (localized names),
  // OneDrive-redirected on Windows when that folder actually exists.
  assert.equal(xdgDocumentsDir('XDG_DOCUMENTS_DIR="$HOME/文档"\nXDG_DOWNLOAD_DIR="$HOME/下载"\n', '/home/paia'), '/home/paia/文档');
  assert.equal(xdgDocumentsDir('XDG_DOCUMENTS_DIR="/srv/docs"\n', '/home/paia'), '/srv/docs');
  assert.equal(xdgDocumentsDir('XDG_DOWNLOAD_DIR="$HOME/dl"\n', '/home/paia'), undefined, 'No Documents entry: fall back');
  assert.equal(documentsDirFor('linux', '/home/paia', {}, '/home/paia/文档'), '/home/paia/文档');
  assert.equal(documentsDirFor('linux', '/home/paia', {}), '/home/paia/Documents');
  assert.equal(documentsDirFor('darwin', '/Users/paia', { OneDrive: '/Users/paia/OneDrive' }), '/Users/paia/Documents');
  assert.equal(documentsDirFor('win32', 'C:\\Users\\paia', { OneDrive: 'D:\\OneDrive' }, undefined, (dir) => dir === 'D:\\OneDrive\\Documents'),
    'D:\\OneDrive\\Documents', 'A redirected Documents folder wins');
  assert.equal(documentsDirFor('win32', 'C:\\Users\\paia', { OneDrive: 'D:\\OneDrive' }, undefined, () => false),
    'C:\\Users\\paia\\Documents', 'An absent OneDrive folder is ignored');
  assert.equal(documentsDirFor('win32', 'C:\\Users\\paia', { OneDriveConsumer: 'D:\\OneDriveConsumer' }, undefined, (dir) => dir.endsWith('Documents')),
    'D:\\OneDriveConsumer\\Documents', 'OneDriveConsumer is checked too');
  console.log('Notepad smoke passed: autosave/switch/close, global restore, AI provenance, image persistence, composer entry, titled files, folder sync, reveal, legacy migration, fresh install, platform rules.');
} finally {
  // The debounced save queue can still be flushing when the test ends; a
  // retrying rm avoids a flaky ENOTEMPTY without hiding real failures.
  await rm(storagePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
