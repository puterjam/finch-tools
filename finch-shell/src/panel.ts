import { Terminal } from '@xterm/xterm';
import type { IBufferRange, ILink } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import './panel.css';
import {
  DEFAULT_APPEARANCE,
  fontOption,
  isFontId,
  isThemeId,
  themeOption,
  type AppearancePreferences,
  type FontId,
  type TerminalPalette,
  type ThemeId,
} from './appearance';

declare global {
  interface Window {
    finch?: {
      postMessage(message: unknown): void;
      onMessage(listener: (message: unknown) => void): { dispose(): void };
      panel?: {
        setTitle(title: string): Promise<void>;
      };
    };
  }
}

interface HostMessage {
  type?: string;
  itemId?: string;
  data?: unknown;
  cwd?: unknown;
  message?: unknown;
  running?: unknown;
  locale?: unknown;
  appearance?: unknown;
  preferences?: unknown;
  requestId?: unknown;
  paths?: unknown;
  error?: unknown;
}

const bridge = window.finch;
const root = document.getElementById('terminal');
if (!root) throw new Error('Terminal panel markup is incomplete.');
const terminalRoot = root;

let isZh = /^zh/i.test(navigator.language || '');
const strings = {
  zh: {
    title: '终端',
    aria: '交互式终端',
    failedDetail: '无法启动 shell',
  },
  en: {
    title: 'Shell',
    aria: 'Interactive terminal',
    failedDetail: 'Could not start shell',
  },
};
const t = (key: keyof typeof strings.en): string => strings[isZh ? 'zh' : 'en'][key];
const webFontFamilies: Partial<Record<FontId, string>> = {
  'iosevka-term': 'Finch Iosevka Term',
  'jetbrains-mono': 'Finch JetBrains Mono',
  'cascadia-code': 'Finch Cascadia Code',
};
let fontApplySequence = 0;

async function applyFont(fontId: FontId): Promise<void> {
  const option = fontOption(fontId);
  const size = isMacPlatform ? option.fontSizeMac : option.fontSizeOther;
  const sequence = ++fontApplySequence;
  const family = webFontFamilies[fontId];
  if (family) {
    try {
      await Promise.all([
        document.fonts.load(`400 ${size}px "${family}"`),
        document.fonts.load(`700 ${size}px "${family}"`),
      ]);
    } catch {
      // A missing bundled font falls through to the next family in the stack.
    }
    if (sequence !== fontApplySequence) return;
  }
  terminal.options.fontFamily = option.cssFamily;
  terminal.options.fontSize = size;
  terminal.options.lineHeight = option.lineHeight;
  terminal.options.fontWeight = '400';
  terminal.options.fontWeightBold = '700';
  terminal.refresh(0, Math.max(0, terminal.rows - 1));
  fitAndNotify();
}

function applyAppearance(theme: ThemeId, font: FontId, forceFont = false): void {
  if (theme !== selectedTheme) {
    selectedTheme = theme;
    syncTheme();
  }
  if (forceFont || font !== selectedFont) {
    selectedFont = font;
    void applyFont(font);
  }
}

function asAppearance(value: unknown): AppearancePreferences | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (!isThemeId(raw.theme) || !isFontId(raw.font)) return undefined;
  return { theme: raw.theme, font: raw.font };
}

function applyLanguage(): void {
  document.documentElement.lang = isZh ? 'zh-CN' : 'en';
  document.title = t('title');
  terminalRoot.setAttribute('aria-label', t('aria'));
}
applyLanguage();

