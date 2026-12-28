import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import './panel.css';
import { TerminalPane } from './terminal-pane';
import {
  clampSplitRatio, collectLeaves, firstLeaf, maxSequence, removeLeaf, sanitizeLayout, splitLeaf,
  type LayoutNode, type SplitDirection, type SplitNode,
} from './layout';
import {
  DEFAULT_APPEARANCE, fontOption, isFontId, isThemeId, themeOption,
  type AppearancePreferences, type FontId, type TerminalPalette, type ThemeId,
} from './appearance';
import enUS from '../i18n/en-US.json';
import zhCN from '../i18n/zh-CN.json';

declare global {
  interface Window {
    finch?: {
      postMessage(message: unknown): void;
      onMessage(listener: (message: unknown) => void): unknown;
      panel?: { setTitle(title: string): Promise<void> };
      ui?: { toast(options: { title: string; variant?: string }): Promise<unknown> };
    };
  }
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

const bridge = window.finch;
const layoutRoot = document.getElementById('terminals');
if (!layoutRoot) throw new Error('Terminal panel markup is incomplete.');
const root = layoutRoot;
let isZh = /^zh/i.test(navigator.language || '');
let selectedTheme: ThemeId = DEFAULT_APPEARANCE.theme;
let selectedFont: FontId = DEFAULT_APPEARANCE.font;
let themeSyncFrame = 0;
let appliedThemeSignature = '';

function color(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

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
    if (hex.length === 6) return [0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16)) as [number, number, number];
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
  const theme: TerminalTheme = { background, foreground, cursor, cursorAccent: background, selectionBackground: cursor };
  return {
    theme,
    webglTheme: {
      ...theme,
      selectionBackground: blendCssColor(background, cursor, selectionActive),
      selectionInactiveBackground: blendCssColor(background, cursor, selectionInactive),
    },
    background, foreground, selectionActive, selectionInactive, followsApp: true,
  };
}

function paletteTheme(palette: TerminalPalette, webgl: boolean): TerminalTheme {
  const theme: TerminalTheme = {
    background: palette.background, foreground: palette.foreground,
    cursor: palette.cursor, cursorAccent: palette.background, selectionBackground: palette.selection,
    black: palette.black, red: palette.red, green: palette.green, yellow: palette.yellow,
    blue: palette.blue, magenta: palette.magenta, cyan: palette.cyan, white: palette.white,
    brightBlack: palette.brightBlack, brightRed: palette.brightRed, brightGreen: palette.brightGreen,
    brightYellow: palette.brightYellow, brightBlue: palette.brightBlue, brightMagenta: palette.brightMagenta,
    brightCyan: palette.brightCyan, brightWhite: palette.brightWhite,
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
    theme: paletteTheme(palette, false), webglTheme: paletteTheme(palette, true),
    background: palette.background, foreground: palette.foreground,
    selectionActive: palette.selectionActive, selectionInactive: palette.selectionInactive, followsApp: false,
  };
}

function asAppearance(value: unknown): AppearancePreferences | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  return isThemeId(raw.theme) && isFontId(raw.font) ? { theme: raw.theme, font: raw.font } : undefined;
}

const panes = new Map<string, TerminalPane>();
const titles = new Map<string, string>();
let layout: LayoutNode = { kind: 'leaf', id: 'main' };
let activePaneId = 'main';
let paneSequence = 0;
let splitSequence = 0;
let layoutRestored = false;
const isMacPlatform = /Mac/.test(navigator.platform);
const CLOSE_SPLIT_SHORTCUT = isMacPlatform ? '⇧⌘X' : 'Ctrl+Shift+X';

function isCloseSplitShortcut(event: KeyboardEvent): boolean {
  const isX = event.code === 'KeyX' || event.key.toLowerCase() === 'x';
  if (!isX || event.altKey) return false;
  return isMacPlatform
    ? event.metaKey && event.shiftKey && !event.ctrlKey
    : event.ctrlKey && event.shiftKey && !event.metaKey;
}

