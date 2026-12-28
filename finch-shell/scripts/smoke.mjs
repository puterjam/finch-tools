import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findLinks } from '../src/links.ts';
import { UnderlineNormalizer, rewriteUnderlineStyles, sanitizeTerminalOutput, stripOsc8Hyperlinks } from '../src/sgr.ts';
import { clampSplitRatio, collectLeaves, firstLeaf, maxSequence, removeLeaf, sanitizeLayout, splitLeaf } from '../src/layout.ts';


// ── Split tree structure ─────────────────────────────────────────────────────

let tree = { kind: 'leaf', id: 'main' };
tree = splitLeaf(tree, 'main', 'right', 's1', 'right');
assert.equal(tree.kind, 'split');
if (tree.kind === 'split') {
  assert.equal(tree.axis, 'row');
  assert.equal(tree.first.kind === 'leaf' && tree.first.id, 'main');
  assert.equal(tree.second.kind === 'leaf' && tree.second.id, 'right');
}
tree = splitLeaf(tree, 'right', 'down', 's2', 'down');
tree = splitLeaf(tree, 'down', 'left', 's3', 'left');
tree = splitLeaf(tree, 'left', 'up', 's4', 'up');
assert.equal(firstLeaf(tree), 'main');
tree = removeLeaf(tree, 'up');
tree = removeLeaf(tree, 'left');
tree = removeLeaf(tree, 'down');
tree = removeLeaf(tree, 'right');
assert.deepEqual(tree, { kind: 'leaf', id: 'main' });
assert.equal(removeLeaf(tree, 'main'), undefined);
assert.equal(clampSplitRatio(0.01, 500, 120), 0.24);
assert.equal(clampSplitRatio(0.99, 500, 120), 0.76);
assert.equal(clampSplitRatio(0.5, 100, 120), 0.5);

// Layout persistence sanitization (including when `main` was closed)
const sanitized = sanitizeLayout({
  kind: 'split',
  id: 'split-2',
  axis: 'row',
  ratio: 0.98,
  first: { kind: 'leaf', id: 'pane-2' },
  second: { kind: 'leaf', id: 'pane-3' },
});
assert.ok(sanitized && sanitized.kind === 'split');
assert.equal(sanitized.ratio, 0.9);
assert.deepEqual(collectLeaves(sanitized), ['main', 'pane-3']);
assert.equal(maxSequence(sanitized, 'pane-'), 3);
assert.equal(maxSequence(sanitized, 'split-'), 2);
assert.equal(sanitizeLayout({ kind: 'split', id: 's', axis: 'diagonal', ratio: 0.5 }), undefined);

// ── Link detection (panel side) ───────────────────────────────────────────────

function targets(text) {
  return findLinks(text).map((match) => `${match.target.kind}:${match.target.value}`);
}

assert.deepEqual(targets('see https://example.com/a/b.css for details.'), ['url:https://example.com/a/b.css']);
assert.deepEqual(targets('visit www.example.com/docs now'), ['url:https://www.example.com/docs']);
assert.deepEqual(targets('(https://example.com/x)'), ['url:https://example.com/x']);

assert.deepEqual(
  targets('  src/renderer/styles/shell/session.css\n  src/renderer/architecture/__baseline__/cascade-order.sha256'),
  ['path:src/renderer/styles/shell/session.css', 'path:src/renderer/architecture/__baseline__/cascade-order.sha256'],
);
assert.deepEqual(targets('see src/a.ts:42:7.'), ['path:src/a.ts']);
assert.deepEqual(targets("open './local/file.ts' or \"../up/file.md\""), ['path:./local/file.ts', 'path:../up/file.md']);
assert.deepEqual(targets('config at ~/.zshrc and /Users/me/a.ts'), ['path:~/.zshrc', 'path:/Users/me/a.ts']);
assert.deepEqual(targets('C:\\Users\\me\\demo.ts'), ['path:C:\\Users\\me\\demo.ts']);
// Directory-looking and extensionless relative tokens stay ordinary text.
assert.deepEqual(targets('units are px/em and a/b'), []);
// A path-looking tail inside a URL is part of the URL, not a second link.
assert.deepEqual(targets('https://example.com/src/app.ts'), ['url:https://example.com/src/app.ts']);
// Chinese prose around a path must not stick to the match.
assert.deepEqual(targets('已修改：src/a/b.css，请检查'), ['path:src/a/b.css']);
assert.deepEqual(targets('目录 src/a/b/'), ['path:src/a/b/']);

