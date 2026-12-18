import type { WebviewBridgeApi } from 'finch';

declare global { interface Window { finch?: WebviewBridgeApi } }
type Editor = ReturnType<typeof window.MarkdownCodeMirror.create>;
type Selection = NonNullable<ReturnType<Editor['getSelection']>>;
interface Meta { id: string; file?: string; title: string; source: 'user' | 'ai'; updatedAt: number; fav?: boolean }
interface Note extends Meta { path: string; markdown: string }

const copy = {
  zh: { app: '记事本', untitled: '无标题', saved: '已保存', saving: '保存中…', error: '操作失败，可重试', list: '打开记事', all: '全部', tabMine: '我的', tabBy: '由Finch创建', favTab: '收藏', emptyList: '这里还没有记事', new: '新建记事', close: '关闭', delete: '删除记事', deleteConfirm: '确认删除', deleteFailed: '删除失败，可重试', reveal: '在文件夹中显示', revealFailed: '无法打开文件夹', revealStale: '没有响应：记事本可能还没重新加载，去工具箱里启用后再试', quote: '引用到输入框', chat: '引用到新对话', quoteFailed: '无法加入输入框', pasteFailed: '图片粘贴失败', pasting: '正在保存图片…', editor: 'Markdown 编辑器', loading: '正在打开…', retry: '重试', fav: '收藏', unfav: '取消收藏', favList: '收藏夹', favEmpty: '还没有收藏的记事', find: '查找替换（⌃⌥F）', countChar: '按字符', countWord: '按词组', countMenu: '字数统计', countTipChar: '按字符统计 {total} · 非英文 {nonEnglish} · 英文 {english}', countTipWord: '按词组统计 {total} · 非英文 {nonEnglish} · 英文 {english}', focusOn: '专注模式', focusOff: '退出专注模式', typeMenu: '字号与行距', typeCompact: '紧凑', typeComfort: '舒适', sizeAuto: '跟随界面', sizeSmall: '小', sizeMedium: '中', sizeLarge: '大' },
  en: { app: 'Notepad', untitled: 'Untitled', saved: 'Saved', saving: 'Saving…', error: 'Could not complete the operation', list: 'Open note', all: 'All', tabMine: 'Mine', tabBy: 'By Finch', favTab: 'Starred', emptyList: 'No notes here yet', new: 'New note', close: 'Close', delete: 'Delete note', deleteConfirm: 'Delete', deleteFailed: 'Could not delete — try again', reveal: 'Show in folder', revealFailed: 'Could not open the folder', revealStale: 'No answer — Notepad may not be reloaded yet. Enable it in Toolcase and try again.', quote: 'Quote in composer', chat: 'Quote in a new chat', quoteFailed: 'Could not add the quote', pasteFailed: 'Could not paste the image', pasting: 'Saving image…', editor: 'Markdown editor', loading: 'Opening…', retry: 'Retry', fav: 'Add to favorites', unfav: 'Remove from favorites', favList: 'Favorites', favEmpty: 'No favorites yet', find: 'Find and replace (Ctrl+Alt+F)', countChar: 'By character', countWord: 'By word', countMenu: 'Word count', countTipChar: 'Characters {total} · non-English {nonEnglish} · English {english}', countTipWord: 'Words {total} · non-English {nonEnglish} · English {english}', focusOn: 'Focus mode', focusOff: 'Exit focus mode', typeMenu: 'Type size and spacing', typeCompact: 'Compact', typeComfort: 'Comfortable', sizeAuto: 'Match app', sizeSmall: 'Small', sizeMedium: 'Medium', sizeLarge: 'Large' },
};
let lang: keyof typeof copy = 'zh';
let locale = 'zh-CN';
let scope = '';
const t = (key: keyof typeof copy.en) => copy[lang][key];
const api = window.finch;
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const editorRoot = byId('editor');
const toolbar = byId('toolbar');
const listButton = byId<HTMLButtonElement>('btnList');
const newButton = byId<HTMLButtonElement>('btnNew');
const drawer = byId('drawer');
const backdrop = byId('drawerBackdrop');
const drawerList = byId('drawerList');
const drawerTabs = byId('drawerTabs');
const retry = byId<HTMLButtonElement>('retry');
const popup = byId<HTMLButtonElement>('quotePopup');
const quoteLabel = byId('quoteLabel');
const favButton = byId<HTMLButtonElement>('btnFav');
const findButton = byId<HTMLButtonElement>('btnFind');
const favMenu = byId('favMenu');
const tip = byId('tip');
const statusbar = byId('statusbar');
const countButton = byId<HTMLButtonElement>('btnCount');
const countIcon = byId('countIcon');
const countValue = byId('countValue');
const focusButton = byId<HTMLButtonElement>('btnFocusMode');
const typeButton = byId<HTMLButtonElement>('btnType');
const countMenu = byId('countMenu');
const typeMenu = byId('typeMenu');

// ---- Status-bar state (word count, focus, type) ---------------------------
// Everything the writing desk remembers lives beside the note's own prefs:
// small, local, and tolerating a host where storage is unavailable.
function stored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function store(key: string, value: string | null): void {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* storage may be unavailable */ }
}
type CountMode = 'character' | 'word';
let countMode: CountMode = stored('notepad.countMode') === 'word' ? 'word' : 'character';
let focusMode = stored('notepad.focusMode') === '1';
let comfortWriting = stored('notepad.comfort') === '1';
// `null` means "follow the app's message font size", which is what the
// notepad did before this menu existed. Choosing small/medium/large pins one.
let pinnedFontSize: number | null = (() => {
  const value = Number(stored('notepad.fontSize'));
  return value === 14 || value === 16 || value === 18 ? value : null;
})();

