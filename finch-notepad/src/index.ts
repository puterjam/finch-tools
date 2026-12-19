import type * as finch from 'finch';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

interface NoteMeta {
  id: string;
  /** File name inside the notes folder, e.g. `周会要点.md`. */
  file: string;
  title: string;
  source: 'user' | 'ai';
  createdAt: number;
  updatedAt: number;
  fav?: boolean;
}
interface NoteIndex { notes: NoteMeta[]; lastNoteId?: string }
interface Note extends NoteMeta { path: string; markdown: string }
interface PanelState { panel: finch.AppPanel; id?: string; ready: boolean; disposed: boolean }
interface PendingSave {
  owner: PanelState;
  id: string;
  markdown: string;
  sequence: number;
  timer: ReturnType<typeof setTimeout>;
}

const SAVE_DELAY = 400;
const MAX_IMAGE = 20 * 1024 * 1024;
const IMAGE_EXT = new Map([
  ['image/png', 'png'], ['image/apng', 'png'], ['image/jpeg', 'jpg'], ['image/gif', 'gif'],
  ['image/webp', 'webp'], ['image/bmp', 'bmp'], ['image/avif', 'avif'],
]);
const noteId = /^[a-z0-9-]{1,80}$/;
const hasCode = (error: unknown, code: string) => (error as NodeJS.ErrnoException | null)?.code === code;
function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function titleOf(markdown: string): string {
  const first = markdown.split('\n').find((line) => line.trim());
  if (!first) return '';
  if (first.trimStart().startsWith('![')) return first.match(/!\[([^\]]*)\]/)?.[1]?.slice(0, 80) ?? '';
  return first.trim().replace(/^[-*#>\s`]+/, '').slice(0, 80);
}

// Notes are plain Markdown files named after their title, so the folder can be
// browsed (and edited) in Finder like any other notes app. The name is derived,
// never trusted: strip what Windows rejects, collapse whitespace, keep CJK.
// Windows device names (`CON`, `NUL`, `COM1`…) are reserved in every folder and
// fail to create even with an extension attached, so those pick up a trailing
// dash instead of making the save fail.
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
export function fileNameFor(title: string, fallback: string): string {
  const cleaned = title
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '')
    .slice(0, 60)
    .replace(/[.\s]+$/, '');
  const base = WINDOWS_RESERVED.test(cleaned) ? `${cleaned}-` : cleaned;
  return `${base || fallback}.md`;
}

/** Linux keeps Documents wherever XDG says (`~/文档` in a localized setup). */
export function xdgDocumentsDir(userDirsText: string, home: string): string | undefined {
  const match = userDirsText.match(/^\s*XDG_DOCUMENTS_DIR\s*=\s*(?:"([^"]+)"|'([^']+)'|(\S+))\s*$/m);
  const raw = match?.[1] ?? match?.[2] ?? match?.[3];
  if (!raw) return undefined;
  const expanded = raw.replace(/^\$HOME(?=$|\/)/, home);
  return path.isAbsolute(expanded) ? expanded : undefined;
}
function readXdgDocuments(home: string): string | undefined {
  try {
    const base = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
    return xdgDocumentsDir(readFileSync(path.join(base, 'user-dirs.dirs'), 'utf8'), home);
  } catch { return undefined; }
}

/** The folder Documents actually lives in, per platform. Windows can have it
    redirected into OneDrive (Known Folder Move) — writing to the old
    `%USERPROFILE%\Documents` would succeed silently and be invisible in
    Explorer, so prefer the redirected folder when it is really there. */
export function documentsDirFor(
  platform: string,
  home: string,
  env: NodeJS.ProcessEnv,
  xdgDocuments?: string,
  dirExists: (dir: string) => boolean = (dir) => existsSync(dir),
): string {
  if (platform === 'win32') {
    // Join with win32 rules so the choice is testable off-Windows too; in
    // production `platform` is `process.platform`, where they coincide.
    const winJoin = (...parts: string[]) => path.win32.join(...parts);
    for (const root of [env.OneDrive, env.OneDriveConsumer]) {
      if (!root) continue;
      const dir = winJoin(root, 'Documents');
      if (dirExists(dir)) return dir;
    }
    return winJoin(home, 'Documents');
  }
  if (platform === 'linux' && xdgDocuments) return xdgDocuments;
  return path.join(home, 'Documents');
}

