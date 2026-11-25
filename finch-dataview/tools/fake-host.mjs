/**
 * Fake Finch host shared by tools/smoke.mjs, tools/ui-smoke.mjs and
 * tools/perf-scan.mjs.
 *
 * It activates the REAL `dist/index.js` against an in-memory ctx and a real
 * temporary directory, so the tool, the file layer and the panel RPC handlers
 * under test are exactly the ones that ship — only the host boundary is fake.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { activate } from '../dist/index.js';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Finch's real `ctx.i18n` only resolves fields a manifest declares — a custom
 * key such as `panel.record.save` is NOT in the catalog, and `t()` returns the
 * key itself. The fake host models that faithfully; the previous stub returned
 * `false` for everything, so only the English fallback path was ever exercised
 * and a page full of raw keys could still look green.
 */
function loadCatalog(locale) {
  try {
    return JSON.parse(readFileSync(join(root, 'i18n', `${locale}.json`), 'utf8'));
  } catch {
    return {};
  }
}

function lookup(catalog, key) {
  const value = key.split('.').reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), catalog);
  return typeof value === 'string' ? value : undefined;
}

export function makeI18n(locale = 'zh-CN') {
  const primary = loadCatalog(locale);
  const fallback = loadCatalog('en-US');
  return {
    locale,
    has(key) {
      return lookup(primary, key) !== undefined || lookup(fallback, key) !== undefined;
    },
    t(key, vars) {
      let template = lookup(primary, key) ?? lookup(fallback, key) ?? key;
      if (vars) {
        template = template.replace(/\{(\w+)\}/g, (match, name) => (vars[name] === undefined ? match : String(vars[name])));
      }
      return template;
    },
    onDidChangeLocale: () => ({ dispose() {} }),
  };
}

export const tempDirs = [];

export function makeHost({ settingRoot = '', view = 'session', locale = 'zh-CN' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'finch-dataview-'));
  tempDirs.push(dir);
  const storagePath = join(dir, 'storage');
  mkdirSync(storagePath, { recursive: true });
  const values = new Map();
  const tools = new Map();
  const openListeners = [];
  const notices = [];
  let settingsMenu = null;

  const ctx = {
    storagePath,
    subscriptions: [],
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    i18n: makeI18n(locale),
    storage: {
      async get(key) { return values.get(key); },
      async set(key, value) { values.set(key, value); },
      async delete(key) { values.delete(key); },
      async keys() { return [...values.keys()]; },
      async clear() { values.clear(); },
    },
    settings: {
      get: (key) => (key === 'tablesRoot' ? settingRoot || undefined : undefined),
      all: () => (settingRoot ? { tablesRoot: settingRoot } : {}),
    },
    ui: {
      onDidOpenPanel(listener) {
        openListeners.push(listener);
        return { dispose() {} };
      },
      createPanel() { throw new Error('createPanel is not used by these tests'); },
      async openFilePreview() {},
      async openDiff() {},
      pickFile: async () => ({ action: 'dismissed', files: [] }),
      showModalDialog: async () => ({ action: 'cancel', values: {} }),
      notify(message) { notices.push(message); },
      showToast: async () => ({ dismissed: false }),
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition);
        return { dispose() {} };
      },
    },
    settingsMenu: {
      register(provider) {
        settingsMenu = provider;
        return { dispose() {}, notifyUpdate() {} };
      },
    },
    composerActions: { register() { return { dispose() {} }; } },
    events: { onDidReceiveEvent: () => ({ dispose() {} }) },
  };

  activate(ctx);

  function openPanel(panelView = view) {
    const panel = {
      id: 'panel-1',
      view: panelView,
      sessionId: panelView === 'session' ? 'session-1' : undefined,
      spaceId: undefined,
      spaceName: undefined,
      visible: true,
      messages: [],
      async reveal() {},
      async postMessage(message) { panel.messages.push(message); },
      async setToolbar() {},
      async updateToolbarItem() {},
      onDidReceiveMessage(listener) { panel.listener = listener; return { dispose() {} }; },
      onDidChangeVisibility(listener) { panel.visibilityListener = listener; return { dispose() {} }; },
      onDidDispose(listener) { panel.disposeListener = listener; return { dispose() {} }; },
      dispose() {},
      async send(message) { return panel.listener ? panel.listener(message) : undefined; },
      events() { return panel.messages.filter((message) => message && message.type === 'event'); },
      last(type) { return [...panel.messages].reverse().find((message) => message && message.type === type); },
      async waitFor(type, timeout = 2000) {
        const started = Date.now();
        for (;;) {
          const found = panel.last(type);
          if (found) return found;
          if (Date.now() - started > timeout) return undefined;
          await sleep(10);
        }
      },
      /** Events broadcast after `${from}` (an index into `messages`). */
      eventsSince(from) { return panel.messages.slice(from).filter((message) => message && message.type === 'event'); },
    };
    for (const listener of openListeners) listener(panel);
    return panel;
  }

  return {
    dir,
    storagePath,
    tablesRoot: join(storagePath, 'tables'),
    ctx,
    tools,
    values,
    notices,
    openPanel,
    get settingsMenu() { return settingsMenu; },
    tool(name = 'dataview') { return tools.get(name); },
    async run(input) { return tools.get('dataview').execute(input, {}); },
    text(result) { return result.content.map((item) => item.text).join('\n'); },
    json(result) { return JSON.parse(result.content.map((item) => item.text).join('\n')); },
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
}

export function cleanupAll() {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs.length = 0;
}