function persistLayout(): void {
  post({ type: 'layoutChange', layout });
}

function post(message: Record<string, unknown>): void { bridge?.postMessage(message); }
function activePane(): TerminalPane { return panes.get(activePaneId) ?? panes.values().next().value as TerminalPane; }

function contextMenuLabels() {
  return isZh ? zhCN.contextMenu : enUS.contextMenu;
}

function updateActiveTitle(): void {
  const title = titles.get(activePaneId) || (isZh ? zhCN.appPanel.title : enUS.appPanel.title);
  document.title = title;
  void bridge?.panel?.setTitle(title).catch(() => {});
}

function setActive(id: string, focus = false): void {
  if (!panes.has(id)) return;
  activePaneId = id;
  for (const [paneId, pane] of panes) pane.element.dataset.active = String(paneId === id);
  updateActiveTitle();
  if (focus) activePane().focus();
}

function createPane(id: string, cwd: string): TerminalPane {
  const pane = new TerminalPane({
    id, cwd, font: selectedFont, theme: resolveTheme(selectedTheme), post,
    onTitle: (paneId, title) => {
      titles.set(paneId, title);
      if (paneId === activePaneId) updateActiveTitle();
    },
    onFocus: (paneId) => {
      if (paneId !== activePaneId) setActive(paneId);
    },
    onCloseSplit: () => closeActiveSplit(),
  });
  panes.set(id, pane);
  return pane;
}

function findSplit(node: LayoutNode, id: string): SplitNode | undefined {
  if (node.kind === 'leaf') return undefined;
  if (node.id === id) return node;
  return findSplit(node.first, id) || findSplit(node.second, id);
}

function resizeDivider(node: SplitNode, divider: HTMLElement, event: PointerEvent): void {
  event.preventDefault();
  event.stopPropagation();
  closeContextMenu();
  const parent = divider.parentElement;
  if (!parent) return;
  const rect = parent.getBoundingClientRect();
  const horizontal = node.axis === 'row';
  const available = (horizontal ? rect.width : rect.height) - divider.getBoundingClientRect()[horizontal ? 'width' : 'height'];
  const minimum = horizontal ? 120 : 72;
  divider.setPointerCapture(event.pointerId);
  divider.dataset.dragging = '';
  const update = (position: number) => {
    const start = horizontal ? rect.left : rect.top;
    node.ratio = clampSplitRatio((position - start) / available, available, minimum);
    const first = divider.previousElementSibling as HTMLElement | null;
    const second = divider.nextElementSibling as HTMLElement | null;
    if (first) first.style.flexGrow = String(node.ratio);
    if (second) second.style.flexGrow = String(1 - node.ratio);
  };
  const move = (moveEvent: PointerEvent) => update(horizontal ? moveEvent.clientX : moveEvent.clientY);
  const finish = () => {
    delete divider.dataset.dragging;
    divider.removeEventListener('pointermove', move);
    divider.removeEventListener('pointerup', finish);
    divider.removeEventListener('pointercancel', finish);
    fitAll();
    persistLayout();
  };
  divider.addEventListener('pointermove', move);
  divider.addEventListener('pointerup', finish);
  divider.addEventListener('pointercancel', finish);
  update(horizontal ? event.clientX : event.clientY);
}