/** `周会.md`, then `周会-2.md`, … — never two notes on one file. */
function uniqueFileName(notes: NoteMeta[], name: string, exceptId?: string): string {
  const base = name.replace(/\.md$/i, '');
  const used = new Set(notes
    .filter((note) => note.id !== exceptId && note.file)
    .map((note) => note.file.toLowerCase()));
  let candidate = `${base}.md`;
  for (let index = 2; used.has(candidate.toLowerCase()); index += 1) candidate = `${base}-${index}.md`;
  return candidate;
}

/** True when two paths are the same file (case-only rename on macOS). */
async function sameFile(a: string, b: string): Promise<boolean> {
  try {
    const [left, right] = await Promise.all([stat(a), stat(b)]);
    return left.ino === right.ino && left.dev === right.dev;
  } catch { return false; }
}

/** The command that shows a file in Finder / Explorer / the Linux file manager. */
export function revealCommand(file: string, platform: string = process.platform): { command: string; args: string[] } {
  if (platform === 'darwin') return { command: 'open', args: ['-R', file] };
  if (platform === 'win32') return { command: 'explorer.exe', args: ['/select,', file] };
  return { command: 'xdg-open', args: [path.dirname(file)] };
}

/** The command that opens a folder in Finder / Explorer / the Linux file manager. */
export function openFolderCommand(dir: string, platform: string = process.platform): { command: string; args: string[] } {
  if (platform === 'win32') return { command: 'explorer.exe', args: [dir] };
  if (platform === 'darwin') return { command: 'open', args: [dir] };
  return { command: 'xdg-open', args: [dir] };
}

function spawn(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(command, args, (error) => (error ? reject(error) : resolve()));
  });
}

function reveal(file: string): Promise<void> {
  const { command, args } = revealCommand(file);
  return spawn(command, args);
}

function openFolder(dir: string): Promise<void> {
  const { command, args } = openFolderCommand(dir);
  return spawn(command, args);
}

async function atomicWrite(target: string, content: string | Buffer): Promise<void> {
  // A fresh install (or a dev build that hands over a storage path before
  // creating it) has no private-storage directory yet; the very first write
  // — notes.json — would die with ENOENT after the note file already landed,
  // leaving the editor stuck on "retry". mkdir is recursive and a no-op once
  // the folder exists.
  await mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, content, { mode: 0o600 });
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

