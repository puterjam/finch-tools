import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findLinks } from '../src/links.ts';
import { UnderlineNormalizer, rewriteUnderlineStyles, sanitizeTerminalOutput, stripOsc8Hyperlinks } from '../src/sgr.ts';
import { clampSplitRatio, firstLeaf, removeLeaf, splitLeaf } from '../src/layout.ts';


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
    createPanel() { throw new Error('not used'); },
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
}

extension.deactivate?.();
console.log('SHELL_LINK_SMOKE_OK');
process.exit(0);
