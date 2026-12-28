import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readlinkSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import type * as finch from 'finch';
import type { IPty } from '@homebridge/node-pty-prebuilt-multiarch';
import {
  DEFAULT_APPEARANCE,
  FONT_OPTIONS,
  THEME_OPTIONS,
  fontLabel,
  isFontId,
  isThemeId,
  themeLabel,
  type AppearancePreferences,
} from './appearance';
import { sanitizeLayout, type LayoutNode } from './layout';

interface NodePtyModule {
  spawn(file: string, args: string[] | string, options: {
    name?: string;
    cols?: number;
    rows?: number;
    cwd?: string;
    env?: Record<string, string>;
  }): IPty;
}

interface TerminalBackend {
  readonly pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(listener: (data: string) => void): finch.Disposable;
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): finch.Disposable;
}

interface PanelMessage {
  type?: string;
  paneId?: unknown;
  data?: unknown;
  cwd?: unknown;
  cols?: unknown;
  rows?: unknown;
  url?: unknown;
  path?: unknown;
  theme?: unknown;
  font?: unknown;
  requestId?: unknown;
  files?: unknown;
  paths?: unknown;
  error?: unknown;
  layout?: unknown;
}

interface PendingInjection {
  text: string;
  run: boolean;
}

interface TerminalSession {
  panelId: string;
  paneId: string;
  backend?: TerminalBackend;
  cwd: string;
  cols: number;
  rows: number;
  transcript: string;
  pendingOutput: string;
  ready: boolean;
  visible: boolean;
  generation: number;
  injection?: PendingInjection;
  injectionConsumed?: boolean;
}

const require = createRequire(import.meta.url);
let nodePtyModule: NodePtyModule | undefined;
const sessions = new Map<string, TerminalSession>();
const panels = new Map<string, finch.AppPanel>();
const panelVisibility = new Map<string, boolean>();

function sessionKey(panelId: string, paneId: string): string {
  return `${panelId}:${paneId}`;
}

function messagePaneId(message: PanelMessage): string {
  const value = typeof message.paneId === 'string' ? message.paneId : 'main';
  return /^[a-zA-Z0-9_-]{1,64}$/.test(value) ? value : 'main';
}
const PREFERENCES_FILE = 'appearance.json';
const LAYOUT_FILE = 'layout.json';
let appearancePrefs: AppearancePreferences = { ...DEFAULT_APPEARANCE };
let savedLayout: LayoutNode | undefined;
const MAX_TRANSCRIPT = 1_000_000;
const CWD_POLL_INTERVAL = 1000;
// Give the shell a moment to finish drawing its prompt before typing into it,
// and type anyway if it stays silent (a shell may print no prompt at all).
const INJECTION_SETTLE = 120;
const INJECTION_FALLBACK = 1500;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

function loadNodePty(): NodePtyModule {
  if (nodePtyModule) return nodePtyModule;
  try {
    // node-pty publishes no Linux binaries, so Linux loads the Homebridge fork
    // staged alongside it; both expose the same spawn API.
    nodePtyModule = (process.platform === 'linux'
      ? require('./node-pty-linux/lib/index.js')
      : require('./node-pty/lib/index.js')) as NodePtyModule;
  } catch (error) {
    // Surface the host runtime in the panel: native load failures are almost
    // always a platform, arch, or ABI mismatch in the bundled binaries.
    const reason = error instanceof Error ? error.message : String(error);
    const runtime = process.versions.electron ? `electron ${process.versions.electron}` : `node ${process.versions.node}`;
    throw new Error(`${reason} (${process.platform}-${process.arch}, ${runtime}, abi ${process.versions.modules})`);
  }
  return nodePtyModule;
}

function defaultShell(): string {
  if (process.platform === 'win32') return process.env.COMSPEC || 'powershell.exe';
  return process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
}

function shellLaunch(): { file: string; args: string[] } {
  const shell = defaultShell();
  if (process.platform === 'darwin' && existsSync('/usr/bin/login')) {
    const user = process.env.USER || process.env.LOGNAME || '';
    if (user) {
      // macOS terminals go through login(1), which prints the Last login and
      // new-mail banner. -f trusts the current user, -l keeps the workspace cwd,
      // and -p keeps Finch's environment (TERM, COLORTERM, PATH, ...).
      return { file: '/usr/bin/login', args: ['-flp', user, shell, '-l'] };
    }
  }
  if (process.platform !== 'win32') return { file: shell, args: ['-l'] };
  return { file: shell, args: [] };
}