export function activate(ctx: finch.MiniToolContext): void {
  // Best effort only, so even the first lifecycle log has somewhere to land;
  // real writes rely on atomicWrite creating its own parent.
  void mkdir(ctx.storagePath, { recursive: true }).catch(() => {});
  // Notes live where a person can actually find them: a plain folder of
  // `<标题>.md` files in Documents. The index (ids, creator, favorites) stays
  // in the app's private storage, so nothing about the folder has to be
  // understood by other apps.
  const home = homedir();
  const documents = documentsDirFor(process.platform, home, process.env, process.platform === 'linux' ? readXdgDocuments(home) : undefined);
  const notesRoot = path.join(documents, 'Finch Notepad');
  const legacyDir = path.join(ctx.storagePath, 'notes');
  const assetsDir = path.join(ctx.storagePath, 'assets');
  const indexPath = path.join(ctx.storagePath, 'notes.json');
  const untitledFile = () => ctx.i18n.t('note.untitledHeading') || 'Untitled note';
  // One state per open panel *object*. Hosts have been seen handing two tabs the
  // same id, so the id is not an identity — the handle is. `remembered` covers
  // the other direction: a tab that is closed and re-created under the same id
  // should still come back to its own note rather than "the last one".
  const panels = new Set<PanelState>();
  const registry = new Map<object, PanelState>();
  const remembered = new Map<string, string>();
  const pending = new Map<PanelState, PendingSave>();
  let queue: Promise<unknown> = Promise.resolve();
  // A panel lifecycle log, rolled at 64KB. Tab switching is a host behaviour we
  // cannot see from here, so the one place to look when a panel opens on the
  // wrong note is this file.
  const debugPath = path.join(ctx.storagePath, 'panel-debug.log');
  function debug(event: string): void {
    const line = `${new Date().toISOString()} ${event}\n`;
    void appendFile(debugPath, line).catch(() => {});
  }
  // Keep the log from growing forever: a fresh start after 64KB is plenty to
  // see one tab switch.
  void stat(debugPath)
    .then((info) => (info.size > 64 * 1024 ? writeFile(debugPath, '') : undefined))
    .catch(() => {});
  function remember(panelId: string, noteId: string): void {
    remembered.delete(panelId);
    remembered.set(panelId, noteId);
    while (remembered.size > 20) remembered.delete(remembered.keys().next().value as string);
  }

  // One store, independent of Session/Space. File + index changes and reads
  // run in order; a slow or unmounted webview never holds this queue open.
  function serial<T>(job: () => Promise<T>): Promise<T> {
    const result = queue.then(job);
    queue = result.catch(() => {});
    return result;
  }
  function send(state: PanelState, message: object): void {
    if (!state.disposed) void state.panel.postMessage(message).catch(() => {});
  }
  function broadcast(message: object, exclude?: PanelState): void {
    for (const state of panels) if (state.ready && state !== exclude) send(state, message);
  }
  async function readIndex(): Promise<NoteIndex> {
    let stored: string;
    try { stored = await readFile(indexPath, 'utf8'); }
    catch (error) { if (hasCode(error, 'ENOENT')) return { notes: [] }; throw error; }
    const index = JSON.parse(stored) as NoteIndex;
    if (!index || !Array.isArray(index.notes)) throw new Error('Invalid note index');
    return index;
  }
  const writeIndex = (index: NoteIndex) => atomicWrite(indexPath, JSON.stringify(index, null, 2));
  const sorted = (index: NoteIndex) => [...index.notes].sort((a, b) => b.updatedAt - a.updatedAt);
  const fileOf = (meta: NoteMeta) => path.join(notesRoot, meta.file);
  async function ensureRoot(): Promise<void> { await mkdir(notesRoot, { recursive: true }); }
  // A brand-new note starts as a titled blank page: the heading doubles as the
  // list title, and the empty line is where the caret lands.
  const blankNote = () => `# ${untitledFile()}\n\n`;
  // Older builds kept `notes/<uuid>.md` in private storage. Move those out to
  // readable file names once, before anything reads a note.
  async function migrate(index: NoteIndex): Promise<void> {
    if (!index.notes.some((note) => !note.file)) return;
    await ensureRoot();
    for (const meta of index.notes) {
      if (meta.file) continue;
      const name = uniqueFileName(index.notes, fileNameFor(meta.title, untitledFile()), meta.id);
      const target = path.join(notesRoot, name);
      try { await rename(path.join(legacyDir, `${meta.id}.md`), target); }
      catch (error) {
        if (!hasCode(error, 'ENOENT')) throw error;
        // The old file is already gone; an empty page beats a lost list row.
        await atomicWrite(target, blankNote());
      }
      meta.file = name;
    }
    await writeIndex(index);
    await rm(legacyDir, { recursive: true, force: true }).catch(() => {});
  }
  let prepared: Promise<void> | undefined;
  function prepare(): Promise<void> {
    prepared ??= readIndex().then(migrate).catch((error: unknown) => {
      prepared = undefined;
      throw error;
    });
    return prepared;
  }
  // The folder is editable by other apps: files added in Finder show up as
  // notes, files deleted there leave the list. Returns true when the index
  // changed, so callers can skip a second write.
  async function syncFolder(index: NoteIndex): Promise<boolean> {
    let entries;
    try { entries = await readdir(notesRoot, { withFileTypes: true }); }
    catch (error) { if (hasCode(error, 'ENOENT')) return false; throw error; }
    const onDisk = new Map(entries
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && /\.md$/i.test(entry.name))
      .map((entry) => [entry.name.toLowerCase(), entry.name]));
    const kept = new Set<string>();
    const next: NoteMeta[] = [];
    let changed = false;
    for (const meta of index.notes) {
      const actual = meta.file ? onDisk.get(meta.file.toLowerCase()) : undefined;
      if (!actual || kept.has(actual.toLowerCase())) { changed = true; continue; }
      kept.add(actual.toLowerCase());
      if (actual !== meta.file) { meta.file = actual; changed = true; }
      next.push(meta);
    }
    for (const [key, name] of onDisk) {
      if (kept.has(key)) continue;
      kept.add(key);
      const full = path.join(notesRoot, name);
      const info = await stat(full).catch(() => undefined);
      if (!info) continue;
      const markdown = await readFile(full, 'utf8').catch(() => '');
      next.push({
        id: randomUUID(),
        file: name,
        title: titleOf(markdown) || name.replace(/\.md$/i, ''),
        source: 'user',
        createdAt: info.birthtimeMs || info.mtimeMs,
        updatedAt: info.mtimeMs,
      });
      changed = true;
    }
    if (!changed) return false;
    index.notes = next;
    if (index.lastNoteId && !next.some((note) => note.id === index.lastNoteId)) {
      index.lastNoteId = [...next].sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id;
    }
    await writeIndex(index);
    return true;
  }
  async function readNote(index: NoteIndex, id: unknown): Promise<Note | undefined> {
    if (typeof id !== 'string' || !noteId.test(id)) return;
    const meta = index.notes.find((note) => note.id === id);
    if (!meta || !meta.file) return;
    const file = fileOf(meta);
    try { return { ...meta, path: file, markdown: await readFile(file, 'utf8') }; }
    catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
  }
  async function createNote(index: NoteIndex, source: NoteMeta['source'], markdown: string): Promise<Note> {
    await ensureRoot();
    const id = randomUUID();
    const now = Date.now();
    const title = titleOf(markdown);
    const file = uniqueFileName(index.notes, fileNameFor(title, untitledFile()));
    const meta: NoteMeta = { id, file, source, title, createdAt: now, updatedAt: now };
    const target = path.join(notesRoot, file);
    await atomicWrite(target, markdown);
    index.notes.unshift(meta);
    if (source === 'user') index.lastNoteId = id;
    await writeIndex(index);
    broadcast({ type: 'notesChanged', notes: sorted(index) });
    return { ...meta, path: target, markdown };
  }
  async function openLast(index: NoteIndex): Promise<Note> {
    for (const id of new Set([index.lastNoteId, ...sorted(index).map((n) => n.id)])) {
      const note = await readNote(index, id);
      if (note) return note;
    }
    return createNote(index, 'user', blankNote());
  }
  /** Write a note's Markdown, keeping its file name in step with its title. */
  async function writeNote(index: NoteIndex, meta: NoteMeta, markdown: string): Promise<string> {
    await ensureRoot();
    const name = uniqueFileName(index.notes, fileNameFor(titleOf(markdown), untitledFile()), meta.id);
    const target = path.join(notesRoot, name);
    const previous = meta.file ? fileOf(meta) : '';
    await atomicWrite(target, markdown);
    // Writing the new name first and unlinking the old one afterwards never
    // leaves a moment where the note has no file. `sameFile` covers a rename
    // that only changes letter case on a case-insensitive disk.
    if (previous && previous !== target && !(await sameFile(previous, target))) {
      await rm(previous, { force: true });
    }
    meta.file = name;
    meta.title = titleOf(markdown);
    meta.updatedAt = Math.max(Date.now(), meta.updatedAt + 1);
    return target;
  }
  async function persist(save: PendingSave): Promise<void> {
    const { owner, id, sequence, markdown } = save;
    try {
      const index = await readIndex();
      const meta = index.notes.find((n) => n.id === id);
      if (!meta) throw new Error('Note not found');
      const target = await writeNote(index, meta, markdown);
      await writeIndex(index);
      // `path` rides along: renaming the file on a title change must not leave
      // the page quoting a path that no longer exists.
      send(owner, { type: 'saved', id, sequence, note: { ...meta, path: target } });
      for (const state of panels) {
        if (state !== owner && state.id === id) send(state, { type: 'noteUpdated', note: { ...meta, path: target, markdown } });
      }
      broadcast({ type: 'notesChanged', notes: sorted(index) });
    } catch (error) {
      send(owner, { type: 'saveError', id, sequence, message: detail(error) });
      throw error;
    }
  }
  function takeSave(owner: PanelState): PendingSave | undefined {
    const save = pending.get(owner);
    if (save) { clearTimeout(save.timer); pending.delete(owner); }
    return save;
  }
  async function flushSaves(): Promise<void> {
    for (const owner of pending.keys()) {
      const save = takeSave(owner);
      if (save) await persist(save);
    }
  }
  function scheduleSave(owner: PanelState, id: string, markdown: string, sequence: number): void {
    takeSave(owner);
    const save: PendingSave = {
      owner, id, markdown, sequence,
      timer: setTimeout(() => {
        if (pending.get(owner) !== save) return;
        takeSave(owner);
        void serial(() => persist(save)).catch(() => {});
      }, SAVE_DELAY),
    };
    pending.set(owner, save);
  }
  // A panel can be opened pinned to one note (`payload.noteId`). Anything else —
  // no payload, an unknown id — falls back to "the note you were last in", which
  // is what every fresh instance of a multi-instance panel should show.
  function pinnedNoteId(state: PanelState): string | undefined {
    const payload = state.panel.payload as { noteId?: unknown } | null | undefined;
    const id = payload?.noteId;
    return typeof id === 'string' && noteId.test(id) ? id : undefined;
  }
  async function showNote(state: PanelState, type: string, id?: unknown): Promise<void> {
    await flushSaves();
    await prepare();
    const index = await readIndex();
    if (type !== 'newNote') await syncFolder(index);
    // What this panel was showing before it asked again. The host re-mounts the
    // page on a tab switch, and the page then says `ready` — not `resume` — so
    // "keep what I had" cannot key off the message type.
    const previous = state.id;
    const panelId = state.panel.id;
    let note: Note | undefined;
    // True only when this panel had nothing of its own to restore and asked for
    // the global "last note" — the one case allowed to move that pointer.
    let fromLast = false;
    if (type === 'newNote') note = await createNote(index, 'user', blankNote());
    else if (type === 'openNote') note = await readNote(index, id);
    else {
      const pinned = pinnedNoteId(state);
      // A panel that is already showing something keeps showing it: with two
      // notepads open, "the last note you opened anywhere" belongs to the other
      // tab, not this one. A tab re-created under an id we have seen before gets
      // its own note back from `remembered`; a page that survived a re-mount
      // hands back the id it was showing; only a genuinely new panel asks for
      // the global "last note".
      note = (pinned ? await readNote(index, pinned) : undefined)
        ?? (previous ? await readNote(index, previous) : undefined)
        ?? (type === 'ready' && id !== undefined ? await readNote(index, id) : undefined)
        ?? (remembered.has(panelId) ? await readNote(index, remembered.get(panelId)) : undefined);
      if (!note) { note = await openLast(index); fromLast = true; }
    }
    if (!note) throw new Error('Note not found');
    // Only a deliberate choice (or a panel with nothing to restore) moves the
    // shared "last note"; a panel waking up must not rewrite where a new one
    // would start.
    if ((type === 'newNote' || type === 'openNote' || fromLast) && index.lastNoteId !== note.id) {
      index.lastNoteId = note.id;
      await writeIndex(index);
    }
    state.id = note.id;
    state.ready = true;
    remember(panelId, note.id);
    debug(`show type=${type} panel=${panelId} prev=${previous ?? '-'} -> ${note.id}`);
    send(state, {
      type: 'note',
      note,
      notes: sorted(index),
      resume: type === 'resume',
      fresh: type === 'newNote',
    });
  }
  async function deleteNote(state: PanelState, id: unknown): Promise<void> {
    if (typeof id !== 'string' || !noteId.test(id)) throw new Error('Note not found');
    await flushSaves();
    await prepare();
    const index = await readIndex();
    const meta = index.notes.find((note) => note.id === id);
    if (!meta) throw new Error('Note not found');
    await rm(fileOf(meta), { force: true });
    for (const [panelId, noteId] of remembered) if (noteId === id) remembered.delete(panelId);
    index.notes = index.notes.filter((note) => note.id !== id);
    if (index.lastNoteId === id) index.lastNoteId = sorted(index)[0]?.id;
    await writeIndex(index);
    broadcast({ type: 'notesChanged', notes: sorted(index) }, state);
    if (state.id === id) {
      // The open editor can't keep pointing at a deleted file: fall back to the
      // newest remaining note, or start a fresh one when nothing is left.
      const next = sorted(index)[0];
      await showNote(state, next ? 'openNote' : 'newNote', next?.id);
    } else {
      send(state, { type: 'notesChanged', notes: sorted(index) });
    }
  }
  async function setFavorite(id: unknown, fav: unknown): Promise<void> {
    if (typeof id !== 'string' || !noteId.test(id)) throw new Error('Note not found');
    const index = await readIndex();
    const meta = index.notes.find((note) => note.id === id);
    if (!meta) throw new Error('Note not found');
    // Absent means "not a favorite": keeping the flag off the record keeps the
    // index tidy and lets older indexes load unchanged.
    if (fav === true) meta.fav = true; else delete meta.fav;
    await writeIndex(index);
    // Everyone, sender included: the mark reflects what was written, not what
    // the click hoped for.
    broadcast({ type: 'notesChanged', notes: sorted(index) });
  }
  async function revealNote(state: PanelState, id: unknown): Promise<void> {
    if (typeof id !== 'string' || !noteId.test(id)) throw new Error('Note not found');
    await flushSaves();
    await prepare();
    const index = await readIndex();
    const meta = index.notes.find((note) => note.id === id);
    if (!meta) throw new Error('Note not found');
    await reveal(fileOf(meta));
    send(state, { type: 'revealed', id });
  }
  async function pasteImage(state: PanelState, message: Record<string, unknown>): Promise<void> {
    const { requestId, data, mimeType } = message;
    try {
      const ext = IMAGE_EXT.get(String(mimeType).toLowerCase());
      if (!ext || typeof data !== 'string' || !data || data.length > Math.ceil(MAX_IMAGE / 3) * 4) {
        throw new Error('Unsupported image or image larger than 20 MB.');
      }
      const bytes = Buffer.from(data, 'base64');
      if (!bytes.length || bytes.length > MAX_IMAGE || bytes.toString('base64') !== data) throw new Error('Invalid image data.');
      const digest = createHash('sha256').update(bytes).digest('hex');
      await mkdir(assetsDir, { recursive: true });
      const target = path.join(assetsDir, `${digest}.${ext}`);
      await atomicWrite(target, bytes);
      // encodeURIComponent leaves parentheses intact; escape them for Markdown links.
      const encoded = encodeURIComponent(target).replace(/[()]/g, (c) => c === '(' ? '%28' : '%29');
      send(state, { type: 'pastedImage', requestId, url: `finch-file://local?path=${encoded}` });
    } catch (error) {
      send(state, { type: 'pasteImageError', requestId, message: detail(error) });
    }
  }

  ctx.subscriptions.push(ctx.ui.onDidOpenPanel((panel) => {
    if (registry.has(panel)) return;
    const state: PanelState = { panel, ready: false, disposed: false };
    registry.set(panel, state);
    panels.add(state);
    debug(`open id=${panel.id} view=${panel.view ?? '-'} notes=${remembered.size}`);
    const open = (type: string, id?: unknown) => serial(() => showNote(state, type, id)).catch((error: unknown) => {
      send(state, { type: 'error', message: detail(error), resume: type === 'resume' });
    });
    const messages = panel.onDidReceiveMessage((raw) => {
      if (!raw || typeof raw !== 'object') return;
      const message = raw as Record<string, unknown>;
      switch (message.type) {
        case 'ready': case 'newNote': case 'openNote': case 'resume': return open(message.type, message.id);
        case 'save':
          if (state.id && message.id === state.id && typeof message.markdown === 'string'
            && typeof message.sequence === 'number') {
            scheduleSave(state, state.id, message.markdown, message.sequence);
          }
          break;
        case 'pasteImage': if (state.ready) return pasteImage(state, message); break;
        case 'toggleFav':
          return serial(() => setFavorite(message.id, message.fav)).catch((error: unknown) => {
            send(state, { type: 'error', message: detail(error) });
          });
        case 'reveal':
          // Showing the file in Finder is the point of a real folder: failure
          // has to reach the row that asked, not disappear into a console.
          return serial(() => revealNote(state, message.id)).catch((error: unknown) => {
            send(state, { type: 'revealError', id: message.id, message: detail(error) });
          });
        case 'deleteNote':
          // Return the job itself so a caller that awaits its message is
          // ordered after the deletion, exactly like the other handlers.
          return serial(() => deleteNote(state, message.id)).catch((error: unknown) => {
            send(state, { type: 'error', message: detail(error) });
          });
      }
    });
    const visibility = panel.onDidChangeVisibility((visible) => {
      debug(`visible=${visible} panel=${panel.id} note=${state.id ?? '-'}`);
      if (visible && state.ready) send(state, { type: 'resume' });
    });
    const disposal = panel.onDidDispose(() => {
      state.disposed = true;
      panels.delete(state);
      registry.delete(panel);
      debug(`dispose panel=${panel.id} note=${state.id ?? '-'}`);
      messages.dispose();
      visibility.dispose();
      disposal.dispose();
      const save = takeSave(state);
      if (save) void serial(() => persist(save)).catch(() => {});
    });
  }));

  // One-click way in from the Composer. It opens the same global Panel App the
  // sidebar launches, so the memo you were reading is the one that appears —
  // no note picker, no Session scoping.
  ctx.subscriptions.push(ctx.composerActions.register('notepad-open', {
    async onClick() {
      // One panel, always: the list is a column inside it, so there is nothing
      // to gain from a second tab. Both entry points reuse the open one.
      await ctx.ui.createPanel({ instanceMode: 'single' });
    },
  }));

  // The folder is the durable thing here, so the way in is a menu row that
  // opens it — in the Toolcase card and in the session header alike. Guarded:
  // a host without settings menus still gets a working notepad.
  const settingsMenu = ctx.settingsMenu;
  if (settingsMenu) ctx.subscriptions.push(settingsMenu.register({
    async getMenu() {
      const home = homedir();
      const shown = notesRoot.startsWith(home) ? `~${notesRoot.slice(home.length)}` : notesRoot;
      return [{
        id: 'open-folder',
        label: ctx.i18n.t('settings.openFolder') || 'Open notes folder',
        description: shown,
        iconName: 'folder-open',
      }];
    },
    async execute(_context, itemId) {
      if (itemId !== 'open-folder') return;
      await ensureRoot();
      await openFolder(notesRoot);
    },
  }));

  // A note the AI wrote is a deliverable: show it as a card in the turn that
  // produced it. `exec.ui.deliver` is newer than the SDK this package builds
  // against, so it is probed structurally — an older host simply gets no card,
  // and a card failure never turns a saved note into a failed tool call.
  type DeliveryCard = {
    id: string; title: string; description?: string; fileType?: string; payload?: unknown;
  };
  async function deliverNote(exec: unknown, meta: NoteMeta, kind: 'created' | 'updated' | 'appended'): Promise<void> {
    const ui = (exec as { ui?: { deliver?: unknown } } | undefined)?.ui;
    const deliver = typeof ui?.deliver === 'function' ? (ui.deliver as (card: DeliveryCard) => Promise<unknown>).bind(ui) : undefined;
    if (!deliver) return;
    const label = ctx.i18n.t(`deliver.${kind}`) || `Note ${kind}`;
    try {
      await deliver({
        // Stable per note: two edits of the same note in one turn update the
        // same card instead of stacking two.
        id: `note-${meta.id}`,
        title: (meta.title || untitledFile()).slice(0, 200),
        description: `${label} · ${meta.file}`.slice(0, 1000),
        fileType: 'md',
        // Opening context for the panel only; never model context, so no body.
        payload: { noteId: meta.id, file: meta.file, path: fileOf(meta) },
      });
    } catch (error) {
      ctx.logger.warn(`notepad delivery skipped: ${detail(error)}`);
    }
  }

  ctx.subscriptions.push(ctx.tools.register({
    name: 'notepad_note',
    title: 'Notepad',
    description: `Read, create or edit quick notes for the user. Notes are shared across all Sessions.
action:
  list — list notes by last update, with their IDs and creators
  read — read a note by ID; omit id = the most recently updated note
  create — save Markdown as a new AI-created note without switching the user's editor
  edit — replace a note's whole Markdown (requires id and content); read it first and keep the parts you were not asked to change
  append — add Markdown to the end of an existing note (requires id and content); safer than edit when the user may be typing
An open editor refreshes itself, unless the user has unsaved keystrokes in it.`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'read', 'create', 'edit', 'append'] },
        id: { type: 'string', description: 'Note ID for read/edit/append. Omit id on read = the most recently updated note.' },
        content: { type: 'string', description: 'Markdown to save; required for create/edit/append' },
      },
      required: ['action'],
    },
    risk: 'low',
    async execute(input, exec) {
      const response = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], isError });
      const t = (key: string, fallback: string) => ctx.i18n.t(`tool.${key}`) || fallback;
      return serial(async () => {
        await flushSaves();
        await prepare();
        const index = await readIndex();
        // The folder is shared with other apps, so the AI sees what is on disk
        // right now, not what was there when a panel last opened.
        await syncFolder(index);
        const untitled = t('untitled', 'Untitled');
        switch (input.action) {
          case 'list': {
            const lines = sorted(index).map((n) => `- [${n.id}]${n.fav ? ' ★' : ''} ${n.title || untitled} · ${n.source} · ${new Date(n.updatedAt).toISOString()}`);
            return response(lines.join('\n') || t('empty', 'No notes yet.'));
          }
          case 'read': {
            const id = input.id ?? sorted(index)[0]?.id;
            if (id === undefined) return response(t('empty', 'No notes yet.'));
            const note = await readNote(index, id);
            if (!note) return response(t('notFound', 'Note not found.'), true);
            return response(`id: ${note.id}\nfile: ${note.file}\nsource: ${note.source}\n\n${note.markdown}`);
          }
          case 'create': {
            if (typeof input.content !== 'string' || !input.content.trim()) return response(t('contentRequired', 'Markdown content is required.'), true);
            const note = await createNote(index, 'ai', input.content);
            await deliverNote(exec, note, 'created');
            return response(t('created', 'Created AI note "{title}" ({id}).').replace('{id}', () => note.id).replace('{title}', () => note.title || untitled));
          }
          case 'edit':
          case 'append': {
            if (typeof input.id !== 'string' || !noteId.test(input.id)) {
              return response(t('idRequired', 'A note id is required for edit/append.'), true);
            }
            if (typeof input.content !== 'string' || !input.content.trim()) {
              return response(t('contentRequired', 'Markdown content is required.'), true);
            }
            // A debounced save may still be in flight; write it first so the
            // edit is not silently overwritten a moment later.
            await flushSaves();
            const live = await readIndex();
            const meta = live.notes.find((note) => note.id === input.id);
            if (!meta) return response(t('notFound', 'Note not found.'), true);
            const previous = await readFile(meta.file ? fileOf(meta) : '', 'utf8').catch(() => '');
            const content = input.action === 'edit'
              ? input.content
              : `${previous.replace(/\s*$/, '')}\n\n${input.content.trim()}\n`;
            const path = await writeNote(live, meta, content);
            await writeIndex(live);
            await deliverNote(exec, meta, input.action === 'edit' ? 'updated' : 'appended');
            // Let an open editor show the new text straight away.
            for (const state of panels) {
              if (!state.ready || state.id !== meta.id) continue;
              send(state, { type: 'noteUpdated', note: { ...meta, path, markdown: content } });
            }
            broadcast({ type: 'notesChanged', notes: sorted(live) });
            const key = input.action === 'edit' ? 'updated' : 'appended';
            const fallback = input.action === 'edit' ? 'Updated "{title}".' : 'Appended to "{title}".';
            return response(t(key, fallback).replace('{title}', () => meta.title || untitled));
          }
          default: return response('Unknown action.', true);
        }
      });
    },
  }));
}