function renderNode(node: LayoutNode): HTMLElement {
  if (node.kind === 'leaf') {
    const pane = panes.get(node.id);
    if (!pane) throw new Error(`Missing terminal pane: ${node.id}`);
    return pane.element;
  }
  const container = document.createElement('div');
  container.className = `terminal-split ${node.axis}`;
  container.dataset.splitId = node.id;
  const first = document.createElement('div');
  first.className = 'split-child';
  first.style.flexGrow = String(node.ratio);
  first.append(renderNode(node.first));
  const divider = document.createElement('div');
  divider.className = 'split-divider';
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-orientation', node.axis === 'row' ? 'vertical' : 'horizontal');
  divider.tabIndex = 0;
  divider.addEventListener('pointerdown', (event) => resizeDivider(node, divider, event));
  divider.addEventListener('keydown', (event) => {
    const decrease = node.axis === 'row' ? event.key === 'ArrowLeft' : event.key === 'ArrowUp';
    const increase = node.axis === 'row' ? event.key === 'ArrowRight' : event.key === 'ArrowDown';
    if (!decrease && !increase) return;
    event.preventDefault();
    node.ratio = clampSplitRatio(node.ratio + (increase ? 0.05 : -0.05), 1000, 120);
    first.style.flexGrow = String(node.ratio);
    second.style.flexGrow = String(1 - node.ratio);
    fitAll();
    persistLayout();
  });
  const second = document.createElement('div');
  second.className = 'split-child';
  second.style.flexGrow = String(1 - node.ratio);
  second.append(renderNode(node.second));
  container.append(first, divider, second);
  return container;
}

function renderLayout(): void {
  const scrollPositions = new Map<string, number>();
  for (const [id, pane] of panes) scrollPositions.set(id, pane.captureScrollTop());
  root.replaceChildren(renderNode(layout));
  for (const [id, pane] of panes) {
    pane.element.dataset.active = String(id === activePaneId);
    const top = scrollPositions.get(id);
    if (top) pane.restoreScrollTop(top);
  }
}

function fitAll(): void {
  for (const pane of panes.values()) pane.fit();
}

function splitActive(direction: SplitDirection): void {
  const source = activePane();
  if (!source) return;
  const id = `pane-${++paneSequence}`;
  const splitId = `split-${++splitSequence}`;
  const pane = createPane(id, source.cwdValue);
  layout = splitLeaf(layout, activePaneId, id, splitId, direction);
  activePaneId = id;
  renderLayout();
  pane.mount();
  pane.start();
  setActive(id, true);
  fitAll();
  persistLayout();
  requestAnimationFrame(() => {
    if (activePaneId === id) pane.focus();
  });
}

function closeActiveSplit(): boolean {
  if (layout.kind === 'leaf') return false;
  const closingId = activePaneId;
  const remaining = removeLeaf(layout, closingId);
  if (!remaining) return false;
  post({ type: 'closePane', paneId: closingId });
  panes.get(closingId)?.dispose();
  panes.delete(closingId);
  titles.delete(closingId);
  layout = remaining;
  activePaneId = firstLeaf(layout);
  renderLayout();
  setActive(activePaneId, true);
  fitAll();
  persistLayout();
  return true;
}

function restoreLayout(saved: LayoutNode, cwd: string): void {
  if (layoutRestored || layout.kind !== 'leaf' || saved.kind !== 'split') return;
  layoutRestored = true;
  const leaves = collectLeaves(saved);
  paneSequence = Math.max(paneSequence, maxSequence(saved, 'pane-'));
  splitSequence = Math.max(splitSequence, maxSequence(saved, 'split-'));
  const added: TerminalPane[] = [];
  for (const id of leaves) {
    if (panes.has(id)) continue;
    added.push(createPane(id, cwd));
  }
  layout = saved;
  renderLayout();
  for (const pane of added) {
    pane.mount();
    pane.start(cwd);
  }
  setActive(activePaneId, true);
  fitAll();
}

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
}

function syncTheme(): void {
  const resolved = resolveTheme(selectedTheme);
  const signature = JSON.stringify({ selectedTheme, resolved });
  if (signature === appliedThemeSignature) return;
  appliedThemeSignature = signature;
  applyPagePalette(resolved);
  for (const pane of panes.values()) pane.applyTheme(resolved);
}

function scheduleThemeSync(): void {
  cancelAnimationFrame(themeSyncFrame);
  themeSyncFrame = requestAnimationFrame(() => {
    themeSyncFrame = requestAnimationFrame(syncTheme);
  });
}

function applyAppearance(preferences: AppearancePreferences, forceFont = false): void {
  const themeChanged = preferences.theme !== selectedTheme;
  selectedTheme = preferences.theme;
  if (themeChanged) syncTheme();
  if (forceFont || preferences.font !== selectedFont) {
    selectedFont = preferences.font;
    for (const pane of panes.values()) void pane.applyFont(selectedFont);
  }
}

