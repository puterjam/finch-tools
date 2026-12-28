import { Terminal } from '@xterm/xterm';
import type { IBufferRange, ILink } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { findLinks, type LinkTarget } from './links';
import { UnderlineNormalizer } from './sgr';
import { fontOption, type FontId } from './appearance';

export interface PaneTheme {
  theme: NonNullable<ConstructorParameters<typeof Terminal>[0]>['theme'];
  webglTheme: NonNullable<ConstructorParameters<typeof Terminal>[0]>['theme'];
  selectionActive: number;
  selectionInactive: number;
}

interface TerminalPaneOptions {
  id: string;
  cwd: string;
  font: FontId;
  theme: PaneTheme;
  post(message: Record<string, unknown>): void;
  onTitle(id: string, title: string): void;
  onFocus?(id: string): void;
  onCloseSplit?(): boolean;
}

interface PendingDrop {
  resolve(paths: string[]): void;
  reject(error: Error): void;
  timer: number;
}

interface CellRef { x: number; y: number }

const isMacPlatform = /Mac/.test(navigator.platform);
const usesBottomBaseline = /Firefox|Safari/.test(navigator.userAgent) && !/Chrome|Chromium/.test(navigator.userAgent);
let metricsProbeContext: CanvasRenderingContext2D | null = null;
const webFontFamilies: Partial<Record<FontId, string>> = {
  'iosevka-term': 'Finch Iosevka Term',
  'jetbrains-mono': 'Finch JetBrains Mono',
  'cascadia-code': 'Finch Cascadia Code',
  'ubuntu-mono': 'Ubuntu Mono',
};

export class TerminalPane {
  readonly id: string;
  readonly element: HTMLElement;
  readonly terminalRoot: HTMLElement;
  private readonly terminal: Terminal;
  private readonly fitAddon = new FitAddon();
  private readonly options: TerminalPaneOptions;
  private webglAddon?: WebglAddon;
  private webglActive = false;
  private currentTheme: PaneTheme;
  private currentFont: FontId;
  private fontApplySequence = 0;
  private outputNormalizer: UnderlineNormalizer;
  private normalizerFlushTimer = 0;
  private scrollbarHideTimer = 0;
  private resizeFrame = 0;
  private resizeObserver?: ResizeObserver;
  private cwd: string;
  private commandTitle = '';
  private panelReadySent = false;
  private initialized = false;
  private modifierHeld = false;
  private readonly liveLinks = new Set<ILink>();
  private readonly pendingDrops = new Map<string, PendingDrop>();
  private dropSequence = 0;
  private disposed = false;

  constructor(options: TerminalPaneOptions) {
    this.options = options;
    this.id = options.id;
    this.cwd = options.cwd;
    this.currentTheme = options.theme;
    this.currentFont = options.font;
    this.element = document.createElement('section');
    this.element.className = 'terminal-pane';
    this.element.dataset.paneId = this.id;
    this.terminalRoot = document.createElement('div');
    this.terminalRoot.className = 'terminal';
    this.terminalRoot.setAttribute('aria-label', 'Interactive terminal');
    this.element.append(this.terminalRoot);

    const font = fontOption(this.currentFont);
    this.terminal = new Terminal({
      allowProposedApi: false,
      allowTransparency: isMacPlatform,
      cursorBlink: true,
      cursorStyle: 'block',
      convertEol: false,
      fontFamily: font.cssFamily,
      fontSize: isMacPlatform ? font.fontSizeMac : font.fontSizeOther,
      fontWeight: '400',
      fontWeightBold: '700',
      drawBoldTextInBrightColors: false,
      lineHeight: font.lineHeight,
      overviewRuler: { width: 6 },
      scrollback: 10_000,
      theme: this.currentTheme.theme,
    });
    this.outputNormalizer = new UnderlineNormalizer((text) => {
      window.clearTimeout(this.normalizerFlushTimer);
      this.normalizerFlushTimer = window.setTimeout(() => this.outputNormalizer.drain(), 60);
      this.terminal.write(text);
    });
    this.terminal.loadAddon(this.fitAddon);
    this.bindTerminal();
  }