class NodePtyBackend implements TerminalBackend {
  private readonly pty: IPty;

  constructor(cwd: string, cols: number, rows: number) {
    const launch = shellLaunch();
    const env = Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';
    this.pty = loadNodePty().spawn(launch.file, launch.args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env,
    });
  }

  write(data: string): void {
    this.pty.write(data);
  }

  get pid(): number {
    return this.pty.pid;
  }

  resize(cols: number, rows: number): void {
    this.pty.resize(cols, rows);
  }

  kill(): void {
    this.pty.kill();
  }

  onData(listener: (data: string) => void): finch.Disposable {
    return this.pty.onData(listener);
  }

  onExit(listener: (event: { exitCode: number; signal?: number }) => void): finch.Disposable {
    return this.pty.onExit(listener);
  }
}

function normalizeDimension(value: unknown, fallback: number, max: number): number {
  const number = Math.floor(Number(value));
  return Number.isFinite(number) ? Math.max(2, Math.min(max, number)) : fallback;
}

function loadAppearance(ctx: finch.MiniToolContext): AppearancePreferences {
  try {
    const stored = JSON.parse(readFileSync(path.join(ctx.storagePath, PREFERENCES_FILE), 'utf8')) as Record<string, unknown>;
    return {
      theme: isThemeId(stored.theme) ? stored.theme : DEFAULT_APPEARANCE.theme,
      font: isFontId(stored.font) ? stored.font : DEFAULT_APPEARANCE.font,
    };
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

function saveAppearance(ctx: finch.MiniToolContext, preferences: AppearancePreferences): void {
  try {
    mkdirSync(ctx.storagePath, { recursive: true });
    const target = path.join(ctx.storagePath, PREFERENCES_FILE);
    const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(preferences, null, 2)}\n`);
    renameSync(temporary, target);
  } catch (error) {
    ctx.logger.warn(`Could not save terminal appearance: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function loadLayout(ctx: finch.MiniToolContext): LayoutNode | undefined {
  try {
    const raw = JSON.parse(readFileSync(path.join(ctx.storagePath, LAYOUT_FILE), 'utf8')) as unknown;
    return sanitizeLayout(raw);
  } catch {
    return undefined;
  }
}

function saveLayout(ctx: finch.MiniToolContext, layout: LayoutNode): void {
  try {
    mkdirSync(ctx.storagePath, { recursive: true });
    const target = path.join(ctx.storagePath, LAYOUT_FILE);
    const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(layout, null, 2)}\n`);
    renameSync(temporary, target);
  } catch (error) {
    ctx.logger.warn(`Could not save terminal layout: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function usesChinese(ctx: finch.MiniToolContext): boolean {
  const locale = (ctx as { i18n?: { locale?: string } }).i18n?.locale;
  return /^zh/i.test(locale ?? 'en-US');
}

function buildToolbar(preferences: AppearancePreferences, isZh: boolean): finch.AppPanelToolbarItem[] {
  const fontItems: (finch.AppPanelMenuItem & { checked?: boolean })[] = [];
  for (const [index, option] of FONT_OPTIONS.entries()) {
    if (index === 1) fontItems.push({ id: 'font-separator', label: '', separator: true });
    fontItems.push({
      id: `font:${option.id}`,
      label: fontLabel(option.id, isZh),
      checked: option.id === preferences.font,
    });
  }
  const themeItems: (finch.AppPanelMenuItem & { checked?: boolean })[] = [];
  for (const [index, option] of THEME_OPTIONS.entries()) {
    if (index === 1) themeItems.push({ id: 'theme-separator', label: '', separator: true });
    themeItems.push({
      id: `theme:${option.id}`,
      label: themeLabel(option.id, isZh),
      checked: option.id === preferences.theme,
    });
  }
  return [
    {
      id: 'new-tab',
      icon: 'ext:finch-shell-icons/plus',
      tooltip: isZh ? '新建标签页' : 'New terminal tab',
    },
    {
      id: 'clear',
      icon: 'ext:finch-shell-icons/trash',
      tooltip: isZh ? '清空终端' : 'Clear terminal',
    },
    { type: 'spacer' },
    {
      type: 'menu',
      id: 'font-menu',
      icon: 'ext:finch-shell-icons/type',
      tooltip: isZh ? '字体' : 'Font',
      items: fontItems,
    },
    {
      type: 'menu',
      id: 'theme-menu',
      icon: 'palette',
      tooltip: isZh ? '主题' : 'Theme',
      items: themeItems,
    },
  ];
}

function setPanelToolbar(panel: finch.AppPanel, preferences: AppearancePreferences, isZh: boolean): void {
  // Older Finch builds keep the static manifest toolbar; everything else still works.
  if (typeof panel.setToolbar !== 'function') return;
  void panel.setToolbar(buildToolbar(preferences, isZh)).catch(() => {});
}

const MAX_DROPPED_FILES = 8;
const MAX_DROPPED_BYTES = 20 * 1024 * 1024;

function droppedFileName(raw: unknown): string {
  const base = path.basename(String(raw ?? '').replace(/\\/g, '/'))
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return Array.from(base).slice(0, 120).join('') || 'dropped-file';
}

function saveDroppedFiles(ctx: finch.MiniToolContext, rawFiles: unknown): string[] {
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) throw new Error('No files to drop.');
  if (rawFiles.length > MAX_DROPPED_FILES) throw new Error(`Too many files (maximum ${MAX_DROPPED_FILES}).`);
  const directory = path.join(ctx.storagePath, 'dropped');
  mkdirSync(directory, { recursive: true });
  const saved: string[] = [];
  for (const rawFile of rawFiles) {
    const entry = rawFile && typeof rawFile === 'object' ? rawFile as Record<string, unknown> : {};
    const dataUrl = typeof entry.dataUrl === 'string' ? entry.dataUrl : '';
    const match = /^data:[^;,]+(;base64)?,([\s\S]*)$/.exec(dataUrl);
    if (!match?.[1]) throw new Error('Dropped file payload is invalid.');
    if (match[2].length > Math.ceil(MAX_DROPPED_BYTES / 3) * 4 + 1024) throw new Error('Dropped file is too large.');
    const bytes = Buffer.from(match[2], 'base64');
    if (!bytes.length) throw new Error('Dropped file is empty.');
    if (bytes.length > MAX_DROPPED_BYTES) throw new Error('Dropped file is too large.');
    const name = droppedFileName(entry.name);
    const extension = path.extname(name);
    const stem = extension ? name.slice(0, -extension.length) : name;
    let destination = path.join(directory, name);
    for (let attempt = 1; ; attempt += 1) {
      try {
        writeFileSync(destination, bytes, { flag: 'wx' });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt > 100) throw error;
        destination = path.join(directory, `${stem}-${attempt}${extension}`);
      }
    }
    saved.push(destination);
  }
  return saved;
}

function processCwd(pid: number): string | undefined {
  if (!pid || pid <= 0) return undefined;
  try {
    if (process.platform === 'linux') {
      const cwd = readlinkSync(`/proc/${pid}/cwd`);
      return cwd || undefined;
    }
    if (['darwin', 'freebsd', 'openbsd', 'netbsd'].includes(process.platform)) {
      const result = spawnSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], {
        encoding: 'utf8',
        timeout: 1500,
      });
      if (result.status === 0 && result.stdout) {
        for (const line of result.stdout.split('\n')) {
          if (line.length > 1 && line.startsWith('n')) return line.slice(1);
        }
      }
    }
  } catch {
    // The process may have exited between the tick and the probe.
  }
  return undefined;
}