function color(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

type TerminalTheme = NonNullable<ConstructorParameters<typeof Terminal>[0]>['theme'];
interface ResolvedTheme {
  theme: TerminalTheme;
  webglTheme: TerminalTheme;
  background: string;
  foreground: string;
  selectionActive: number;
  selectionInactive: number;
  followsApp: boolean;
}

const isMacPlatform = /Mac/.test(navigator.platform);
let selectedTheme: ThemeId = DEFAULT_APPEARANCE.theme;
let selectedFont: FontId = DEFAULT_APPEARANCE.font;

let colorProbeContext: CanvasRenderingContext2D | null = null;
function parseCssColor(value: string): [number, number, number] | undefined {
  if (!colorProbeContext) colorProbeContext = document.createElement('canvas').getContext('2d');
  const context = colorProbeContext;
  if (!context) return undefined;
  context.fillStyle = '#000000';
  context.fillStyle = value;
  const normalized = context.fillStyle;
  if (normalized.startsWith('#')) {
    const hex = normalized.slice(1);
    if (hex.length === 6) {
      return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
    }
  }
  const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(normalized);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

function blendCssColor(background: string, tint: string, alpha: number): string {
  const base = parseCssColor(background);
  const foreground = parseCssColor(tint);
  if (!base || !foreground) return tint;
  const ratio = Math.max(0, Math.min(1, alpha));
  const channels = base.map((value, index) => Math.round(value * (1 - ratio) + foreground[index] * ratio));
  return `#${channels.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
}

function appTheme(): ResolvedTheme {
  const style = getComputedStyle(document.documentElement);
  const declaredMode = style.getPropertyValue('--finch-theme-mode').trim();
  const dark = declaredMode === 'dark' || (!declaredMode && matchMedia('(prefers-color-scheme: dark)').matches);
  const background = color('--finch-bg-root', dark ? '#17171a' : '#ffffff');
  const foreground = color('--finch-text-primary', dark ? '#eeeeee' : '#202124');
  const cursor = color('--finch-accent', dark ? '#70a889' : '#3f6b56');
  const selectionActive = 0.34;
  const selectionInactive = 0.2;
  const domTheme: TerminalTheme = {
    background,
    foreground,
    cursor,
    cursorAccent: background,
    selectionBackground: cursor,
  };
  return {
    theme: domTheme,
    webglTheme: {
      ...domTheme,
      selectionBackground: blendCssColor(background, cursor, selectionActive),
      selectionInactiveBackground: blendCssColor(background, cursor, selectionInactive),
    },
    background,
    foreground,
    selectionActive,
    selectionInactive,
    followsApp: true,
  };
}

function paletteTheme(palette: TerminalPalette, webgl: boolean): TerminalTheme {
  const theme: TerminalTheme = {
    background: palette.background,
    foreground: palette.foreground,
    cursor: palette.cursor,
    cursorAccent: palette.background,
    selectionBackground: palette.selection,
    black: palette.black,
    red: palette.red,
    green: palette.green,
    yellow: palette.yellow,
    blue: palette.blue,
    magenta: palette.magenta,
    cyan: palette.cyan,
    white: palette.white,
    brightBlack: palette.brightBlack,
    brightRed: palette.brightRed,
    brightGreen: palette.brightGreen,
    brightYellow: palette.brightYellow,
    brightBlue: palette.brightBlue,
    brightMagenta: palette.brightMagenta,
    brightCyan: palette.brightCyan,
    brightWhite: palette.brightWhite,
  };
  if (!webgl) return theme;
  return {
    ...theme,
    selectionBackground: blendCssColor(palette.background, palette.selection, palette.selectionActive),
    selectionInactiveBackground: blendCssColor(palette.background, palette.selection, palette.selectionInactive),
  };
}

function resolveTheme(themeId: ThemeId): ResolvedTheme {
  if (themeId === 'app') return appTheme();
  const palette = themeOption(themeId).palette;
  if (!palette) return appTheme();
  return {
    theme: paletteTheme(palette, false),
    webglTheme: paletteTheme(palette, true),
    background: palette.background,
    foreground: palette.foreground,
    selectionActive: palette.selectionActive,
    selectionInactive: palette.selectionInactive,
    followsApp: false,
  };
}

const initialFont = fontOption(selectedFont);
const terminal = new Terminal({
  allowProposedApi: false,
  cursorBlink: true,
  cursorStyle: 'block',
  convertEol: false,
  fontFamily: initialFont.cssFamily,
  fontSize: isMacPlatform ? initialFont.fontSizeMac : initialFont.fontSizeOther,
  fontWeight: '400',
  fontWeightBold: '700',
  lineHeight: initialFont.lineHeight,
  overviewRuler: { width: 6 },
  scrollback: 10_000,
  theme: resolveTheme(selectedTheme).theme,
});
const fitAddon = new FitAddon();
let scrollbarHideTimer = 0;
terminal.loadAddon(fitAddon);
terminal.open(terminalRoot);

let webglAddon: WebglAddon | undefined;
let webglActive = false;
try {
  const addon = new WebglAddon();
  addon.onContextLoss(() => {
    addon.dispose();
    if (webglAddon === addon) {
      webglAddon = undefined;
      webglActive = false;
      appliedThemeSignature = '';
      syncTheme();
    }
  });
  terminal.loadAddon(addon);
  webglAddon = addon;
  webglActive = true;
} catch {
  // No WebGL: the DOM renderer plus its selection-overlay patch stays in use.
  webglActive = false;
}

function revealScrollbar(): void {
  terminalRoot.dataset.scrolling = '';
  window.clearTimeout(scrollbarHideTimer);
  scrollbarHideTimer = window.setTimeout(() => {
    delete terminalRoot.dataset.scrolling;
  }, 900);
}

terminal.onScroll(revealScrollbar);
const viewport = terminalRoot.querySelector<HTMLElement>('.xterm-viewport');
viewport?.addEventListener('scroll', revealScrollbar, { passive: true });

let initialized = false;
let resizeFrame = 0;
let themeSyncFrame = 0;
let appliedThemeSignature = '';
let cwd = '';
let panelReadySent = false;

function applyPagePalette(resolved: ResolvedTheme): void {
  const rootStyle = document.documentElement.style;
  if (resolved.followsApp) {
    rootStyle.removeProperty('--terminal-bg');
    rootStyle.removeProperty('--terminal-text');
    rootStyle.removeProperty('--terminal-border');
  } else {
    rootStyle.setProperty('--terminal-bg', resolved.background);
    rootStyle.setProperty('--terminal-text', resolved.foreground);
    rootStyle.setProperty('--terminal-border', resolved.background);
  }
  terminalRoot.style.setProperty('--terminal-selection-active-opacity', String(resolved.selectionActive));
  terminalRoot.style.setProperty('--terminal-selection-inactive-opacity', String(resolved.selectionInactive));
}

function syncTheme(): void {
  const resolved = resolveTheme(selectedTheme);
  const signature = JSON.stringify({ selectedTheme, webglActive, resolved });
  if (signature === appliedThemeSignature) return;
  appliedThemeSignature = signature;
  terminal.options.theme = webglActive ? resolved.webglTheme : resolved.theme;
  applyPagePalette(resolved);
}

function scheduleThemeSync(): void {
  cancelAnimationFrame(themeSyncFrame);
  themeSyncFrame = requestAnimationFrame(() => {
    // Finch updates its root marker before all injected CSS variables have
    // necessarily reached computed style. Read them on the following frame.
    themeSyncFrame = requestAnimationFrame(syncTheme);
  });
}

function compactCwd(value: string): string {
  const normalized = value.replace(/[\\/]+$/, '');
  const segments = normalized.split(/[\\/]+/).filter(Boolean);
  return segments.length ? `…/${segments[segments.length - 1]}` : t('title');
}

let commandTitle = '';
function updatePanelTitle(): void {
  const title = commandTitle || compactCwd(cwd);
  document.title = title;
  void bridge?.panel?.setTitle(title).catch(() => {});
}

// xterm parses OSC 0/2 even when the PTY splits an escape across writes.
terminal.onTitleChange((title) => {
  commandTitle = Array.from(title.replace(/[\p{Cc}\p{Bidi_Control}]/gu, '').trim()).slice(0, 160).join('');
  updatePanelTitle();
});

function clearCommandTitle(): void {
  commandTitle = '';
  updatePanelTitle();
}

function post(message: Record<string, unknown>): void {
  bridge?.postMessage(message);
}

interface PendingDrop {
  resolve(paths: string[]): void;
  reject(error: Error): void;
  timer: number;
}
const pendingDrops = new Map<string, PendingDrop>();
let dropSequence = 0;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read dropped file.'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Could not read dropped file.'));
    reader.readAsDataURL(file);
  });
}

function quoteDroppedPath(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./\\-]+$/.test(value)) return value;
  if (/win/i.test(navigator.platform)) return `"${value.replace(/"/g, '\\"')}"`;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function insertDroppedPaths(paths: string[]): void {
  if (!paths.length) return;
  terminal.paste(paths.map(quoteDroppedPath).join(' '));
  terminal.focus();
}

