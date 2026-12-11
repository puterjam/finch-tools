import type * as finch from 'finch';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

interface NoteMeta {
  id: string;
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

async function atomicWrite(target: string, content: string | Buffer): Promise<void> {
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
  const notesDir = path.join(ctx.storagePath, 'notes');
  const assetsDir = path.join(ctx.storagePath, 'assets');
  const indexPath = path.join(ctx.storagePath, 'notes.json');
  const panels = new Map<string, PanelState>();
  const pending = new Map<PanelState, PendingSave>();
  let queue: Promise<unknown> = Promise.resolve();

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
    for (const state of panels.values()) if (state.ready && state !== exclude) send(state, message);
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
  const pathFor = (id: string) => path.join(notesDir, `${id}.md`);
  // A brand-new note starts as a titled blank page: the heading doubles as the
  // list title, and the empty line is where the caret lands.
  const blankNote = () => `# ${ctx.i18n.t('note.untitledHeading') || 'Untitled note'}\n\n`;
  async function readNote(index: NoteIndex, id: unknown): Promise<Note | undefined> {
    if (typeof id !== 'string' || !noteId.test(id)) return;
    const meta = index.notes.find((note) => note.id === id);
    if (!meta) return;
    const file = pathFor(id);
    try { return { ...meta, path: file, markdown: await readFile(file, 'utf8') }; }
    catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
  }
  async function createNote(index: NoteIndex, source: NoteMeta['source'], markdown: string): Promise<Note> {
    await mkdir(notesDir, { recursive: true });
    const id = randomUUID();
    const now = Date.now();
    const meta: NoteMeta = { id, source, title: titleOf(markdown), createdAt: now, updatedAt: now };
    const file = pathFor(id);
    await atomicWrite(file, markdown);
    index.notes.unshift(meta);
    if (source === 'user') index.lastNoteId = id;
    await writeIndex(index);
    broadcast({ type: 'notesChanged', notes: sorted(index) });
    return { ...meta, path: file, markdown };
  }
  async function openLast(index: NoteIndex): Promise<Note> {
    for (const id of new Set([index.lastNoteId, ...sorted(index).map((n) => n.id)])) {
      const note = await readNote(index, id);
      if (note) return note;
    }
    return createNote(index, 'user', blankNote());
  }
  async function persist(save: PendingSave): Promise<void> {
    const { owner, id, sequence, markdown } = save;
    try {
      const index = await readIndex();
      const meta = index.notes.find((n) => n.id === id);
      if (!meta) throw new Error('Note not found');
      await atomicWrite(pathFor(id), markdown);
      meta.title = titleOf(markdown);
      meta.updatedAt = Math.max(Date.now(), meta.updatedAt + 1);
      await writeIndex(index);
      send(owner, { type: 'saved', id, sequence, note: meta });
      for (const state of panels.values()) {
        if (state !== owner && state.id === id) send(state, { type: 'noteUpdated', note: { ...meta, path: pathFor(id), markdown } });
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
    const index = await readIndex();
    let note: Note | undefined;
    if (type === 'newNote') note = await createNote(index, 'user', blankNote());
    else if (type === 'openNote') note = await readNote(index, id);
    else {
      const pinned = pinnedNoteId(state);
      note = (pinned ? await readNote(index, pinned) : undefined) ?? await openLast(index);
    }
    if (!note) throw new Error('Note not found');
    if (index.lastNoteId !== note.id) {
      index.lastNoteId = note.id;
      await writeIndex(index);
    }
    state.id = note.id;
    state.ready = true;
    // Best-effort: an older host may not expose app info, and the creator
    // filter can fall back to a generic label instead of breaking the message.
    let assistant = '';
    try { assistant = (await ctx.app?.getInfo())?.assistantName ?? ''; } catch { assistant = ''; }
    send(state, {
      type: 'note',
      note,
      notes: sorted(index),
      resume: type === 'resume',
      fresh: type === 'newNote',
      // The list's creator filter names the assistant, so it never says a
      // generic "AI" that does not match this user's setup.
      assistant,
    });
  }
  async function deleteNote(state: PanelState, id: unknown): Promise<void> {
    if (typeof id !== 'string' || !noteId.test(id)) throw new Error('Note not found');
    await flushSaves();
    const index = await readIndex();
    if (!index.notes.some((note) => note.id === id)) throw new Error('Note not found');
    await rm(pathFor(id), { force: true });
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
    if (panels.has(panel.id)) return;
    const state: PanelState = { panel, ready: false, disposed: false };
    panels.set(panel.id, state);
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
        case 'deleteNote':
          // Return the job itself so a caller that awaits its message is
          // ordered after the deletion, exactly like the other handlers.
          return serial(() => deleteNote(state, message.id)).catch((error: unknown) => {
            send(state, { type: 'error', message: detail(error) });
          });
      }
    });
    const visibility = panel.onDidChangeVisibility((visible) => {
      if (visible && state.ready) send(state, { type: 'resume' });
    });
    const disposal = panel.onDidDispose(() => {
      state.disposed = true;
      panels.delete(panel.id);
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
      // Deliberately `single`, overriding the manifest's `multiple`: this button
      // is the "open the notepad" shortcut, so it reuses the panel instead of
      // stacking one more tab per click. Side-by-side notes are opened from the
      // panel launcher, which follows the manifest.
      await ctx.ui.createPanel({ instanceMode: 'single' });
    },
  }));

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
    async execute(input) {
      const response = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], isError });
      const t = (key: string, fallback: string) => ctx.i18n.t(`tool.${key}`) || fallback;
      return serial(async () => {
        await flushSaves();
        const index = await readIndex();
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
            return response(`id: ${note.id}\nsource: ${note.source}\n\n${note.markdown}`);
          }
          case 'create': {
            if (typeof input.content !== 'string' || !input.content.trim()) return response(t('contentRequired', 'Markdown content is required.'), true);
            const note = await createNote(index, 'ai', input.content);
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
            const previous = await readFile(pathFor(meta.id), 'utf8').catch(() => '');
            const content = input.action === 'edit'
              ? input.content
              : `${previous.replace(/\s*$/, '')}\n\n${input.content.trim()}\n`;
            await atomicWrite(pathFor(meta.id), content);
            meta.title = titleOf(content);
            meta.updatedAt = Math.max(Date.now(), meta.updatedAt + 1);
            await writeIndex(live);
            // Let an open editor show the new text straight away.
            for (const state of panels.values()) {
              if (!state.ready || state.id !== meta.id) continue;
              send(state, { type: 'noteUpdated', note: { ...meta, path: pathFor(meta.id), markdown: content } });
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