function childProcessIds(pid: number): number[] {
  try {
    const result = spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8', timeout: 1500 });
    if (result.status !== 0 || !result.stdout) return [];
    return result.stdout.split(/\s+/).map(Number).filter((value) => Number.isInteger(value) && value > 0);
  } catch {
    return [];
  }
}

// On macOS the PTY child is /usr/bin/login, which exposes no working directory
// and forks the actual shell as its child, so walk down the process tree to find
// the process that has one. Without this the panel never learns about `cd` and
// relative paths in output cannot be resolved.
function readProcessCwd(pid: number, depth = 0): string | undefined {
  if (!pid || pid <= 0) return undefined;
  const direct = processCwd(pid);
  if (direct) return direct;
  if (depth >= 3) return undefined;
  for (const child of childProcessIds(pid)) {
    const cwd = readProcessCwd(child, depth + 1);
    if (cwd) return cwd;
  }
  return undefined;
}

function readPayload(panel: finch.AppPanel): Record<string, unknown> | undefined {
  const payload = panel.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  return payload as Record<string, unknown>;
}

function expandHome(raw: string): string {
  if (raw === '~') return homedir();
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return path.join(homedir(), raw.slice(2));
  return raw;
}

// Terminal paths often carry editor-style ":line:column" suffixes and "~"
// prefixes; resolve against the candidate working directories and return the
// first path that exists on disk, so a click on output never opens an arbitrary
// string.
function resolveLocalPath(raw: string, cwds: readonly string[]): string | undefined {
  const expanded = expandHome(raw);
  const candidates = [expanded];
  const withoutPosition = expanded.replace(/:\d+(?::\d+)?$/, '');
  if (withoutPosition !== expanded && withoutPosition) candidates.push(withoutPosition);
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate)) {
      const resolved = path.normalize(candidate);
      if (existsSync(resolved)) return resolved;
      continue;
    }
    for (const cwd of cwds) {
      const resolved = path.resolve(cwd, candidate);
      if (existsSync(resolved)) return resolved;
    }
  }
  return undefined;
}