async function handleDroppedFiles(files: File[]): Promise<void> {
  if (!files.length) return;
  const directPaths = files.map((file) => (file as File & { path?: string }).path ?? '');
  if (directPaths.every(Boolean)) {
    insertDroppedPaths(directPaths);
    return;
  }
  try {
    const payload = await Promise.all(files.map(async (file) => ({
      name: file.name || 'dropped-file',
      dataUrl: await readFileAsDataUrl(file),
    })));
    const requestId = `drop-${Date.now().toString(36)}-${++dropSequence}`;
    const paths = await new Promise<string[]>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        pendingDrops.delete(requestId);
        reject(new Error('Timed out while saving dropped files.'));
      }, 15000);
      pendingDrops.set(requestId, { resolve, reject, timer });
      post({ type: 'dropFiles', requestId, files: payload });
    });
    insertDroppedPaths(paths);
  } catch (error) {
    console.warn('Could not insert dropped file:', error);
  }
}

function hasDroppedFiles(event: DragEvent): boolean {
  const transfer = event.dataTransfer;
  if (!transfer) return false;
  return transfer.files.length > 0 || Array.from(transfer.types).includes('Files');
}

function sendPanelReady(): void {
  if (panelReadySent) return;
  panelReadySent = true;
  fitAddon.fit();
  post({ type: 'panelReady', cwd, cols: terminal.cols, rows: terminal.rows });
}