// Finch's Webview bridge has no native context-menu API. Keep this menu inside
// the terminal surface, with native-menu keyboard behavior and platform styling.
const contextMenu = document.createElement('div');
contextMenu.id = 'terminal-context-menu';
contextMenu.setAttribute('role', 'menu');
contextMenu.hidden = true;
document.body.append(contextMenu);
let contextPaneId = '';
let contextSelection = '';

interface ContextItem { id?: string; label?: string; shortcut?: string; disabled?: boolean; separator?: boolean }

function closeContextMenu(): void {
  contextMenu.hidden = true;
  contextMenu.replaceChildren();
  contextPaneId = '';
  contextSelection = '';
}

async function runContextAction(id: string): Promise<void> {
  const pane = panes.get(contextPaneId);
  const selection = contextSelection;
  contextMenu.hidden = true;
  if (!pane) return;
  setActive(pane.id);
  switch (id) {
    case 'copy':
      pane.copySelection(selection);
      break;
    case 'paste':
      try {
        const text = await navigator.clipboard.readText();
        if (text) pane.paste(text);
        pane.focus();
      } catch {
        void bridge?.ui?.toast({ title: contextMenuLabels().clipboardError, variant: 'warning' }).catch(() => {});
      }
      break;
    case 'split-right': splitActive('right'); break;
    case 'split-left': splitActive('left'); break;
    case 'split-down': splitActive('down'); break;
    case 'split-up': splitActive('up'); break;
    case 'close-split': closeActiveSplit(); break;
  }
  closeContextMenu();
}