// ── Styled underline normalization (panel side) ──────────────────────────────

// xterm.js renders any OSC 8 hyperlink with a dashed underline, so strip the
// sequences and let Finch's modifier-click link handling take over.
assert.equal(stripOsc8Hyperlinks('\x1b]8;id=abc;file:///tmp/a.ts\x1b\\text\x1b]8;;\x1b\\'), 'text');
assert.equal(stripOsc8Hyperlinks('\x1b]8;;https://example.com\x07site\x1b]8;;\x07'), 'site');
assert.equal(stripOsc8Hyperlinks('plain text'), 'plain text');
assert.equal(
  sanitizeTerminalOutput('\x1b]8;;file:///x\x1b\\\x1b[4;34;4mpath\x1b[m\x1b]8;;\x1b\\'),
  '\x1b[4;34;4mpath\x1b[m',
);

assert.equal(rewriteUnderlineStyles('\x1b[4:4mfoo\x1b[24m'), '\x1b[4mfoo\x1b[24m');
assert.equal(rewriteUnderlineStyles('\x1b[4:5mfoo'), '\x1b[4mfoo');
assert.equal(rewriteUnderlineStyles('\x1b[0;4:3;38;5;12mfoo'), '\x1b[0;4;38;5;12mfoo');
assert.equal(rewriteUnderlineStyles('\x1b[4:0mfoo'), '\x1b[4:0mfoo');
assert.equal(rewriteUnderlineStyles('\x1b[4mfoo'), '\x1b[4mfoo');
assert.equal(rewriteUnderlineStyles('\x1b[38:2::10:20:30mfoo'), '\x1b[38:2::10:20:30mfoo');
{
  const chunks = [];
  const normalizer = new UnderlineNormalizer((text) => chunks.push(text));
  normalizer.push('a\x1b[4:');
  assert.deepEqual(chunks, ['a']);
  normalizer.push('5mb\x1b[0m');
  assert.equal(chunks.join(''), 'a\x1b[4mb\x1b[0m');
  normalizer.push('tail\x1b');
  normalizer.drain();
  assert.equal(chunks.at(-1), '\x1b');
}
{
  // An OSC 8 sequence split across chunks is stripped only once complete.
  const chunks = [];
  const normalizer = new UnderlineNormalizer((text) => chunks.push(text));
  normalizer.push('a\x1b]8;id=1;file:///x');
  assert.deepEqual(chunks, ['a']);
  normalizer.push('\x1b\\b\x1b]8;;\x1b\\');
  assert.equal(chunks.join(''), 'ab');
}

// ── Host side: openPath / openUrl message handling ───────────────────────────

const root = mkdtempSync(path.join(tmpdir(), 'finch-shell-smoke-'));
const storagePath = path.join(root, 'storage');
mkdirSync(path.join(root, 'sub'), { recursive: true });
mkdirSync(storagePath, { recursive: true });
writeFileSync(path.join(root, 'sub', 'demo.ts'), 'export const demo = 1;\n');

let openPanelListener;
let messageListener;
const panel = {
  id: 'smoke-panel',
  visible: true,
  view: 'session',
  payload: { cwd: root },
  async postMessage() {},
  async reveal() {},
  onDidReceiveMessage(listener) {
    messageListener = listener;
    return { dispose() {} };
  },
  onDidChangeVisibility() {
    return { dispose() {} };
  },
  onDidDispose() {
    return { dispose() {} };
  },
};
const openedFiles = [];
const openedUrls = [];
const notices = [];
const createdPanels = [];
const ctx = {
  storagePath,
  subscriptions: [],
  i18n: { locale: 'en-US' },
  logger: { info() {}, warn() {}, error: console.error, debug() {} },
  icons: { register() { return { dispose() {} }; } },
  tools: { register() { return { dispose() {} }; } },
  browser: { async open(url) { openedUrls.push(url); } },
  ui: {
    onDidOpenPanel(listener) {
      openPanelListener = listener;
      return { dispose() {} };
    },
    createPanel(options) {
      createdPanels.push(options);
      return { async reveal() {} };
    },
    async openFilePreview(file) { openedFiles.push(file); },
    notify(message, type) { notices.push({ message, type }); },
  },
};