function fitAndNotify(): void {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    try {
      fitAddon.fit();
      post({ type: 'terminalResize', cols: terminal.cols, rows: terminal.rows });
    } catch {
      // The panel can report a transient zero-sized layout while navigating.
    }
  });
}

function copySelection(): boolean {
  const selection = terminal.getSelection();
  if (!selection) return false;
  navigator.clipboard?.writeText(selection).catch(() => {
    // Clipboard access can be rejected while the panel is unfocused. xterm draws
    // its selection on a canvas, so fall back to a throwaway DOM node instead.
    const carrier = document.createElement('textarea');
    carrier.value = selection;
    carrier.setAttribute('aria-hidden', 'true');
    carrier.style.position = 'fixed';
    carrier.style.opacity = '0';
    document.body.appendChild(carrier);
    carrier.select();
    try {
      document.execCommand('copy');
    } finally {
      carrier.remove();
      terminal.focus();
    }
  });
  return true;
}

// Ctrl+Shift+C has no default browser action, so without this the shortcut does
// nothing on Linux and Windows. Paste already works through Chromium's built-in
// "paste as plain text", so leave Ctrl+Shift+V alone rather than risk breaking
// it behind a clipboard-read permission prompt. macOS keeps Cmd+C/Cmd+V.
terminal.attachCustomKeyEventHandler((event) => {
  if (event.type !== 'keydown') return true;
  if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return true;
  if (event.code !== 'KeyC' && event.key.toLowerCase() !== 'c') return true;
  // With no selection, fall through so the keypress keeps its normal meaning.
  if (!copySelection()) return true;
  event.preventDefault();
  return false;
});