function showContextMenu(event: MouseEvent, pane: TerminalPane): void {
  event.preventDefault();
  event.stopPropagation();
  setActive(pane.id);
  contextPaneId = pane.id;
  if (pane.selectionValue) contextSelection = pane.selectionValue;
  const labels = contextMenuLabels();
  const items: ContextItem[] = [
    { id: 'copy', label: labels.copy, disabled: !contextSelection },
    { id: 'paste', label: labels.paste },
    { separator: true },
    { id: 'split-right', label: labels['split-right'] },
    { id: 'split-left', label: labels['split-left'] },
    { id: 'split-down', label: labels['split-down'] },
    { id: 'split-up', label: labels['split-up'] },
    { separator: true },
    { id: 'close-split', label: labels['close-split'], shortcut: CLOSE_SPLIT_SHORTCUT, disabled: layout.kind === 'leaf' },
  ];
  contextMenu.replaceChildren();
  for (const item of items) {
    if (item.separator) {
      const separator = document.createElement('div');
      separator.className = 'context-separator';
      separator.setAttribute('role', 'separator');
      contextMenu.append(separator);
      continue;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'context-item';
    button.setAttribute('role', 'menuitem');
    const label = document.createElement('span');
    label.className = 'context-label';
    label.textContent = item.label ?? '';
    button.append(label);
    if (item.shortcut) {
      const kbd = document.createElement('kbd');
      kbd.className = 'context-kbd';
      kbd.textContent = item.shortcut;
      button.append(kbd);
    }
    button.disabled = Boolean(item.disabled);
    button.addEventListener('pointerdown', (pointerEvent) => pointerEvent.preventDefault());
    button.addEventListener('click', () => void runContextAction(item.id ?? ''));
    contextMenu.append(button);
  }
  contextMenu.hidden = false;
  const rect = contextMenu.getBoundingClientRect();
  contextMenu.style.left = `${Math.max(4, Math.min(event.clientX, window.innerWidth - rect.width - 4))}px`;
  contextMenu.style.top = `${Math.max(4, Math.min(event.clientY, window.innerHeight - rect.height - 4))}px`;
  contextMenu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
}

window.addEventListener('keydown', (event) => {
  for (const pane of panes.values()) pane.syncModifierState(event);
}, true);
window.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || !contextMenu.hidden) return;
  if (!isCloseSplitShortcut(event)) return;
  if (closeActiveSplit()) event.preventDefault();
});
window.addEventListener('keyup', (event) => {
  for (const pane of panes.values()) pane.syncModifierState(event);
}, true);
root.addEventListener('contextmenu', (event) => {
  const element = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-pane-id]') : null;
  const pane = element ? panes.get(element.dataset.paneId ?? '') : undefined;
  if (pane) showContextMenu(event, pane);
});
root.addEventListener('pointerdown', (event) => {
  const element = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-pane-id]') : null;
  const paneId = element?.dataset.paneId;
  if (paneId) {
    const pane = panes.get(paneId);
    setActive(paneId, event.button === 0 && Boolean(pane && !pane.hasFocus()));
    if (event.button === 2) {
      contextPaneId = paneId;
      contextSelection = pane?.selectionValue ?? '';
    }
  }
}, true);
document.addEventListener('pointerdown', (event) => {
  if (!contextMenu.hidden && !contextMenu.contains(event.target as Node)) closeContextMenu();
}, true);
document.addEventListener('keydown', (event) => {
  if (contextMenu.hidden) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    closeContextMenu();
    activePane()?.focus();
    return;
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  const buttons = Array.from(contextMenu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
  const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const delta = event.key === 'ArrowDown' ? 1 : -1;
  buttons[(current + delta + buttons.length) % buttons.length]?.focus();
});
window.addEventListener('blur', () => {
  closeContextMenu();
  for (const pane of panes.values()) pane.syncModifierState({ ctrlKey: false, metaKey: false });
});
window.addEventListener('resize', () => { closeContextMenu(); fitAll(); });

bridge?.onMessage((raw) => {
  const message = raw as { type?: string; paneId?: string; [key: string]: unknown };
  if (message.type === 'finch:env') {
    isZh = /^zh/i.test(String(message.locale ?? navigator.language ?? ''));
    document.documentElement.lang = isZh ? 'zh-CN' : 'en';
    panes.get('main')?.start(String(message.cwd ?? ''));
    updateActiveTitle();
    scheduleThemeSync();
    return;
  }
  if (message.type === 'finch:menu') {
    const itemId = String(message.itemId ?? '');
    if (itemId === 'new-tab' || itemId === 'new-session') {
      post({ type: 'newTab', paneId: activePaneId });
      return;
    }
    if (itemId.startsWith('font:')) {
      const font = itemId.slice(5);
      if (isFontId(font)) {
        applyAppearance({ theme: selectedTheme, font });
        post({ type: 'appearanceChange', theme: selectedTheme, font: selectedFont });
      }
      return;
    }
    if (itemId.startsWith('theme:')) {
      const theme = itemId.slice(6);
      if (isThemeId(theme)) {
        applyAppearance({ theme, font: selectedFont });
        post({ type: 'appearanceChange', theme: selectedTheme, font: selectedFont });
      }
      return;
    }
    if (itemId === 'clear') activePane()?.clear();
    return;
  }
  const appearance = asAppearance(message.appearance ?? message.preferences);
  if (appearance) applyAppearance(appearance, message.type === 'terminalInit' && (message.paneId || 'main') === 'main');
  const pane = panes.get(message.paneId || 'main');
  pane?.handleMessage(message);
  if (message.type === 'terminalInit' && (message.paneId || 'main') === 'main' && message.layout) {
    const saved = sanitizeLayout(message.layout);
    if (saved) restoreLayout(saved, String(message.cwd ?? pane?.cwdValue ?? ''));
  }
  if ((message.type === 'terminalStarted' || message.type === 'terminalInit') && pane?.id === activePaneId) pane.focus();
});

const main = createPane('main', '');
renderLayout();
main.mount();
setActive('main');
new ResizeObserver(fitAll).observe(root);
new MutationObserver(scheduleThemeSync).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', scheduleThemeSync);
window.setInterval(syncTheme, 250);
syncTheme();
window.addEventListener('focus', () => activePane()?.focus());
requestAnimationFrame(fitAll);