const extension = await import(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js')).href);
extension.activate(ctx);
openPanelListener(panel);

const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 30));
};

await messageListener({ type: 'openPath', path: 'sub/demo.ts' });
await settle();
assert.deepEqual(openedFiles, [path.join(root, 'sub', 'demo.ts')]);

await messageListener({ type: 'openPath', path: 'sub/demo.ts:12:4' });
await settle();
assert.deepEqual(openedFiles, [path.join(root, 'sub', 'demo.ts'), path.join(root, 'sub', 'demo.ts')]);

await messageListener({ type: 'openPath', path: path.join(root, 'sub', 'demo.ts') });
await settle();
assert.equal(openedFiles.length, 3);

await messageListener({ type: 'openPath', path: 'sub/missing.ts' });
await settle();
assert.equal(openedFiles.length, 3);
assert.match(notices.at(-1)?.message ?? '', /Path not found: sub\/missing\.ts/);

await messageListener({ type: 'openPath', path: 'sub/demo.ts\nrm -rf /' });
await settle();
assert.equal(openedFiles.length, 3);

await messageListener({ type: 'openUrl', url: 'https://example.com/docs' });
await messageListener({ type: 'openUrl', url: 'file:///etc/passwd' });
await settle();
assert.deepEqual(openedUrls, ['https://example.com/docs']);