  mount(): void {
    this.terminal.open(this.terminalRoot);
    try {
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        addon.dispose();
        if (this.webglAddon === addon) {
          this.webglAddon = undefined;
          this.webglActive = false;
          this.applyTheme(this.currentTheme);
          this.updateCompositionOffset();
        }
      });
      this.terminal.loadAddon(addon);
      this.webglAddon = addon;
      this.webglActive = true;
    } catch {
      this.webglActive = false;
    }
    this.applyTheme(this.currentTheme);
    this.updateCompositionOffset();
    this.terminal.textarea?.addEventListener('focus', () => this.options.onFocus?.(this.id));
    const viewport = this.terminalRoot.querySelector<HTMLElement>('.xterm-viewport');
    viewport?.addEventListener('scroll', () => this.revealScrollbar(), { passive: true });
    this.resizeObserver = new ResizeObserver(() => this.fit());
    this.resizeObserver.observe(this.terminalRoot);
    void this.applyFont(this.currentFont);
    requestAnimationFrame(() => this.fitNow());
  }

  start(cwd?: string): void {
    if (cwd) this.setCwd(cwd);
    if (this.panelReadySent || this.disposed) return;
    try {
      this.fitAddon.fit();
    } catch {
      // A split can be zero-sized transiently during layout or navigation.
    }
    this.panelReadySent = true;
    this.post({ type: 'panelReady', cwd: this.cwd, cols: this.terminal.cols, rows: this.terminal.rows });
  }

  private post(message: Record<string, unknown>): void {
    this.options.post({ ...message, paneId: this.id });
  }

  focus(): void { this.terminal.focus(); }
  hasFocus(): boolean { return Boolean(this.terminal.textarea && document.activeElement === this.terminal.textarea); }
  captureScrollTop(): number {
    return this.terminalRoot.querySelector<HTMLElement>('.xterm-viewport')?.scrollTop ?? 0;
  }
  restoreScrollTop(top: number): void {
    const viewport = this.terminalRoot.querySelector<HTMLElement>('.xterm-viewport');
    if (viewport) viewport.scrollTop = top;
  }
  clear(): void { this.terminal.clear(); }
  paste(text: string): void { this.terminal.paste(text); this.focus(); }
  hasSelection(): boolean { return Boolean(this.terminal.getSelection()); }
  get selectionValue(): string { return this.terminal.getSelection(); }
  get cwdValue(): string { return this.cwd; }

  setCwd(cwd: string): void {
    this.cwd = cwd;
    this.updateTitle();
  }

  private updateTitle(): void {
    const normalized = this.cwd.replace(/[\\/]+$/, '');
    const segments = normalized.split(/[\\/]+/).filter(Boolean);
    const title = this.commandTitle || (segments.length ? `…/${segments.at(-1)}` : 'Shell');
    this.options.onTitle(this.id, title);
  }

  private revealScrollbar(): void {
    this.terminalRoot.dataset.scrolling = '';
    window.clearTimeout(this.scrollbarHideTimer);
    this.scrollbarHideTimer = window.setTimeout(() => delete this.terminalRoot.dataset.scrolling, 900);
  }

  private fitNow(): void {
    if (this.disposed) return;
    try {
      this.fitAddon.fit();
      if (this.panelReadySent) {
        this.post({ type: 'terminalResize', cols: this.terminal.cols, rows: this.terminal.rows });
      }
      this.updateCompositionOffset();
    } catch {
      // A split can be zero-sized transiently during layout or navigation.
    }
  }

  fit(): void {
    cancelAnimationFrame(this.resizeFrame);
    this.resizeFrame = requestAnimationFrame(() => this.fitNow());
  }

  applyTheme(theme: PaneTheme): void {
    this.currentTheme = theme;
    this.terminal.options.theme = this.webglActive ? theme.webglTheme : theme.theme;
    this.terminalRoot.style.setProperty('--terminal-selection-active-opacity', String(theme.selectionActive));
    this.terminalRoot.style.setProperty('--terminal-selection-inactive-opacity', String(theme.selectionInactive));
  }

  async applyFont(fontId: FontId): Promise<void> {
    this.currentFont = fontId;
    const option = fontOption(fontId);
    const size = isMacPlatform ? option.fontSizeMac : option.fontSizeOther;
    const sequence = ++this.fontApplySequence;
    const family = webFontFamilies[fontId];
    if (family) {
      try {
        await Promise.all([
          document.fonts.load(`400 ${size}px "${family}"`),
          document.fonts.load(`700 ${size}px "${family}"`),
          fontId === 'iosevka-term' && isMacPlatform
            ? document.fonts.load(`400 ${size}px "Finch Terminal Han"`, '中').catch(() => [])
            : undefined,
        ]);
      } catch {
        // The next family in the stack remains available if a web font fails.
      }
      if (sequence !== this.fontApplySequence || this.disposed) return;
    }
    this.terminal.options.fontFamily = option.cssFamily;
    this.terminal.options.fontSize = size;
    this.terminal.options.lineHeight = option.lineHeight;
    this.webglAddon?.clearTextureAtlas();
    this.terminal.refresh(0, Math.max(0, this.terminal.rows - 1));
    this.updateCompositionOffset();
    this.fit();
  }

  /**
   * Align xterm's HTML composition overlay with the WebGL glyph baseline.
   * WebGL draws glyphs anchored to the ideographic/bottom baseline at the
   * bottom of the measured char box, whereas `.composition-view` centers text
   * inside `line-height: cellHeight`, which sits ~1-2px higher on macOS.
   */
  private updateCompositionOffset(): void {
    if (!this.webglActive) {
      this.terminalRoot.style.setProperty('--terminal-composition-offset-y', '0px');
      return;
    }
    const fontFamily = this.terminal.options.fontFamily || 'monospace';
    const fontSize = this.terminal.options.fontSize || 13;
    const lineHeight = this.terminal.options.lineHeight || 1;
    const charMeasure = this.terminalRoot.querySelector<HTMLElement>('.xterm-char-measure-element');
    const measuredCharHeight = charMeasure?.getBoundingClientRect().height || 0;
    if (!measuredCharHeight) return;

    if (!metricsProbeContext) metricsProbeContext = document.createElement('canvas').getContext('2d');
    const ctx = metricsProbeContext;
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const deviceCharHeight = Math.ceil(measuredCharHeight * dpr);
    const deviceCellHeight = Math.floor(deviceCharHeight * lineHeight);
    const cellHeight = deviceCellHeight / dpr;
    const charHeight = deviceCharHeight / dpr;
    const charTop = Math.floor((deviceCellHeight - deviceCharHeight) / 2) / dpr;

    ctx.font = `400 ${fontSize}px ${fontFamily}`;
    ctx.textBaseline = 'alphabetic';
    const alpha = ctx.measureText('H');
    ctx.textBaseline = usesBottomBaseline ? 'bottom' : 'ideographic';
    const anchored = ctx.measureText('H');

    if (
      typeof alpha.fontBoundingBoxAscent !== 'number'
      || typeof alpha.fontBoundingBoxDescent !== 'number'
      || typeof alpha.actualBoundingBoxAscent !== 'number'
      || typeof anchored.actualBoundingBoxAscent !== 'number'
    ) {
      return;
    }

    const webglGlyphTop = charTop + charHeight - anchored.actualBoundingBoxAscent;
    const cssBoxHeight = alpha.fontBoundingBoxAscent + alpha.fontBoundingBoxDescent;
    const cssGlyphTop = (cellHeight - cssBoxHeight) / 2 + (alpha.fontBoundingBoxAscent - alpha.actualBoundingBoxAscent);
    const delta = Math.max(-6, Math.min(6, Math.round((webglGlyphTop - cssGlyphTop) * 2) / 2));
    this.terminalRoot.style.setProperty('--terminal-composition-offset-y', `${delta}px`);
  }

  copySelection(selected?: string): boolean {
    const selection = selected ?? this.terminal.getSelection();
    if (!selection) return false;
    navigator.clipboard?.writeText(selection).catch(() => {
      const carrier = document.createElement('textarea');
      carrier.value = selection;
      carrier.setAttribute('aria-hidden', 'true');
      carrier.style.position = 'fixed';
      carrier.style.opacity = '0';
      document.body.appendChild(carrier);
      carrier.select();
      try { document.execCommand('copy'); }
      finally { carrier.remove(); this.focus(); }
    });
    return true;
  }

  private bindTerminal(): void {
    this.terminal.onScroll(() => this.revealScrollbar());
    this.terminal.onData((data) => this.post({ type: 'terminalInput', data }));
    this.terminal.onResize(({ cols, rows }) => {
      if (this.panelReadySent) this.post({ type: 'terminalResize', cols, rows });
    });
    this.terminal.onTitleChange((title) => {
      this.commandTitle = Array.from(title.replace(/[\p{Cc}\p{Bidi_Control}]/gu, '').trim()).slice(0, 160).join('');
      this.updateTitle();
    });
    this.terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true;
      const isCloseSplit = isMacPlatform
        ? event.metaKey && event.shiftKey && !event.ctrlKey && !event.altKey && (event.code === 'KeyX' || event.key.toLowerCase() === 'x')
        : event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey && (event.code === 'KeyX' || event.key.toLowerCase() === 'x');
      if (isCloseSplit && this.options.onCloseSplit?.()) {
        event.preventDefault();
        return false;
      }
      if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return true;
      if (event.code !== 'KeyC' && event.key.toLowerCase() !== 'c') return true;
      if (!this.copySelection()) return true;
      event.preventDefault();
      return false;
    });
    this.terminalRoot.addEventListener('mousemove', (event) => this.setModifier(this.hasModifier(event)), true);
    this.terminalRoot.addEventListener('dragover', (event) => {
      if (!this.hasDroppedFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      this.terminalRoot.dataset.dropActive = '';
    });
    this.terminalRoot.addEventListener('dragleave', (event) => {
      if (!event.relatedTarget || !this.terminalRoot.contains(event.relatedTarget as Node)) {
        delete this.terminalRoot.dataset.dropActive;
      }
    });
    this.terminalRoot.addEventListener('drop', (event) => {
      delete this.terminalRoot.dataset.dropActive;
      if (!event.dataTransfer?.files.length) return;
      event.preventDefault();
      event.stopPropagation();
      this.focus();
      void this.handleDroppedFiles(Array.from(event.dataTransfer.files));
    });
    this.terminal.registerLinkProvider({
      provideLinks: (line, callback) => this.provideLinks(line, callback),
    });
  }

  syncModifierState(event: { ctrlKey: boolean; metaKey: boolean }): void {
    this.setModifier(this.hasModifier(event));
  }

  private hasModifier(event: { ctrlKey: boolean; metaKey: boolean }): boolean {
    return isMacPlatform ? event.metaKey : event.ctrlKey;
  }

  private setModifier(held: boolean): void {
    if (held === this.modifierHeld) return;
    this.modifierHeld = held;
    for (const { decorations } of this.liveLinks) {
      if (!decorations) continue;
      decorations.pointerCursor = held;
      decorations.underline = held;
    }
  }

  private collectWrappedBlock(lineIndex: number): { text: string; cells: CellRef[] } | undefined {
    const buffer = this.terminal.buffer.active;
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
        if (!cell || cell.getWidth() === 0) continue;
        const chars = cell.getChars() || ' ';
        for (let index = 0; index < chars.length; index += 1) cells.push({ x, y });
        text += chars;
      }
    }
    return { text, cells };
  }

  private createLink(range: IBufferRange, target: LinkTarget): ILink {
    const link: ILink = {
      range,
      text: target.value,
      decorations: { pointerCursor: this.modifierHeld, underline: this.modifierHeld },
      activate: (event, text) => {
        if (!this.hasModifier(event)) return;
        if (target.kind === 'url') this.post({ type: 'openUrl', url: text });
        else this.post({ type: 'openPath', path: text, cwd: this.cwd });
      },
      dispose: () => this.liveLinks.delete(link),
    };
    this.liveLinks.add(link);
    return link;
  }

  private provideLinks(bufferLineNumber: number, callback: (links: ILink[] | undefined) => void): void {
    const block = this.collectWrappedBlock(bufferLineNumber - 1);
    if (!block) return callback(undefined);
    const links: ILink[] = [];
    for (const match of findLinks(block.text)) {
      const first = block.cells[match.start];
      const last = block.cells[match.end - 1];
      if (!first || !last) continue;
      links.push(this.createLink({
        start: { x: first.x + 1, y: first.y + 1 },
        end: { x: last.x + 1, y: last.y + 1 },
      }, match.target));
    }
    callback(links.length ? links : undefined);
  }

  private quoteDroppedPath(value: string): string {
    if (/^[A-Za-z0-9_@%+=:,./\\-]+$/.test(value)) return value;
    if (/win/i.test(navigator.platform)) return `"${value.replace(/"/g, '\\"')}"`;
    return `'${value.replace(/'/g, `'\\''`)}'`;
  }

  private insertDroppedPaths(paths: string[]): void {
    if (!paths.length) return;
    this.paste(paths.map((value) => this.quoteDroppedPath(value)).join(' '));
  }

  private async handleDroppedFiles(files: File[]): Promise<void> {
    const directPaths = files.map((file) => (file as File & { path?: string }).path ?? '');
    if (directPaths.every(Boolean)) return this.insertDroppedPaths(directPaths);
    try {
      const payload = await Promise.all(files.map(async (file) => ({
        name: file.name || 'dropped-file',
        dataUrl: await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => typeof reader.result === 'string'
            ? resolve(reader.result) : reject(new Error('Could not read dropped file.'));
          reader.onerror = () => reject(reader.error ?? new Error('Could not read dropped file.'));
          reader.readAsDataURL(file);
        }),
      })));
      const requestId = `drop-${Date.now().toString(36)}-${++this.dropSequence}`;
      const paths = await new Promise<string[]>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          this.pendingDrops.delete(requestId);
          reject(new Error('Timed out while saving dropped files.'));
        }, 15000);
        this.pendingDrops.set(requestId, { resolve, reject, timer });
        this.post({ type: 'dropFiles', requestId, files: payload });
      });
      this.insertDroppedPaths(paths);
    } catch (error) {
      console.warn('Could not insert dropped file:', error);
    }
  }

  private hasDroppedFiles(event: DragEvent): boolean {
    const transfer = event.dataTransfer;
    return Boolean(transfer && (transfer.files.length > 0 || Array.from(transfer.types).includes('Files')));
  }

  handleMessage(message: { type?: string; [key: string]: unknown }): void {
    if (this.disposed) return;
    switch (message.type) {
      case 'terminalInit':
        this.terminal.reset();
        this.setCwd(String(message.cwd ?? this.cwd));
        this.commandTitle = '';
        if (typeof message.data === 'string' && message.data) this.writeOutput(message.data);
        this.initialized = true;
        this.fit();
        return;
      case 'terminalStarted':
        this.setCwd(String(message.cwd ?? this.cwd));
        return;
      case 'terminalCwd':
        this.setCwd(String(message.cwd ?? this.cwd));
        return;
      case 'terminalData':
        if (typeof message.data === 'string') this.writeOutput(message.data);
        return;
      case 'droppedFiles': {
        const requestId = String(message.requestId ?? '');
        const pending = this.pendingDrops.get(requestId);
        if (!pending) return;
        this.pendingDrops.delete(requestId);
        window.clearTimeout(pending.timer);
        if (Array.isArray(message.paths)) {
          pending.resolve(message.paths.filter((item): item is string => typeof item === 'string'));
        } else {
          pending.reject(new Error(String(message.error ?? 'Could not save dropped files.')));
        }
        return;
      }
      case 'terminalExit':
        this.commandTitle = '';
        this.terminal.write('', () => this.updateTitle());
        return;
      case 'terminalError':
        this.terminal.writeln(`\r\n\x1b[31mCould not start shell: ${String(message.message ?? 'Unknown error')}\x1b[0m`);
        return;
    }
  }

  private writeOutput(data: string): void {
    if (!this.initialized && data.length > 1_000_000) data = data.slice(-1_000_000);
    this.outputNormalizer.push(data);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resizeObserver?.disconnect();
    cancelAnimationFrame(this.resizeFrame);
    window.clearTimeout(this.normalizerFlushTimer);
    window.clearTimeout(this.scrollbarHideTimer);
    for (const pending of this.pendingDrops.values()) {
      window.clearTimeout(pending.timer);
      pending.reject(new Error('Terminal pane closed.'));
    }
    this.pendingDrops.clear();
    this.liveLinks.clear();
    this.terminal.dispose();
    this.element.remove();
  }
}