// ── Ctrl/Cmd-click to open a URL ────────────────────────────────────────────
// Underlining every URL all the time would fight with the terminal's own
// colouring, so links stay invisible until the modifier is down, exactly like
// an editor. xterm tracks reassignment of `decorations`, so a hovered link
// restyles the moment the key state changes.
const isMac = /mac|iphone|ipad/i.test(navigator.userAgent);
const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s<>"'`\u0000-\u001f]{2,}/g;
const TRAILING_PUNCTUATION = /[.,;:!?'"]+$/;
const BRACKET_PAIRS: ReadonlyArray<readonly [string, string]> = [['(', ')'], ['[', ']'], ['{', '}']];

let modifierHeld = false;
const liveLinks = new Set<ILink>();

function hasModifier(event: { ctrlKey: boolean; metaKey: boolean }): boolean {
  return isMac ? event.metaKey : event.ctrlKey;
}

function setModifier(held: boolean): void {
  if (held === modifierHeld) return;
  modifierHeld = held;
  for (const link of liveLinks) link.decorations = { pointerCursor: held, underline: held };
}

function occurrences(text: string, character: string): number {
  let count = 0;
  for (const char of text) if (char === character) count += 1;
  return count;
}

// Shells and log lines love to wrap or follow a URL with punctuation, and that
// trailing noise is almost never part of the address.
function tidyUrl(raw: string): string {
  let url = raw.replace(TRAILING_PUNCTUATION, '');
  let trimming = true;
  while (trimming) {
    trimming = false;
    for (const [open, close] of BRACKET_PAIRS) {
      if (url.endsWith(close) && occurrences(url, open) < occurrences(url, close)) {
        url = url.slice(0, -1).replace(TRAILING_PUNCTUATION, '');
        trimming = true;
      }
    }
  }
  return url;
}

interface CellRef {
  x: number;
  y: number;
}

// A long URL is split across several buffer lines, so scan the whole wrapped
// block and keep a per-character cell map: with wide glyphs on the line, a
// string index is not a column.
function collectWrappedBlock(lineIndex: number): { text: string; cells: CellRef[] } | undefined {
  const buffer = terminal.buffer.active;
  if (lineIndex < 0 || lineIndex >= buffer.length) return undefined;
  let start = lineIndex;
  while (start > 0 && buffer.getLine(start)?.isWrapped) start -= 1;
  let end = lineIndex;
  while (end + 1 < buffer.length && buffer.getLine(end + 1)?.isWrapped) end += 1;

  let text = '';
  const cells: CellRef[] = [];
  for (let y = start; y <= end; y += 1) {
    const line = buffer.getLine(y);
    if (!line) continue;
    for (let x = 0; x < line.length; x += 1) {
      const cell = line.getCell(x);
      if (!cell) continue;
      // Width 0 is the trailing half of a wide glyph and holds no character.
      if (cell.getWidth() === 0) continue;
      const chars = cell.getChars() || ' ';
      for (let index = 0; index < chars.length; index += 1) cells.push({ x, y });
      text += chars;
    }
  }
  return { text, cells };
}

function createLink(range: IBufferRange, url: string): ILink {
  const link: ILink = {
    range,
    text: url,
    decorations: { pointerCursor: modifierHeld, underline: modifierHeld },
    activate(event, text) {
      if (!hasModifier(event)) return;
      post({ type: 'openUrl', url: /^www\./i.test(text) ? `https://${text}` : text });
    },
    dispose() {
      liveLinks.delete(link);
    },
  };
  liveLinks.add(link);
  return link;
}

terminal.registerLinkProvider({
  provideLinks(bufferLineNumber, callback) {
    const block = collectWrappedBlock(bufferLineNumber - 1);
    if (!block) {
      callback(undefined);
      return;
    }
    const links: ILink[] = [];
    for (const match of block.text.matchAll(URL_PATTERN)) {
      if (typeof match.index !== 'number') continue;
      const url = tidyUrl(match[0]);
      if (url.length < 5) continue;
      const first = block.cells[match.index];
      const last = block.cells[match.index + url.length - 1];
      if (!first || !last) continue;
      links.push(createLink({
        start: { x: first.x + 1, y: first.y + 1 },
        end: { x: last.x + 1, y: last.y + 1 },
      }, url));
    }
    callback(links.length ? links : undefined);
  },
});

window.addEventListener('keydown', (event) => {
  if (hasModifier(event)) setModifier(true);
});
window.addEventListener('keyup', (event) => {
  if (!hasModifier(event)) setModifier(false);
});
window.addEventListener('blur', () => setModifier(false));

terminal.onData((data) => post({ type: 'terminalInput', data }));
terminal.onResize(({ cols, rows }) => post({ type: 'terminalResize', cols, rows }));

bridge?.onMessage((raw) => {
  const message = raw as HostMessage;
  if (message.type === 'finch:env') {
    cwd = String(message.cwd ?? cwd);
    isZh = /^zh/i.test(String(message.locale ?? navigator.language ?? ''));
    applyLanguage();
    updatePanelTitle();
    scheduleThemeSync();
    sendPanelReady();
    return;
  }
  if (message.type === 'finch:menu') {
    const itemId = String(message.itemId ?? '');
    if (itemId === 'new-tab' || itemId === 'new-session') {
      post({ type: 'newTab' });
      return;
    }
    if (itemId.startsWith('font:')) {
      const font = itemId.slice('font:'.length);
      if (isFontId(font) && font !== selectedFont) {
        selectedFont = font;
        void applyFont(font);
        post({ type: 'appearanceChange', theme: selectedTheme, font });
      }
      return;
    }
    if (itemId.startsWith('theme:')) {
      const theme = itemId.slice('theme:'.length);
      if (isThemeId(theme) && theme !== selectedTheme) {
        selectedTheme = theme;
        syncTheme();
        post({ type: 'appearanceChange', theme, font: selectedFont });
      }
      return;
    }
    if (itemId === 'clear') {
      terminal.clear();
    }
    return;
  }
  if (message.type === 'terminalInit') {
    terminal.reset();
    cwd = String(message.cwd ?? cwd);
    clearCommandTitle();
    if (typeof message.data === 'string' && message.data) {
      terminal.write(message.data, message.running === false ? clearCommandTitle : undefined);
    }
    const appearance = asAppearance(message.appearance);
    if (appearance) applyAppearance(appearance.theme, appearance.font, true);
    initialized = true;
    terminal.focus();
    fitAndNotify();
    return;
  }
  if (message.type === 'appearance') {
    const appearance = asAppearance(message.preferences);
    if (appearance) applyAppearance(appearance.theme, appearance.font);
    return;
  }
  if (message.type === 'terminalStarted') {
    cwd = String(message.cwd ?? cwd);
    updatePanelTitle();
    terminal.focus();
    return;
  }
  if (message.type === 'terminalCwd') {
    cwd = String(message.cwd ?? cwd);
    updatePanelTitle();
    return;
  }
  if (message.type === 'terminalData' && typeof message.data === 'string') {
    terminal.write(message.data);
    return;
  }
  if (message.type === 'droppedFiles') {
    const requestId = String(message.requestId ?? '');
    const pending = pendingDrops.get(requestId);
    if (!pending) return;
    pendingDrops.delete(requestId);
    window.clearTimeout(pending.timer);
    if (Array.isArray(message.paths)) {
      pending.resolve(message.paths.filter((item): item is string => typeof item === 'string'));
    } else {
      pending.reject(new Error(String(message.error ?? 'Could not save dropped files.')));
    }
    return;
  }
  if (message.type === 'terminalExit') {
    // Drain queued title changes before restoring the directory.
    terminal.write('', clearCommandTitle);
    return;
  }
  if (message.type === 'terminalError') {
    const detail = String(message.message ?? 'Unknown error');
    terminal.writeln(`\r\n\x1b[31m${t('failedDetail')}: ${detail}\x1b[0m`);
  }
});

window.addEventListener('dragover', (event) => {
  if (!hasDroppedFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  terminalRoot.dataset.dropActive = '';
}, true);
window.addEventListener('dragleave', (event) => {
  if (event.relatedTarget === null) delete terminalRoot.dataset.dropActive;
}, true);
window.addEventListener('drop', (event) => {
  delete terminalRoot.dataset.dropActive;
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  event.stopPropagation();
  terminal.focus();
  void handleDroppedFiles(Array.from(event.dataTransfer.files));
}, true);

new ResizeObserver(fitAndNotify).observe(terminalRoot);
new MutationObserver(scheduleThemeSync).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', scheduleThemeSync);
// Some host theme updates replace stylesheet contents without mutating the
// document root. A cheap signature check catches that path without repainting
// xterm when the computed palette is unchanged.
window.setInterval(syncTheme, 250);
syncTheme();
void applyFont(selectedFont);
window.addEventListener('focus', () => terminal.focus());
document.addEventListener('click', () => terminal.focus());

requestAnimationFrame(() => {
  fitAddon.fit();
});