// ── Relative paths resolve against the shell's live cwd after `cd` ───────────
// The PTY child is /usr/bin/login on macOS (which has no probe-able cwd), so the
// host must walk down to the shell child to learn where the user actually is.
if (process.platform !== 'win32') {
  let ptyMessageListener;
  const ptyPanel = {
    id: 'smoke-pty-panel',
    visible: true,
    view: 'session',
    payload: { cwd: root },
    async postMessage() {},
    async reveal() {},
    onDidReceiveMessage(listener) {
      ptyMessageListener = listener;
      return { dispose() {} };
    },
    onDidChangeVisibility() {
      return { dispose() {} };
    },
    onDidDispose() {
      return { dispose() {} };
    },
  };
  openPanelListener(ptyPanel);
  await ptyMessageListener({ type: 'panelReady', cwd: root, cols: 80, rows: 24 });
  await new Promise((resolve) => setTimeout(resolve, 900));
  await ptyMessageListener({ type: 'terminalInput', data: 'cd sub\r' });
  let resolved;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await ptyMessageListener({ type: 'openPath', path: 'demo.ts' });
    await settle();
    if (openedFiles.includes(path.join(root, 'sub', 'demo.ts'))) {
      resolved = path.join(root, 'sub', 'demo.ts');
      break;
    }
  }
  assert.equal(resolved, path.join(root, 'sub', 'demo.ts'), 'relative path after cd should resolve against the shell cwd');

  // ── Split pane inherits live visibility even when panel.visible stays stale ─
  let splitMessageListener;
  let splitVisibilityListener;
  const splitPosted = [];
  const splitPanel = {
    id: 'smoke-split-panel',
    visible: false,
    view: 'session',
    payload: { cwd: root },
    async postMessage(message) {
      splitPosted.push(message);
    },
    async reveal() {},
    onDidReceiveMessage(listener) {
      splitMessageListener = listener;
      return { dispose() {} };
    },
    onDidChangeVisibility(listener) {
      splitVisibilityListener = listener;
      return { dispose() {} };
    },
    onDidDispose() {
      return { dispose() {} };
    },
  };
  openPanelListener(splitPanel);
  await splitMessageListener({ type: 'panelReady', paneId: 'main', cwd: root, cols: 80, rows: 24 });
  // Host reports visibility through the event while panel.visible stays false.
  splitVisibilityListener(true);
  await splitMessageListener({ type: 'panelReady', paneId: 'pane-1', cwd: root, cols: 80, rows: 24 });
  await new Promise((resolve) => setTimeout(resolve, 900));
  await splitMessageListener({ type: 'terminalInput', paneId: 'pane-1', data: "printf 'SPLIT_VISIBLE_OK\\n'\r" });
  await splitMessageListener({ type: 'terminalInput', paneId: 'main', data: "printf 'MAIN_ISOLATED_OK\\n'\r" });

  let splitMatched = false;
  const splitDeadline = Date.now() + 5000;
  while (Date.now() < splitDeadline) {
    const mainText = splitPosted
      .filter((item) => item.type === 'terminalData' && item.paneId === 'main')
      .map((item) => item.data)
      .join('');
    const paneText = splitPosted
      .filter((item) => item.type === 'terminalData' && item.paneId === 'pane-1')
      .map((item) => item.data)
      .join('');
    if (paneText.includes('SPLIT_VISIBLE_OK') && mainText.includes('MAIN_ISOLATED_OK')) {
      assert.equal(mainText.includes('SPLIT_VISIBLE_OK'), false, 'split pane input must not leak into main pane');
      assert.equal(paneText.includes('MAIN_ISOLATED_OK'), false, 'main pane input must not leak into split pane');
      splitMatched = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(splitMatched, true, `split pane should receive live PTY output when visibility was updated via event: ${JSON.stringify(splitPosted)}`);
  await splitMessageListener({ type: 'closePane', paneId: 'pane-1' });

  // ── Persisted split layout restores on normal open, skipped on + newTab ────
  const persistedLayout = {
    kind: 'split',
    id: 'split-1',
    axis: 'row',
    ratio: 0.4,
    first: { kind: 'leaf', id: 'main' },
    second: { kind: 'leaf', id: 'pane-1' },
  };
  await splitMessageListener({ type: 'layoutChange', layout: persistedLayout });
  await splitMessageListener({ type: 'newTab', paneId: 'main' });
  await settle();
  assert.equal(createdPanels.at(-1)?.payload?.single, true, 'newTab should open a single-pane window');

  const restoredPosted = [];
  let restoredListener;
  openPanelListener({
    id: 'smoke-restored-panel',
    visible: true,
    view: 'session',
    payload: { cwd: root },
    async postMessage(message) { restoredPosted.push(message); },
    async reveal() {},
    onDidReceiveMessage(listener) { restoredListener = listener; return { dispose() {} }; },
    onDidChangeVisibility() { return { dispose() {} }; },
    onDidDispose() { return { dispose() {} }; },
  });
  await restoredListener({ type: 'panelReady', paneId: 'main', cwd: root, cols: 80, rows: 24 });
  const restoredInit = restoredPosted.find((item) => item.type === 'terminalInit');
  assert.deepEqual(restoredInit?.layout, persistedLayout, 'normal open should restore persisted split layout');

  const singlePosted = [];
  let singleListener;
  openPanelListener({
    id: 'smoke-single-panel',
    visible: true,
    view: 'session',
    payload: { cwd: root, single: true },
    async postMessage(message) { singlePosted.push(message); },
    async reveal() {},
    onDidReceiveMessage(listener) { singleListener = listener; return { dispose() {} }; },
    onDidChangeVisibility() { return { dispose() {} }; },
    onDidDispose() { return { dispose() {} }; },
  });
  await singleListener({ type: 'panelReady', paneId: 'main', cwd: root, cols: 80, rows: 24 });
  const singleInit = singlePosted.find((item) => item.type === 'terminalInit');
  assert.equal(singleInit?.layout, undefined, 'newTab single window should not restore split layout');
}

extension.deactivate?.();
console.log('SHELL_LINK_SMOKE_OK');
process.exit(0);