function notifyUi(ctx: finch.MiniToolContext, message: string, type: 'info' | 'warning' | 'error' = 'warning'): void {
  try {
    if (typeof ctx.ui.notify === 'function') ctx.ui.notify(message, type);
    else ctx.logger.warn(message);
  } catch {
    ctx.logger.warn(message);
  }
}

function resolveCwd(message: PanelMessage, panel: finch.AppPanel): string {
  const requested = String(message.cwd ?? '').trim();
  const payload = readPayload(panel);
  const payloadCwd = payload ? String(payload.cwd ?? '').trim() : '';
  const home = process.env.HOME || process.env.USERPROFILE || process.cwd();
  const candidate = requested || payloadCwd || home;
  return path.isAbsolute(candidate) ? candidate : home;
}

// The panel is opened with a command already staged, so the user sees it typed
// at a real prompt and stays in control of whether it runs.
function flushInjection(session: TerminalSession, generation: number): void {
  const injection = session.injection;
  if (!injection) return;
  session.injection = undefined;
  setTimeout(() => {
    if (session.generation !== generation) return;
    session.backend?.write(injection.run ? `${injection.text}\r` : injection.text);
  }, INJECTION_SETTLE);
}

function appendTranscript(session: TerminalSession, data: string): void {
  session.transcript += data;
  if (session.transcript.length > MAX_TRANSCRIPT) {
    session.transcript = session.transcript.slice(-MAX_TRANSCRIPT);
  }
}

async function safePost(panel: finch.AppPanel, message: Record<string, unknown>): Promise<void> {
  try {
    await panel.postMessage(message);
  } catch {
    // Navigation and teardown can briefly invalidate a panel bridge.
  }
}

function stopBackend(session: TerminalSession): void {
  session.generation += 1;
  const backend = session.backend;
  session.backend = undefined;
  if (backend) {
    try {
      backend.kill();
    } catch {
      // The process may already have exited.
    }
  }
}

function startBackend(ctx: finch.MiniToolContext, panel: finch.AppPanel, session: TerminalSession): void {
  stopBackend(session);
  session.transcript = '';
  session.pendingOutput = '';
  const generation = session.generation;
  const output = (type: string, extra: Record<string, unknown>) => {
    void safePost(panel, { type, paneId: session.paneId, ...extra });
  };
  try {
    const backend = new NodePtyBackend(session.cwd, session.cols, session.rows);
    session.backend = backend;
    const dataDisposable = backend.onData((data) => {
      if (session.generation !== generation) return;
      appendTranscript(session, data);
      flushInjection(session, generation);
      if (session.ready && session.visible) output('terminalData', { data });
      else session.pendingOutput += data;
    });
    const exitDisposable = backend.onExit((event) => {
      dataDisposable.dispose();
      exitDisposable.dispose();
      if (session.generation !== generation) return;
      session.backend = undefined;
      const marker = `\r\n[process exited with code ${event.exitCode}]\r\n`;
      appendTranscript(session, marker);
      if (session.ready && session.visible) output('terminalData', { data: marker });
      else session.pendingOutput += marker;
      output('terminalExit', { exitCode: event.exitCode });
    });
    output('terminalStarted', { cwd: session.cwd });
    if (session.injection) setTimeout(() => flushInjection(session, generation), INJECTION_FALLBACK);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.logger.error(`Could not start PTY: ${message}`);
    output('terminalError', { message });
  }
}