// Real Lucide geometry (bookmark, file-text, trash), inlined: the page ships
// without an icon dependency, and a hand-guessed path is the kind of thing a
// user spots.
const BOOKMARK_PATH = '<path d="M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z"/>';
const FILE_PATH = '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>';
const TRASH_PATH = '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>';
const FOLDER_PATH = '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>';
const HASH_PATH = '<line x1="4" x2="20" y1="9" y2="9"/><line x1="4" x2="20" y1="15" y2="15"/><line x1="10" x2="8" y1="3" y2="21"/><line x1="16" x2="14" y1="3" y2="21"/>';
const WORD_PATH = '<circle cx="7" cy="12" r="3"/><path d="M10 9v6"/><circle cx="17" cy="12" r="3"/><path d="M14 7v8"/><path d="M22 17v1c0 .5-.5 1-1 1H3c-.5 0-1-.5-1-1v-1"/>';
const CHECK_PATH = '<path d="M20 6 9 17l-5-5"/>';
const icon = (inner: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
let current: Note | undefined;
let notes: Meta[] = [];
let editor: Editor | undefined;
let switching = false;
let dirty = false;
let failed = false;
let sequence = 0;
let picker: Selection | undefined;
let selectionFrame = 0;
let imageId = 0;
const images = new Map<number, (url?: string) => void>();
let uploads = 0;
let deletingId: string | undefined;
/** The note a "show in folder" click is waiting on, and its give-up timer. */
let pendingReveal = '';
/** The note a delivery card asked this panel to open (finch:env payload). */
let cardNote: string | undefined;
let revealTimer = 0;
/** The last text this page gave to the host (loaded or saved). */
let sentText = "";
let deleteTimer = 0;
let statusKey: keyof typeof copy.en = 'loading';
// What this webview was showing. A host may re-mount the page on a tab switch
// with a brand-new panel handle; the page's own memory is then the only thread
// back to the note the user left open.
const MEMORY_KEY = 'notepad.note';
function rememberedNote(): string | undefined {
  try { return sessionStorage.getItem(MEMORY_KEY) ?? undefined; } catch { return undefined; }
}
function rememberNote(id: string | undefined): void {
  try { if (id) sessionStorage.setItem(MEMORY_KEY, id); } catch { /* storage may be unavailable */ }
}

const pad2 = (value: number) => String(value).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Deterministic on purpose: `toLocaleString` with `dateStyle` produced
// locale-hostile output in some ICU builds ("2026 M12 11 15:26"), which is
// exactly the label a quick-memo list cannot afford to get wrong. A memo is
// read as "today / yesterday / which day", so print it that way.
function timeLabel(value: number): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const midnight = (input: Date) => new Date(input.getFullYear(), input.getMonth(), input.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(date)) / 86_400_000);
  const clock = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (days === 0) return lang === 'zh' ? `今天 ${clock}` : clock;
  if (days === 1) return lang === 'zh' ? `昨天 ${clock}` : `Yesterday ${clock}`;
  const sameYear = date.getFullYear() === now.getFullYear();
  if (lang === 'zh') {
    const day = `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
    return sameYear ? day : `${date.getFullYear()} 年 ${day}`;
  }
  const day = `${MONTHS[date.getMonth()]} ${date.getDate()}`;
  return sameYear ? day : `${day}, ${date.getFullYear()}`;
}
function fullStamp(value: number): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}
// Follow the user's Finch font-size setting instead of pinning 16px: the
// message token is what the rest of the app scales by, so the notepad reads
// like the conversation it sits next to.
function hostFontSize(): number {
  const value = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--finch-message-font-size'));
  return Number.isFinite(value) && value >= 11 && value <= 22 ? Math.round(value) : 15;
}
/** The size actually applied: a pinned choice wins over the app's setting. */
function activeFontSize(): number {
  return pinnedFontSize ?? hostFontSize();
}
function applyTypography(): void {
  editor?.setFontSize(activeFontSize());
  editor?.setComfortWriting(comfortWriting);
}

// ---- Word count ------------------------------------------------------------
// Ported from the writing editor: counts rendered prose, not Markdown
// scaffolding. Frontmatter, fenced/inline code, link targets, HTML and list
// markers are dropped; `*`, `_`, `~` become separators. Character mode counts
// Latin letters one by one, word mode groups Latin words while every other
// letter or digit (Chinese included) stays one unit.
function countArticle(source: string): { englishWords: number; englishCharacters: number; nonEnglish: number } {
  const text = String(source || '').replace(/\r\n?/g, '\n')
    .replace(/^(?:\uFEFF)?---\s*\n[\s\S]*?\n(?:---|\.\.\.)\s*(?=\n|$)/, '\n')
    .replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-+*]\s+|\d+[.)]\s+)/gm, '')
    .replace(/[*_~]/g, ' ');
  const englishWordRe = /[A-Za-z]+(?:['’][A-Za-z]+)*(?:-[A-Za-z]+(?:['’][A-Za-z]+)*)*/g;
  const englishWords = (text.match(englishWordRe) || []).length;
  const englishCharacters = Array.from(text).filter((char) => /[A-Za-z]/.test(char)).length;
  const nonEnglish = Array.from(text.replace(englishWordRe, ' '))
    .filter((char) => /[\p{L}\p{N}]/u.test(char)).length;
  return { englishWords, englishCharacters, nonEnglish };
}
let countTimer = 0;
function updateCount(): void {
  const counts = countArticle(editor?.getValue() ?? '');
  const english = countMode === 'character' ? counts.englishCharacters : counts.englishWords;
  const total = counts.nonEnglish + english;
  countValue.textContent = String(total);
  countIcon.innerHTML = icon(countMode === 'character' ? HASH_PATH : WORD_PATH);
  const tipText = (countMode === 'character' ? t('countTipChar') : t('countTipWord'))
    .replace('{total}', String(total))
    .replace('{nonEnglish}', String(counts.nonEnglish))
    .replace('{english}', String(english));
  countButton.dataset.tip = tipText;
  countButton.setAttribute('aria-label', tipText);
}
/** Debounced: every keystroke re-counts, but nobody reads a number mid-word. */
function scheduleCount(): void {
  clearTimeout(countTimer);
  countTimer = window.setTimeout(updateCount, 120);
}

// ---- Focus mode ------------------------------------------------------------
function setFocusMode(on: boolean, persist = true): void {
  focusMode = on;
  document.body.classList.toggle('focus-mode', on);
  editor?.setFocusMode(on);
  focusButton.setAttribute('aria-pressed', String(on));
  const key = on ? 'focusOff' : 'focusOn';
  focusButton.setAttribute('aria-label', t(key));
  focusButton.dataset.tip = t(key);
  if (persist) store('notepad.focusMode', on ? '1' : null);
  if (on) {
    closePopup(); closeDrawer(false); closeFavMenu(); closeStatusMenus();
    editor?.focus();
  }
  // Hiding the toolbar changes its height; the drawer's top offset reads it.
  syncToolbarHeight();
}

function report(key: keyof typeof copy.en, detail = ''): void {
  statusKey = key;
  // No permanent save pill any more: the only status the toolbar shows is a
  // failure, which is the retry button appearing — with the reason on it.
  retry.title = detail || t(key);
  retry.hidden = !failed;
}
// Icon-only controls get an accessible name *and* a tooltip.
function label(element: HTMLElement, key: keyof typeof copy.en): void {
  element.setAttribute('aria-label', t(key));
  element.dataset.tip = t(key);
}
// Everything else only needs the accessible name: a big editing surface or a
// pill that already shows its own words must not sprout a bubble on hover.
function aria(element: HTMLElement, key: keyof typeof copy.en): void {
  element.setAttribute('aria-label', t(key));
  delete element.dataset.tip;
}
function updateLabels(): void {
  document.documentElement.lang = locale;
  document.title = t('app');
  label(listButton, 'list'); label(newButton, 'new');
  label(favButton, 'favList');
  label(findButton, 'find');
  label(focusButton, focusMode ? 'focusOff' : 'focusOn');
  label(typeButton, 'typeMenu');
  aria(editorRoot, 'editor');
  const quoteKey = scope === 'appView' ? 'chat' : 'quote';
  aria(popup, quoteKey);
  quoteLabel.textContent = t(quoteKey);
  drawer.setAttribute('aria-label', t('list'));
  retry.textContent = t('retry');
  if (failed) retry.title = t(statusKey);
  updateCount();
  syncPanelTitle(); renderList();
}
// Tooltip placement: centred under the control, clamped to the viewport.
function showTip(target: HTMLElement): void {
  const text = target.dataset.tip;
  if (!text) return;
  // The favorites menu owns its button while it is open — no bubble over it.
  if (target === favButton && !favMenu.hidden) return;
  tip.textContent = text;
  tip.hidden = false;
  const rect = target.getBoundingClientRect();
  const { offsetWidth: w, offsetHeight: h } = tip;
  const margin = 6;
  tip.style.left = `${Math.max(margin, Math.min(rect.left + rect.width / 2 - w / 2, innerWidth - w - margin))}px`;
  tip.style.top = `${Math.min(rect.bottom + 6, innerHeight - h - margin)}px`;
}
function hideTip(): void {
  tip.hidden = true;
}
// A bubble that appears the instant the pointer crosses a button is noise: the
// toolbar is a row of icons and you sweep across it on the way somewhere else.
// Every tip waits a beat of resting on the same control.
const TIP_DELAY = 300;
let tipTimer = 0;
let tipTarget: HTMLElement | null = null;
function queueTip(target: HTMLElement | null): void {
  if (target === tipTarget) return;
  tipTarget = target;
  clearTimeout(tipTimer);
  tipTimer = 0;
  hideTip();
  if (!target) return;
  tipTimer = window.setTimeout(() => {
    tipTimer = 0;
    if (tipTarget === target) showTip(target);
  }, TIP_DELAY);
}
function dropTip(): void {
  clearTimeout(tipTimer);
  tipTimer = 0;
  tipTarget = null;
  hideTip();
}
let panelTitle = '';
// The page shows no title of its own: the Panel tab carries the note's name, so
// the toolbar stays a row of actions, with find pinned to the right edge.
// `force` re-applies it even when the text did not change — re-opening a single
// panel resets the host's tab label to the tool name, and our dedupe would
// otherwise conclude there is nothing to do.
function syncPanelTitle(force = false): void {
  const text = current ? current.title || t('untitled') : t('app');
  if (!current) return;
  if (!force && text === panelTitle) return;
  panelTitle = text;
  void api?.panel?.setTitle(text).catch(() => {});
}
function setSwitching(value: boolean): void {
  switching = value;
  editorRoot.inert = value;
  newButton.disabled = value || !api;
  listButton.disabled = value || !api;
  favButton.disabled = value || !api;
  findButton.disabled = value || !api || !editor;
  drawerList.inert = value;
}
function request(type: 'ready' | 'newNote' | 'openNote' | 'resume', id?: string): void {
  if (!api || switching) return;
  if (uploads) { report('pasting'); return; }
  if (failed && dirty && editor) save(editor.getValue());
  closePopup();
  // Leave the note the way we found it: caret and scroll offset are stored
  // before the document is swapped out.
  if (type === 'openNote' || type === 'newNote') storeView();
  setSwitching(true);
  report('loading');
  api.postMessage({ type, id });
}
/** Open the note a delivery card points at, once the page has settled. */
function openCardNote(): void {
  if (!cardNote || !api) return;
  // Mid-switch: the request would be dropped, so try again shortly.
  if (switching) { window.setTimeout(openCardNote, 60); return; }
  if (current?.id === cardNote) return;
  request('openNote', cardNote);
}
function save(markdown: string): void {
  if (!current || !api) return;
  // Upload markers are temporary editor state, never part of a saved note.
  markdown = markdown.replace(/!\[Uploading image…\]\(pasting:[a-z0-9]+\)/g, '');
  sentText = markdown;
  dirty = true;
  failed = false;
  report('saving');
  api.postMessage({ type: 'save', id: current.id, sequence: ++sequence, markdown });
}
// Where the reader left each note: the scroll offset and the selection, kept
// per note so switching away and back returns to the same line instead of the
// top. `localStorage` because the host may re-mount the page between switches.
interface ViewState { top: number; anchor: number; head: number }
const VIEW_KEY = 'notepad.view';
function loadViews(): Record<string, ViewState> {
  try {
    const parsed = JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}') as Record<string, ViewState>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}
const views = loadViews();
let viewTimer = 0;
function storeView(): void {
  clearTimeout(viewTimer);
  viewTimer = 0;
  if (!current || !editor) return;
  const state = editor.getViewState();
  // A range selection is not a place to come back to: keeping only the caret
  // means the next keystroke types instead of replacing text the user had
  // highlighted before they left.
  views[current.id] = { top: state.top, anchor: state.head, head: state.head };
  try { localStorage.setItem(VIEW_KEY, JSON.stringify(views)); } catch { /* storage may be unavailable */ }
}
/** Debounced: scrolling and typing both move the saved point, and neither is
 *  worth a write per event. */
function rememberView(): void {
  clearTimeout(viewTimer);
  viewTimer = window.setTimeout(storeView, 250);
}
function restoreView(id: string): boolean {
  const saved = views[id];
  if (!saved || !editor) return false;
  editor.applyViewState(saved);
  return true;
}

function bind(note: Note, resume: boolean): void {
  const changed = current?.id !== note.id || !editor;
  current = note;
  dirty = false;
  failed = false;
  sentText = note.markdown;
  setSwitching(false);
  if (changed) {
    editor?.destroy(); // Undo history belongs only to this note.
    editor = window.MarkdownCodeMirror.create({
      parent: editorRoot, value: note.markdown,
      onChange: (markdown) => { save(markdown); scheduleCount(); },
      onPasteImage: pasteImage,
      onOpenImage: (src) => {
        try {
          const url = new URL(src);
          const file = url.searchParams.get('path');
          const root = note.path.replace(/[\\/]notes[\\/][^\\/]+$/, '');
          const match = file?.match(/^(.*)[\\/]assets[\\/][a-f0-9]{20,64}\.(?:png|jpg|gif|webp|bmp|avif)$/i);
          if (url.protocol === 'finch-file:' && url.hostname === 'local' && match?.[1] === root && file) {
            void api?.appView?.openPreview(file).catch(() => {});
          }
        } catch { /* Not a stored clipboard image. */ }
      },
    });
    applyTypography();
    editor.setFocusMode(focusMode);
    // A different note: put the reader back where they left it (a brand-new
    // page has nothing saved and lands at the top; `fresh` moves the caret).
    restoreView(note.id);
  } else {
    editor?.setValue(note.markdown);
  }
  // `setSwitching(false)` above ran before the first editor existed, so the
  // find button's "no editor yet" state is settled here.
  findButton.disabled = !api || !editor;
  // The count follows the note that is now on screen, not the previous one.
  updateCount();
  // Loading a note closes the sheet so the text is visible — but a docked
  // column is not covering anything, and folding it on every note switch
  // would make the toggle feel possessed.
  if (!docked) closeDrawer(false);
  if (!resume || changed) editor?.focus();
  // Re-opening a single panel brings the page back without a title change,
  // so a resume re-applies the tab label instead of trusting the dedupe.
  syncPanelTitle(resume); renderList(); report('saved');
}

type Filter = 'all' | 'fav' | 'user' | 'ai';
let filter: Filter = 'all';

function renderTabs(): void {
  // A tab only earns its place when the list behind it has something to show:
  // no favourites, no 「收藏」; nothing the assistant wrote, no 「由 Finch 创建」.
  // 全部 always stays, so the row never collapses to nothing.
  const counts = {
    fav: notes.filter((note) => note.fav).length,
    user: notes.filter((note) => note.source === 'user').length,
    ai: notes.filter((note) => note.source === 'ai').length,
  };
  const tabs: Array<[Filter, string]> = [['all', t('all')]];
  if (counts.fav) tabs.push(['fav', t('favTab')]);
  if (counts.user) tabs.push(['user', t('tabMine')]);
  if (counts.ai) tabs.push(['ai', t('tabBy')]);
  drawerTabs.replaceChildren();
  for (const [value, labelText] of tabs) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'drawer-tab';
    tab.setAttribute('role', 'tab');
    tab.dataset.filter = value;
    tab.setAttribute('aria-selected', String(filter === value));
    tab.textContent = labelText;
    tab.addEventListener('click', () => {
      if (filter === value) return;
      filter = value;
      try { localStorage.setItem('notepad.filter', value); } catch { /* storage may be unavailable */ }
      renderList();
    });
    drawerTabs.append(tab);
  }
}

function renderList(): void {
  if (drawer.inert) return;
  const active = document.activeElement as HTMLElement | null;
  const focusedId = active?.dataset.noteId;
  const focusedMark = active?.classList.contains('note-row-fav') === true;
  // Un-favoriting the last note (or an empty filter restored from storage)
  // must not leave the list pointing at a tab that is no longer on screen.
  if (filter === 'fav' && !notes.some((note) => note.fav)) filter = 'all';
  if (filter === 'user' && !notes.some((note) => note.source === 'user')) filter = 'all';
  if (filter === 'ai' && !notes.some((note) => note.source === 'ai')) filter = 'all';
  renderTabs();
  drawerList.replaceChildren();
  // One flat, filtered list: the tabs already say who created what, so group
  // headers would just repeat the tab label.
  const visible = filter === 'all' ? notes
    : filter === 'fav' ? notes.filter((note) => note.fav)
      : notes.filter((note) => note.source === filter);
  if (!visible.length) {
    const empty = document.createElement('p');
    empty.className = 'drawer-empty';
    empty.textContent = t('emptyList');
    drawerList.append(empty);
  }
  for (const note of visible) {
    // A row holds a second button (delete), so it is a div with button
    // semantics rather than a <button> — nesting one inside would be invalid.
    const row = document.createElement('div');
    row.className = 'note-row'; row.dataset.noteId = note.id;
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    if (note.fav) row.classList.add('fav');
    if (note.id === current?.id) { row.classList.add('active'); row.setAttribute('aria-current', 'true'); }
    // The left slot always occupies the same 16px: a note reads with a file
    // icon, and the same slot becomes the bookmark under the pointer (or stays
    // a filled bookmark once favorited) so nothing in the row shifts.
    const mark = document.createElement('span');
    mark.className = 'note-row-mark';
    const file = document.createElement('span');
    file.className = 'note-row-icon';
    file.innerHTML = icon(FILE_PATH);
    const bookmark = document.createElement('button');
    bookmark.type = 'button';
    bookmark.className = 'note-row-fav';
    bookmark.dataset.noteId = note.id;
    bookmark.setAttribute('aria-pressed', String(note.fav === true));
    const favLabel = note.fav ? t('unfav') : t('fav');
    bookmark.setAttribute('aria-label', favLabel);
    bookmark.dataset.tip = favLabel;
    bookmark.innerHTML = icon(BOOKMARK_PATH);
    bookmark.addEventListener('click', (event) => {
      event.stopPropagation();
      void toggleFav(note);
    });
    mark.append(file, bookmark);
    const name = document.createElement('span');
    name.className = 'note-row-title';
    name.textContent = note.title || t('untitled');
    // The list shows the title; the tooltip shows the file it lives in.
    if (note.file) name.title = note.file;
    const open = () => {
      if (note.id !== current?.id) { request('openNote', note.id); return; }
      // Clicking the note you are already in closes the sheet — but a docked
      // column stays put: the list is where you browse, not a modal.
      if (!docked) closeDrawer(true);
    };
    const time = document.createElement('time');
    time.className = 'note-row-time';
    time.dateTime = new Date(note.updatedAt).toISOString();
    time.textContent = timeLabel(note.updatedAt);
    time.title = fullStamp(note.updatedAt);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'note-row-delete';
    remove.dataset.noteId = note.id;
    remove.setAttribute('aria-label', t('delete'));
    remove.dataset.tip = t('delete');
    remove.innerHTML = icon(TRASH_PATH);
    // Notes are ordinary files in a folder the user can open, so the row can
    // hand them straight to Finder — left of the trash, same reveal-on-hover.
    const show = document.createElement('button');
    show.type = 'button';
    show.className = 'note-row-reveal';
    show.dataset.noteId = note.id;
    show.setAttribute('aria-label', t('reveal'));
    show.dataset.tip = t('reveal');
    show.innerHTML = icon(FOLDER_PATH);
    show.addEventListener('click', (event) => {
      event.stopPropagation();
      // Not `request()`: revealing a file must not turn the panel title into
      // "opening…" or drop the editor into a switching state.
      api?.postMessage({ type: 'reveal', id: note.id });
      // A backend that predates this button (still-loaded old version) simply
      // ignores the message, which would feel like a dead click — so a silent
      // reveal gets called out instead of nothing happening.
      clearTimeout(revealTimer);
      const asked = note.id;
      revealTimer = window.setTimeout(() => {
        if (asked !== pendingReveal) return;
        pendingReveal = '';
        void api?.ui?.toast({ title: t('revealFailed'), description: t('revealStale'), variant: 'error' }).catch(() => {});
      }, 1500);
      pendingReveal = asked;
    });
    // Deleting is confirmed in place, not in a dialog: the trash becomes a text
    // button that actually deletes. Moving the pointer off the row (or Escape)
    // puts the trash back, so a stray click costs nothing.
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.className = 'note-row-confirm';
    confirm.textContent = t('deleteConfirm');
    confirm.setAttribute('aria-label', t('deleteConfirm'));
    confirm.addEventListener('click', (event) => {
      event.stopPropagation();
      void deleteNote(note);
    });
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      for (const other of drawerList.querySelectorAll('.note-row.confirming')) other.classList.remove('confirming');
      row.classList.add('confirming');
    });
    row.append(mark, name, time, show, remove, confirm);
    row.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('.note-row-delete, .note-row-fav, .note-row-confirm, .note-row-reveal')) return;
      open();
    });
    row.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if ((event.target as HTMLElement).closest('.note-row-delete, .note-row-fav, .note-row-confirm, .note-row-reveal')) return;
      event.preventDefault();
      open();
    });
    drawerList.append(row);
    if (focusedId === note.id) (focusedMark && note.fav ? bookmark : row).focus({ preventScroll: true });
  }
}
async function toggleFav(note: Meta): Promise<void> {
  const next = note.fav !== true;
  // Optimistic: the bookmark answers the click immediately, and the list the
  // backend broadcasts afterwards is the final word on the stored flag.
  notes = notes.map((item) => item.id === note.id ? { ...item, fav: next } : item);
  renderList();
  if (!favMenu.hidden) renderFavMenu();
  if (!api) return;
  api.postMessage({ type: 'toggleFav', id: note.id, fav: next });
}

function renderFavMenu(): void {
  favMenu.replaceChildren();
  const favorites = notes.filter((note) => note.fav);
  if (!favorites.length) {
    const empty = document.createElement('p');
    empty.className = 'fav-empty';
    empty.textContent = t('favEmpty');
    favMenu.append(empty);
    return;
  }
  for (const note of favorites) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'fav-item';
    item.setAttribute('role', 'menuitem');
    const bookmark = document.createElement('span');
    bookmark.className = 'fav-item-bookmark';
    bookmark.innerHTML = icon(BOOKMARK_PATH);
    const text = document.createElement('span');
    text.className = 'fav-item-title';
    text.textContent = note.title || t('untitled');
    // Same friendly time as the list row, pushed to the right edge; the title
    // gives up its width first (ellipsis) so a long name never shoves it out.
    const time = document.createElement('time');
    time.className = 'fav-item-time';
    time.dateTime = new Date(note.updatedAt).toISOString();
    time.textContent = timeLabel(note.updatedAt);
    time.title = fullStamp(note.updatedAt);
    item.append(bookmark, text, time);
    item.addEventListener('click', () => {
      closeFavMenu();
      if (note.id === current?.id) { if (!docked) closeDrawer(true); return; }
      request('openNote', note.id);
    });
    favMenu.append(item);
  }
}
function openFavMenu(): void {
  dropTip();
  closeStatusMenus();
  renderFavMenu();
  favMenu.hidden = false;
  const rect = favButton.getBoundingClientRect();
  const margin = 8;
  const { offsetWidth: w, offsetHeight: h } = favMenu;
  // Left edges line up with the button that opened the menu, and the menu hangs
  // 2px below that button — not below the toolbar: the button already sits 6px
  // above the bar's edge, and anchoring to the bar read as a 8px gap.
  favMenu.style.left = `${Math.max(margin, Math.min(rect.left, innerWidth - w - margin))}px`;
  favMenu.style.top = `${Math.max(margin, Math.min(rect.bottom + 2, innerHeight - h - margin))}px`;
  favButton.setAttribute('aria-expanded', 'true');
  favMenu.querySelector<HTMLElement>('.fav-item')?.focus();
}
function closeFavMenu(restore = false): void {
  if (favMenu.hidden) return;
  favMenu.hidden = true;
  favButton.setAttribute('aria-expanded', 'false');
  if (restore) favButton.focus();
}

// ---- Status-bar menus (count mode, type) -----------------------------------
// The bar sits at the bottom, so its menus open upward from their button.
let openStatusMenuEl: HTMLElement | null = null;
function statusItem(label: string, checked: boolean, pick: () => void): HTMLButtonElement {
  const item = document.createElement('button');
  item.type = 'button';
  item.className = 'status-item';
  item.setAttribute('role', 'menuitemradio');
  item.setAttribute('aria-checked', String(checked));
  const text = document.createElement('span');
  text.textContent = label;
  const check = document.createElement('span');
  check.className = 'status-check';
  check.innerHTML = icon(CHECK_PATH);
  item.append(text, check);
  item.addEventListener('click', (event) => { event.stopPropagation(); pick(); });
  return item;
}
function statusSeparator(): HTMLElement {
  const line = document.createElement('hr');
  line.className = 'status-sep-line';
  return line;
}
function renderCountMenu(): void {
  countMenu.replaceChildren(
    statusItem(t('countChar'), countMode === 'character', () => pickCountMode('character')),
    statusItem(t('countWord'), countMode === 'word', () => pickCountMode('word')),
  );
}
function renderTypeMenu(): void {
  typeMenu.replaceChildren(
    statusItem(t('typeCompact'), !comfortWriting, () => pickComfort(false)),
    statusItem(t('typeComfort'), comfortWriting, () => pickComfort(true)),
    statusSeparator(),
    statusItem(t('sizeAuto'), pinnedFontSize === null, () => pickFontSize(null)),
    statusItem(t('sizeSmall'), pinnedFontSize === 14, () => pickFontSize(14)),
    statusItem(t('sizeMedium'), pinnedFontSize === 16, () => pickFontSize(16)),
    statusItem(t('sizeLarge'), pinnedFontSize === 18, () => pickFontSize(18)),
  );
}
function pickCountMode(mode: CountMode): void {
  countMode = mode;
  store('notepad.countMode', mode);
  updateCount();
  closeStatusMenus(true);
}
function pickComfort(on: boolean): void {
  comfortWriting = on;
  store('notepad.comfort', on ? '1' : null);
  applyTypography();
  closeStatusMenus(true);
}
function pickFontSize(size: number | null): void {
  pinnedFontSize = size;
  store('notepad.fontSize', size === null ? null : String(size));
  applyTypography();
  closeStatusMenus(true);
}
function closeStatusMenus(restore = false): void {
  const menu = openStatusMenuEl;
  if (!menu) return;
  openStatusMenuEl = null;
  menu.hidden = true;
  const button = menu === countMenu ? countButton : typeButton;
  button.setAttribute('aria-expanded', 'false');
  if (restore) button.focus();
}
function openStatusMenu(menu: HTMLElement, button: HTMLButtonElement): void {
  if (openStatusMenuEl === menu) { closeStatusMenus(true); return; }
  dropTip();
  closeFavMenu();
  closeStatusMenus();
  menu.hidden = false;
  const rect = button.getBoundingClientRect();
  const margin = 8;
  const { offsetWidth: w, offsetHeight: h } = menu;
  menu.style.left = `${Math.max(margin, Math.min(rect.left, innerWidth - w - margin))}px`;
  // Above the bar, 6px clear of the button (and of the viewport edge).
  menu.style.top = `${Math.max(margin, rect.top - h - 6)}px`;
  openStatusMenuEl = menu;
  button.setAttribute('aria-expanded', 'true');
  menu.querySelector<HTMLElement>('.status-item')?.focus();
}

// No dialog: the row's own button already asked for the second click, so this
// runs only once the user has confirmed in place.
function deleteNote(note: Meta): void {
  if (!api) return;
  // A stale extension backend (installed but never reloaded) simply drops the
  // message, which used to look like a dead button. Watch for the list change
  // and say so instead of staying silent.
  deletingId = note.id;
  api.postMessage({ type: 'deleteNote', id: note.id });
  clearTimeout(deleteTimer);
  deleteTimer = window.setTimeout(() => {
    if (deletingId !== note.id) return;
    deletingId = undefined;
    report('deleteFailed');
  }, 1500);
}

// The drawer starts below the toolbar (measured, not a magic pixel value), so
// the toolbar's own buttons stay usable while the list is open.
function syncToolbarHeight(): void {
  const height = toolbar.offsetHeight;
  if (height > 0) document.documentElement.style.setProperty('--np-toolbar-height', `${height}px`);
}
// The list is a right-hand column. Narrow panels slide it over the text; past
// 900px the panel is wide enough to keep it there and the toolbar button turns
// into a toggle.
const DOCK_MIN_PANEL = 900;
let docked = false;
let listOff = false;
const app = byId('app');
function dockFits(): boolean {
  return innerWidth > DOCK_MIN_PANEL;
}
function applyDock(): void {
  const next = dockFits();
  const changed = next !== docked;
  docked = next;
  app.classList.toggle('docked', docked);
  if (!docked) {
    // Sheet mode: closed until asked for, over the text, with the scrim.
    listOff = false;
    app.classList.remove('list-off');
    drawer.classList.remove('open');
    drawer.inert = true;
    backdrop.hidden = true;
  } else {
    // Column mode: no scrim, no sliding, the editor keeps its focus.
    drawer.classList.remove('open');
    drawer.inert = listOff;
    backdrop.hidden = true;
    app.classList.toggle('list-off', listOff);
  }
  listButton.setAttribute('aria-expanded', String(docked ? !listOff : !drawer.inert));
  if (changed) renderList();
}
function openDrawer(): void {
  closePopup();
  closeFavMenu();
  syncToolbarHeight();
  drawer.inert = false; drawer.classList.add('open'); backdrop.hidden = false;
  listButton.setAttribute('aria-expanded', 'true');
  renderList();
  const focusTarget = drawerList.querySelector<HTMLElement>('.active, .note-row')
    ?? drawerTabs.querySelector<HTMLElement>('[role="tab"]');
  focusTarget?.focus();
}
function closeDrawer(restore: boolean): void {
  if (docked) {
    // Nothing to slide: the toggle simply folds the column away.
    if (!listOff) { listOff = true; applyDock(); }
    if (restore) listButton.focus();
    return;
  }
  if (drawer.inert) return;
  drawer.inert = true; drawer.classList.remove('open'); backdrop.hidden = true;
  listButton.setAttribute('aria-expanded', 'false');
  if (restore) listButton.focus();
}
function toggleList(): void {
  closePopup();
  closeFavMenu();
  if (docked) {
    listOff = !listOff;
    applyDock();
    if (listOff) listButton.focus();
    return;
  }
  if (drawer.inert) openDrawer(); else closeDrawer(true);
}

// The find bar is the editor's own panel, docked at the bottom of the editing
// surface. Open it only after anything covering that surface is gone, or ⌘F
// from the note list would build a panel behind the drawer.
function openFind(): void {
  if (!editor) return;
  closePopup();
  closeFavMenu();
  // A docked list is not covering the editor, so leave it where it is.
  if (!docked) closeDrawer(false);
  editor.toggleFind();
}

async function pasteImage(file: File): Promise<string> {
  if (!api) throw new Error('No bridge');
  uploads++;
  const requestId = ++imageId;
  try {
    if (file.size > 20 * 1024 * 1024) throw new Error('20 MB max');
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    const url = await new Promise<string | undefined>((resolve) => {
      const timer = setTimeout(() => { images.delete(requestId); resolve(undefined); }, 15000);
      images.set(requestId, (value) => { clearTimeout(timer); images.delete(requestId); resolve(value); });
      api.postMessage({ type: 'pasteImage', requestId, data, mimeType: file.type });
    });
    if (!url) throw new Error('No image URL');
    return url;
  } catch (error) {
    // CodeMirror removes its temporary marker in the rejection callback.
    setTimeout(() => report('pasteFailed', String(error)), 0);
    throw error;
  } finally { uploads--; }
}

function offerQuote(): void {
  cancelAnimationFrame(selectionFrame);
  selectionFrame = requestAnimationFrame(() => {
    const selection = editor?.getSelection();
    // Focus mode dims everything but the line being written; a quote bubble
    // hovering over the text would be one more thing in the way.
    if (!selection?.text.trim() || switching || !drawer.inert || focusMode) { closePopup(); return; }
    picker = selection;
    popup.classList.remove('hidden');
    const margin = 8;
    const { offsetWidth: w, offsetHeight: h } = popup;
    popup.style.left = `${Math.max(margin, Math.min(selection.startRect.left, innerWidth - w - margin))}px`;
    const above = selection.startRect.top - h - margin;
    popup.style.top = `${Math.max(margin, Math.min(above >= margin ? above : selection.rect.bottom + margin, innerHeight - h - margin))}px`;
  });
}
function closePopup(): void {
  cancelAnimationFrame(selectionFrame);
  popup.classList.add('hidden');
  picker = undefined;
}
async function quote(): Promise<void> {
  if (!picker || !current || !api || popup.disabled) return;
  // Session/Home: a real annotation chip. `label` is what the chip shows, so
  // it carries the excerpt itself instead of the generic "引用" word; the
  // full selection rides in `promptText` and the note's origin in `reminder`
  // (model-facing only). `path` is deliberately omitted — notes live outside
  // the workspace, which the annotation contract would reject.
  const excerpt = picker.text.trim().replace(/\s+/g, ' ');
  const label = excerpt.length > 42 ? `${excerpt.slice(0, 42)}…` : excerpt;
  const reminder = `来自记事本「${current.title || t('untitled')}」：${current.path}`;
  // App View has no Composer to attach a chip to, so it opens a chat draft
  // with the excerpt as an ordinary blockquote.
  const body = picker.text.trim().split('\n').map((line) => `> ${line}`).join('\n');
  const draft = `${body}\n> — ${current.title || t('untitled')}`;
  popup.disabled = true;
  try {
    if (scope === 'home' || scope === 'session') {
      await api.composer.addContexts([{
        type: 'annotation',
        label,
        promptText: picker.text,
        reminder,
      }]);
    } else {
      await api.navigation.openChat({ text: draft });
    }
    closePopup();
  } catch (error) { report('quoteFailed', String(error)); }
  finally { popup.disabled = false; }
}

if (api) {
  api.onMessage((raw) => {
    if (!raw || typeof raw !== 'object') return;
    const m = raw as Record<string, unknown>;
    switch (m.type) {
      case 'finch:env': {
        locale = String(m.locale || locale);
        lang = locale.startsWith('zh') ? 'zh' : 'en';
        scope = String(m.view || '');
        updateLabels();
        // The host may have reset the tab label while the panel was closed.
        syncPanelTitle(true);
        applyTypography();
        // A delivery card opens this panel with the note it points at. The
        // message repeats on every payload change, so only act when it asks for
        // a different note than the one on screen.
        const opened = (m.payload ?? null) as { noteId?: unknown } | null;
        const wanted = typeof opened?.noteId === 'string' ? opened.noteId : undefined;
        if (wanted) {
          cardNote = wanted;
          if (current?.id !== wanted) setTimeout(() => openCardNote(), 0);
        }
        break;
      }
      case 'resume': request('resume'); break;
      case 'note':
        notes = m.notes as Meta[];
        rememberNote((m.note as Note | undefined)?.id);
        bind(m.note as Note, m.resume === true);
        if (!favMenu.hidden) renderFavMenu();
        if (m.fresh === true) editor?.focusEnd();
        if (deletingId && !notes.some((meta) => meta.id === deletingId)) {
          deletingId = undefined;
          clearTimeout(deleteTimer);
          report('saved');
        }
        break;
      case 'notesChanged': {
        notes = m.notes as Meta[];
        if (deletingId && !notes.some((meta) => meta.id === deletingId)) {
          deletingId = undefined;
          clearTimeout(deleteTimer);
          report('saved');
        }
        renderList();
        if (!favMenu.hidden) renderFavMenu();
        break;
      }
      case 'saved':
        if (current && m.id === current.id && m.sequence === sequence) {
          current = { ...current, ...(m.note as Meta) }; dirty = false; failed = false;
          syncPanelTitle(); report('saved');
        }
        break;
      case 'noteUpdated': {
        const note = m.note as Note;
        // Safe to apply when the editor still shows the last text we handed to
        // the host: widgets may have normalised the document since (that text
        // was saved), but anything typed after that makes an outside write unsafe.
        const inSync = !editor || editor.getValue() === sentText;
        if (current?.id === note.id && current.updatedAt < note.updatedAt && inSync && !switching) {
          current = note;
          // An outside write (the AI editing or appending) goes in as a minimal
          // diff, which also flashes the lines it touched; a wholesale setValue
          // would replace the document and lose both the scroll anchor and the
          // cue that something changed.
          editor?.applyExternalValue(note.markdown);
          sentText = note.markdown;
          scheduleCount();
          closePopup(); syncPanelTitle();
        }
        break;
      }
      case 'saveError':
        if (current?.id === m.id && m.sequence === sequence) { failed = true; report('error', String(m.message)); }
        break;
      case 'revealed':
      case 'revealError':
        // Whichever way it went, the row's click has been answered.
        if (m.id === pendingReveal) { pendingReveal = ''; clearTimeout(revealTimer); }
        // A failed Finder jump is not a note problem, so it does not hijack the
        // retry pill: say it in a toast and leave the editor alone.
        if (m.type === 'revealError') {
          void api?.ui?.toast({ title: t('revealFailed'), description: String(m.message), variant: 'error' }).catch(() => {});
        }
        break;
      case 'error':
        setSwitching(false); failed = !current || dirty; report('error', String(m.message));
        break;
      case 'pastedImage': case 'pasteImageError': images.get(Number(m.requestId))?.(typeof m.url === 'string' ? m.url : undefined); break;
    }
  });
  request('ready', cardNote ?? rememberedNote());
} else { setSwitching(false); report('error', 'Finch bridge unavailable'); }

// A page that holds nothing but its heading is the note the user is already on:
// clicking 新建 again should put the caret back there instead of leaving a trail
// of identical "# 未命名笔记" files on disk.
function isBlankPage(markdown: string): boolean {
  return markdown.replace(/^\s*#[^\n]*\n?/, '').trim() === '';
}
newButton.addEventListener('click', () => {
  if (!switching && !uploads && editor && isBlankPage(editor.getValue())) { editor.focus(); return; }
  request('newNote');
});
listButton.addEventListener('click', toggleList);
favButton.addEventListener('click', () => { favMenu.hidden ? openFavMenu() : closeFavMenu(true); });
findButton.addEventListener('click', () => openFind());
countButton.addEventListener('click', () => { renderCountMenu(); openStatusMenu(countMenu, countButton); });
typeButton.addEventListener('click', () => { renderTypeMenu(); openStatusMenu(typeMenu, typeButton); });
focusButton.addEventListener('click', () => setFocusMode(!focusMode));
backdrop.addEventListener('click', () => closeDrawer(true));
retry.addEventListener('click', () => editor ? save(editor.getValue()) : request('ready'));
editorRoot.addEventListener('mouseup', () => { offerQuote(); rememberView(); });
editorRoot.addEventListener('keyup', (e) => { if (e.key !== 'Escape' && !e.isComposing) offerQuote(); rememberView(); });
editorRoot.addEventListener('scroll', () => { closePopup(); rememberView(); }, true);
popup.addEventListener('click', () => { void quote(); });
window.addEventListener('resize', () => { closePopup(); syncToolbarHeight(); applyDock(); });
// A caret moved with the keyboard (arrows, Home/End, find) changes the saved
// position without a keyup on the editor surface.
document.addEventListener('selectionchange', rememberView);
window.addEventListener('pagehide', storeView);
// Coming back to the front (the Composer button re-opens the same single panel)
// can leave the host's tab label at the tool name, so re-apply ours.
window.addEventListener('focus', () => syncPanelTitle(true));
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncPanelTitle(true); });
document.addEventListener('pointerdown', (e) => {
  const target = e.target as Node;
  dropTip();
  if (!popup.contains(target)) closePopup();
  // The favorites menu is a popover: a click anywhere else dismisses it, the
  // same way the quote pill behaves.
  if (!favMenu.contains(target) && !favButton.contains(target)) closeFavMenu();
  // A status menu closes on any click outside itself and its button.
  if (openStatusMenuEl && !openStatusMenuEl.contains(target)
    && !countButton.contains(target) && !typeButton.contains(target)) closeStatusMenus();
  // The delete confirmation also waits for a click elsewhere — moving the
  // pointer away is not a decision, so the trash only comes back when the user
  // actually clicks somewhere else (or presses Escape).
  for (const row of drawerList.querySelectorAll('.note-row.confirming')) {
    if (!row.contains(target)) row.classList.remove('confirming');
  }
});
// Tooltips follow the pointer and the keyboard, always below the control, and
// only after the pointer has rested there; a click, a scroll or opening the
// menu takes them away.
document.addEventListener('pointerover', (event) => {
  queueTip((event.target as HTMLElement | null)?.closest<HTMLElement>('[data-tip]') ?? null);
});
document.addEventListener('pointerout', (event) => {
  const from = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-tip]');
  if (!from) return;
  const to = (event.relatedTarget as HTMLElement | null)?.closest?.<HTMLElement>('[data-tip]') ?? null;
  // Moving straight from one control to another restarts the wait on the new
  // one (handled by `pointerover`); leaving the controls altogether drops it.
  if (!to) dropTip();
});
document.addEventListener('focusin', (event) => {
  const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-tip]');
  // Keyboard focus only: clicking a button must not leave a bubble behind.
  if (target && target.matches(':focus-visible')) queueTip(target); else dropTip();
});
document.addEventListener('focusout', () => dropTip());
window.addEventListener('scroll', () => dropTip(), true);
// Find. ⌘F never reaches a panel page — the host claims it, in this tool and in
// 写字 alike — so the chords the app leaves alone are the real shortcuts:
// Ctrl+Alt+F (Ctrl+Opt+F) and Ctrl+⌘F. Plain ⌘F/Ctrl+F still works inside the
// editor through CodeMirror's own keymap where the host lets it through, and
// this fallback covers the rest of the page: the toolbar, the note list.
// The physical key is accepted too, because with an IME active the reported
// `key` is not always "f".
window.addEventListener('keydown', (event) => {
  if (event.shiftKey) return;
  if (event.key.toLowerCase() !== 'f' && event.code !== 'KeyF') return;
  const ctrlAlt = event.ctrlKey && event.altKey && !event.metaKey;
  const ctrlMeta = event.metaKey && event.ctrlKey && !event.altKey;
  const plain = event.metaKey !== event.ctrlKey && !event.altKey;
  if (!ctrlAlt && !ctrlMeta && !plain) return;
  // A plain ⌘F pressed inside the editor belongs to CodeMirror first.
  if (plain && editorRoot.contains(event.target as Node)) return;
  if (!editor) return;
  event.preventDefault();
  event.stopPropagation();
  openFind();
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  // CodeMirror has already handled it inside the editor (search panel, table
  // menu, completion list); the page must not also close what is behind it.
  if (e.defaultPrevented) return;
  if (!popup.classList.contains('hidden')) { closePopup(); editor?.focus(); }
  else if (!favMenu.hidden) closeFavMenu(true);
  else if (openStatusMenuEl) closeStatusMenus(true);
  else if (drawerList.querySelector('.note-row.confirming')) {
    // Escape backs out of the in-place delete confirmation before it closes
    // the drawer.
    const row = drawerList.querySelector<HTMLElement>('.note-row.confirming');
    row?.classList.remove('confirming');
    row?.focus();
  }
  else if (!docked && !drawer.inert) closeDrawer(true);
  else if (editor?.findOpen()) editor.toggleFind();
  else if (focusMode) setFocusMode(false);
});
updateLabels();
syncToolbarHeight();
applyDock();
// Restored state that only touches the page (the editor applies it on bind).
document.body.classList.toggle('focus-mode', focusMode);
try {
  const stored = localStorage.getItem('notepad.filter');
  if (stored === 'all' || stored === 'fav' || stored === 'user' || stored === 'ai') filter = stored;
} catch { /* storage may be unavailable */ }