async function handleMessage(ctx: finch.MiniToolContext, panel: finch.AppPanel, raw: unknown): Promise<void> {
  const message = raw as PanelMessage;
  const paneId = messagePaneId(message);
  const key = sessionKey(panel.id, paneId);
  let session = sessions.get(key);
  if (!session) {
    const trackedVisible = panelVisibility.get(panel.id);
    const siblingVisible = sessions.get(sessionKey(panel.id, 'main'))?.visible;
    session = {
      panelId: panel.id,
      paneId,
      cwd: resolveCwd(message, panel),
      cols: 80,
      rows: 24,
      transcript: '',
      pendingOutput: '',
      ready: false,
      visible: trackedVisible ?? siblingVisible ?? Boolean(panel.visible),
      generation: 0,
    };
    sessions.set(key, session);
  }

  switch (message.type) {
    case 'panelReady': {
      if (paneId === 'main' && session.ready) {
        // A webview reload starts a fresh layout. Split processes cannot be
        // restored into that layout, so do not leave unreachable shells alive.
        for (const [otherKey, other] of sessions) {
          if (other.panelId !== panel.id || other.paneId === 'main') continue;
          stopBackend(other);
          sessions.delete(otherKey);
        }
      }
      session.ready = true;
      // Split panes are created by direct interaction inside a live panel; if
      // the host handle kept a stale `visible: false`, inherit visibility from
      // the tracked panel state or active main pane instead of buffering forever.
      const trackedVisible = panelVisibility.get(panel.id);
      const siblingVisible = sessions.get(sessionKey(panel.id, 'main'))?.visible;
      if (!session.visible && (trackedVisible === true || (paneId !== 'main' && (siblingVisible === true || trackedVisible !== false)))) {
        session.visible = true;
      }
      session.cwd = resolveCwd(message, panel);
      session.cols = normalizeDimension(message.cols, session.cols, 500);
      session.rows = normalizeDimension(message.rows, session.rows, 200);
      const payload = readPayload(panel);
      const command = payload && paneId === 'main' && typeof payload.command === 'string' ? payload.command : '';
      // Stage it once per panel: a webview reload replays panelReady with the
      // same payload, and re-typing the command then would surprise the user.
      if (command && !session.injectionConsumed) {
        session.injectionConsumed = true;
        session.injection = { text: command, run: payload?.run === true };
      }
      const singleWindow = payload?.single === true || Boolean(command);
      const restoredLayout = paneId === 'main' && !singleWindow && savedLayout?.kind === 'split'
        ? savedLayout
        : undefined;
      await safePost(panel, {
        type: 'terminalInit',
        paneId,
        data: session.transcript,
        cwd: session.cwd,
        running: Boolean(session.backend),
        appearance: appearancePrefs,
        ...(restoredLayout ? { layout: restoredLayout } : {}),
      });
      session.pendingOutput = '';
      if (!session.backend) startBackend(ctx, panel, session);
      return;
    }
    case 'terminalInput':
      if (session.backend && typeof message.data === 'string') session.backend.write(message.data);
      return;
    case 'terminalResize':
      session.cols = normalizeDimension(message.cols, session.cols, 500);
      session.rows = normalizeDimension(message.rows, session.rows, 200);
      session.backend?.resize(session.cols, session.rows);
      return;
    case 'terminalRestart':
      startBackend(ctx, panel, session);
      return;
    case 'closePane':
      stopBackend(session);
      sessions.delete(key);
      return;
    case 'newTab': {
      const created = ctx.ui.createPanel({
        instanceMode: 'multiple',
        payload: { cwd: session.cwd, single: true },
      });
      await created.reveal();
      return;
    }
    case 'layoutChange': {
      const next = sanitizeLayout(message.layout);
      if (!next) return;
      savedLayout = next;
      saveLayout(ctx, next);
      return;
    }
    case 'dropFiles': {
      const requestId = typeof message.requestId === 'string' ? message.requestId : '';
      if (!requestId) return;
      try {
        const paths = saveDroppedFiles(ctx, message.files);
        await safePost(panel, { type: 'droppedFiles', paneId, requestId, paths });
      } catch (error) {
        await safePost(panel, {
          type: 'droppedFiles',
          paneId,
          requestId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }
    case 'appearanceChange': {
      const theme = isThemeId(message.theme) ? message.theme : appearancePrefs.theme;
      const font = isFontId(message.font) ? message.font : appearancePrefs.font;
      if (theme === appearancePrefs.theme && font === appearancePrefs.font) return;
      appearancePrefs = { theme, font };
      saveAppearance(ctx, appearancePrefs);
      const isZh = usesChinese(ctx);
      for (const livePanel of panels.values()) {
        setPanelToolbar(livePanel, appearancePrefs, isZh);
        void safePost(livePanel, { type: 'appearance', preferences: appearancePrefs });
      }
      return;
    }
    case 'openUrl': {
      const raw = String(message.url ?? '').trim();
      if (!raw) return;
      let parsed: URL;
      try {
        parsed = new URL(raw);
      } catch {
        return;
      }
      // Terminal output is untrusted, so only ever hand plain web URLs to the
      // browser panel — never file:, javascript:, or a custom app scheme.
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
      try {
        await ctx.browser.open(parsed.toString());
      } catch (error) {
        ctx.logger.error(`Could not open ${parsed.hostname}: ${error instanceof Error ? error.message : String(error)}`);
      }
      return;
    }
    case 'openPath': {
      const raw = typeof message.path === 'string' ? message.path.trim() : '';
      if (!raw || raw.length > 4096 || CONTROL_CHARACTERS.test(raw)) return;
      const isZh = usesChinese(ctx);
      // Resolve relative paths against the shell's freshest cwd: probe the
      // process tree now (the 1s poll can lag right after `cd`) and fall back to
      // the cwd the panel last reported.
      const liveCwd = session.backend ? readProcessCwd(session.backend.pid) : undefined;
      if (liveCwd && liveCwd !== session.cwd) {
        session.cwd = liveCwd;
        void safePost(panel, { type: 'terminalCwd', paneId, cwd: liveCwd });
      }
      const reportedCwd = typeof message.cwd === 'string' && path.isAbsolute(message.cwd) ? message.cwd : undefined;
      const cwds = [...new Set([session.cwd, reportedCwd].filter((value): value is string => Boolean(value)))];
      const resolved = resolveLocalPath(raw, cwds);
      if (!resolved) {
        notifyUi(ctx, isZh ? `找不到路径：${raw}` : `Path not found: ${raw}`);
        return;
      }
      if (typeof ctx.ui.openFilePreview !== 'function') {
        notifyUi(ctx, isZh ? '当前 Finch 版本不支持打开文件预览' : 'This Finch version cannot open file previews');
        return;
      }
      // Terminal output is untrusted text, so only ever hand paths that exist
      // on disk to Finch's own preview pipeline.
      try {
        await ctx.ui.openFilePreview(resolved);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        ctx.logger.error(`Could not open ${resolved}: ${detail}`);
        notifyUi(ctx, isZh ? `无法打开 ${resolved}` : `Could not open ${resolved}`);
      }
      return;
    }
  }
}

export function activate(ctx: finch.MiniToolContext): void {
  appearancePrefs = loadAppearance(ctx);
  savedLayout = loadLayout(ctx);
  ctx.subscriptions.push(ctx.icons.register('finch-shell-icons', {
    plus: {
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>',
    },
    trash: {
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v5"/><path d="M14 11v5"/></svg>',
    },
    type: {
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v16"/><path d="M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2"/><path d="M9 20h6"/></svg>',
    },
  }));

  ctx.subscriptions.push(ctx.ui.onDidOpenPanel((panel) => {
    panels.set(panel.id, panel);
    if (!panelVisibility.has(panel.id)) panelVisibility.set(panel.id, Boolean(panel.visible));
    const existing = sessions.get(sessionKey(panel.id, 'main'));
    if (existing) existing.visible = panelVisibility.get(panel.id) ?? Boolean(panel.visible);
    setPanelToolbar(panel, appearancePrefs, usesChinese(ctx));

    ctx.subscriptions.push(panel.onDidReceiveMessage((message) => {
      void handleMessage(ctx, panel, message).catch((error) => {
        ctx.logger.error(`Terminal panel message failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }));

    ctx.subscriptions.push(panel.onDidChangeVisibility((visible) => {
      panelVisibility.set(panel.id, visible);
      for (const session of sessions.values()) {
        if (session.panelId !== panel.id) continue;
        session.visible = visible;
        if (visible && session.ready && session.pendingOutput) {
          const data = session.pendingOutput;
          session.pendingOutput = '';
          void safePost(panel, { type: 'terminalData', paneId: session.paneId, data });
        }
      }
    }));

    ctx.subscriptions.push(panel.onDidDispose(() => {
      for (const [key, session] of sessions) {
        if (session.panelId !== panel.id) continue;
        stopBackend(session);
        sessions.delete(key);
      }
      panels.delete(panel.id);
      panelVisibility.delete(panel.id);
    }));
  }));

  // Track the real working directory of every live shell so tab titles follow
  // the user when they cd inside the terminal. Polling is shell-agnostic and
  // avoids injecting hooks into user rc files.
  const cwdPollTimer = setInterval(() => {
    for (const session of sessions.values()) {
      const pid = session.backend?.pid;
      const panel = panels.get(session.panelId);
      if (!pid || !panel) continue;
      const cwd = readProcessCwd(pid);
      if (cwd && cwd !== session.cwd) {
        session.cwd = cwd;
        void safePost(panel, { type: 'terminalCwd', paneId: session.paneId, cwd });
      }
    }
  }, CWD_POLL_INTERVAL);
  ctx.subscriptions.push({ dispose: () => clearInterval(cwdPollTimer) });

  ctx.subscriptions.push(ctx.tools.register({
    name: 'finch_shell_open',
    title: 'Open terminal',
    description: 'Open an interactive shell terminal in a Finch panel. The terminal starts in the current workspace unless an absolute cwd is provided. Pass command to type a command at the new terminal\'s prompt; it is only typed for the user to review, and runs only when run is true.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Optional absolute working directory for the terminal.' },
        command: {
          type: 'string',
          description: 'Optional single-line command to type at the prompt of the new terminal. It is left unexecuted so the user can review or edit it, unless run is true.',
        },
        run: {
          type: 'boolean',
          description: 'Set true to also press Enter so the command runs immediately. Defaults to false, which leaves the command waiting at the prompt.',
        },
      },
    },
    risk: 'medium',
    async execute(input, execution): Promise<finch.ToolResult> {
      const requestedCwd = String(input.cwd ?? '').trim();
      if (requestedCwd && !path.isAbsolute(requestedCwd)) {
        return { content: [{ type: 'text', text: '`cwd` must be an absolute path.' }], isError: true };
      }
      const command = typeof input.command === 'string' ? input.command : '';
      // A newline would run the command even when run is false, and an escape
      // sequence could drive the terminal itself, so refuse both outright.
      if (command && CONTROL_CHARACTERS.test(command)) {
        return {
          content: [{ type: 'text', text: '`command` must be a single line with no control characters.' }],
          isError: true,
        };
      }
      const run = input.run === true;
      const contextCwd = String(execution.cwd ?? '').trim();
      const cwd = requestedCwd || (path.isAbsolute(contextCwd) ? contextCwd : '');
      const payload: { cwd?: string; command?: string; run?: boolean } = {};
      if (cwd) payload.cwd = cwd;
      if (command) {
        payload.command = command;
        payload.run = run;
      }
      const panel = ctx.ui.createPanel({
        instanceMode: 'multiple',
        payload: Object.keys(payload).length ? payload : undefined,
      });
      await panel.reveal();
      const where = cwd ? ` in ${cwd}` : '';
      if (!command) return { content: [{ type: 'text', text: `Opened an interactive terminal${where}.` }] };
      const what = run ? `and ran \`${command}\`` : `with \`${command}\` typed at the prompt, waiting for the user to run it`;
      return { content: [{ type: 'text', text: `Opened an interactive terminal${where} ${what}.` }] };
    },
  }));
}

export function deactivate(): void {
  for (const session of sessions.values()) stopBackend(session);
  sessions.clear();
}
