/**
 * Data Tables panel — React, built on @finchtoys/ui so every control matches
 * Finch itself (buttons, inputs, dialogs, badges) and follows the active skin
 * through the host's `--finch-*` tokens.
 *
 * The page has no filesystem access: every read/write is an RPC to the backend
 * through `window.finch.postMessage`, whose listener returns the reply. The
 * small store below keeps that async plumbing out of the components.
 */

import {
  Badge,
  Button,
  CheckBox,
  Empty,
  InlineSelect,
  Input,
  TextArea,
} from '@finchtoys/ui';
import { ArrowLeft, Columns3, Plus, RefreshCw, Table2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { resolveLocale, translator, type Translate } from './strings';

// ── Types ──────────────────────────────────────────────────────────────────

type View = 'home' | 'table' | 'record';

interface TableListing {
  slug: string;
  name: string;
  description: string;
  recordCount: number;
  columnCount: number;
  updatedAt: number;
}

type ColumnType = 'text' | 'number' | 'bool' | 'date' | 'url' | 'select' | 'multiselect';

interface ColumnDef {
  key: string;
  label?: string;
  type?: ColumnType;
  options?: string[];
  hidden?: boolean;
  declared?: boolean;
}

/** A column the table actually shows (declared ones plus discovered fields). */
interface EffectiveColumn {
  key: string;
  label: string;
  type: ColumnType;
  options?: string[];
  hidden?: boolean;
  declared: boolean;
}

interface ViewDef {
  id: string;
  name: string;
}

interface TableMeta {
  slug: string;
  name: string;
  description: string;
  /** Already resolved by the backend: declared columns plus discovered fields. */
  columns: EffectiveColumn[];
  views: ViewDef[];
}

interface RecordEntry {
  id: string;
  rev: string;
  mtimeMs: number;
  fields: Record<string, unknown>;
}

interface RecordDetail extends RecordEntry {
  body: string;
  inline: { key: string; value: string; line: number }[];
}

interface SortSpec {
  key: string;
  dir: 'asc' | 'desc';
}

interface ModalField {
  key: string;
  label: string;
  type?: 'text' | 'textarea' | 'select';
  value?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  mono?: boolean;
}

interface ModalSpec {
  title: string;
  body?: string;
  fields?: ModalField[];
  submitLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onSubmit: (values: Record<string, string>) => void | Promise<void>;
}

interface ConflictState {
  rev: string;
  fields: Record<string, unknown>;
  body: string;
  inline: RecordDetail['inline'];
}

interface Store {
  view: View;
  locale: string;
  appView: boolean;
  tablesRoot: string;
  tables: TableListing[];
  table: TableMeta | null;
  records: RecordEntry[];
  record: RecordDetail | null;
  draft: Record<string, string | boolean>;
  draftBody: string;
  dirty: boolean;
  conflict: ConflictState | null;
  modal: ModalSpec | null;
  toast: { text: string; id: number } | null;
  columnsHidden: Record<string, string[]>;
  activeView: string;
  sort: SortSpec[];
  busy: boolean;
  loaded: boolean;
  pending: Record<string, () => void> | null;
}

// ── Store ──────────────────────────────────────────────────────────────────

const store: Store = {
  view: 'home',
  locale: 'zh-CN',
  appView: false,
  tablesRoot: '',
  tables: [],
  table: null,
  records: [],
  record: null,
  draft: {},
  draftBody: '',
  dirty: false,
  conflict: null,
  modal: null,
  toast: null,
  columnsHidden: {},
  activeView: '',
  sort: [],
  busy: false,
  loaded: false,
  pending: null,
};

const listeners = new Set<() => void>();

function set(patch: Partial<Store>): void {
  Object.assign(store, patch);
  for (const listener of listeners) listener();
}

function useStore(): Store {
  const [, bump] = useState(0);
  useEffect(() => {
    const listener = () => bump((value) => value + 1);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return store;
}

function t(): Translate {
  return translator(store.locale);
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
function showToast(message: string): void {
  set({ toast: { text: message, id: Date.now() } });
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => set({ toast: null }), 2400);
}

// ── Transport ──────────────────────────────────────────────────────────────

interface Bridge {
  postMessage: (message: unknown) => void;
  onMessage: (listener: (message: unknown) => void) => void;
  panel?: {
    setTitle?: (title: string) => Promise<void> | void;
    updateToolbarItem?: (id: string, patch: Record<string, unknown>) => Promise<void> | void;
  };
}

const bridge = (window as unknown as { finch?: Bridge }).finch;

let sequence = 0;
const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

function call<T>(type: string, payload: Record<string, unknown> = {}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const requestId = `r${(sequence += 1)}`;
    const timer = setTimeout(() => {
      if (!pending.has(requestId)) return;
      pending.delete(requestId);
      reject(new Error('The host did not answer in time.'));
    }, 30000);
    pending.set(requestId, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value as T);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    bridge?.postMessage({ type, requestId, ...payload });
  });
}

// ── Actions ────────────────────────────────────────────────────────────────

async function refreshTables(): Promise<void> {
  try {
    const payload = await call<{ tables: TableListing[]; tablesRoot: string }>('requestTables');
    set({ tables: payload.tables ?? [], tablesRoot: payload.tablesRoot ?? store.tablesRoot });
  } catch (error) {
    showToast(message(error));
  }
}

interface InitPayload {
  tablesRoot: string;
  tables: TableListing[];
  env?: { view?: string; locale?: string };
}

function applyInit(payload: InitPayload): void {
  const locale = payload.env?.locale || store.locale;
  set({
    tablesRoot: payload.tablesRoot ?? '',
    tables: payload.tables ?? [],
    locale,
    appView: payload.env?.view === 'appView',
    loaded: true,
  });
}

async function openTable(slug: string): Promise<void> {
  set({ view: 'table', activeView: '', sort: [], table: { slug, name: slug, description: '', columns: [], views: [] }, records: [] });
  try {
    const payload = await call<{ table: TableMeta; records: RecordEntry[] }>('requestTable', { table: slug });
    set({ table: payload.table, records: payload.records ?? [] });
  } catch (error) {
    showToast(message(error));
  }
}

async function reloadRows(): Promise<void> {
  if (!store.table) return;
  try {
    const payload = await call<{ table: TableMeta; records: RecordEntry[] }>('requestTable', {
      table: store.table.slug,
      view: store.activeView || undefined,
      sort: store.sort.length ? store.sort : undefined,
    });
    set({ table: payload.table, records: payload.records ?? [] });
  } catch (error) {
    showToast(message(error));
  }
}

function hydrateDraft(record: RecordDetail): Store['draft'] {
  const draft: Record<string, string | boolean> = {};
  const columns = store.table?.columns ?? [];
  for (const column of columns) {
    const value = record.fields[column.key];
    draft[column.key] = column.type === 'bool' ? value === true || value === 'true' : value == null ? '' : String(value);
  }
  for (const [key, value] of Object.entries(record.fields)) {
    if (key in draft) continue;
    if (key === 'created' || key === 'updated' || key === 'id') continue;
    draft[key] = value == null ? '' : Array.isArray(value) ? value.join(', ') : String(value);
  }
  return draft;
}

async function openRecord(id: string): Promise<void> {
  try {
    const payload = await call<{ record: RecordDetail }>('requestRecord', { table: store.table?.slug, record: id });
    set({
      view: 'record',
      record: payload.record,
      draft: hydrateDraft(payload.record),
      draftBody: payload.record.body,
      dirty: false,
      conflict: null,
    });
  } catch (error) {
    showToast(message(error));
  }
}

function openNewRecord(): void {
  if (!store.table) return;
  const draft: Record<string, string | boolean> = {};
  for (const column of store.table.columns) draft[column.key] = column.type === 'bool' ? false : '';
  draft.__id = '';
  set({ view: 'record', record: null, draft, draftBody: '', dirty: false, conflict: null });
}

function collectFields(): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  const original = store.record?.fields ?? {};
  for (const [key, value] of Object.entries(store.draft)) {
    if (key === '__id') continue;
    if (typeof value === 'boolean') {
      fields[key] = value;
      continue;
    }
    const text = value.trim();
    if (text === '') {
      if (original[key] !== undefined && original[key] !== null) fields[key] = null;
      continue;
    }
    const column = store.table?.columns.find((item) => item.key === key);
    if (column?.type === 'number') {
      const num = Number(text);
      fields[key] = Number.isFinite(num) ? num : text;
      continue;
    }
    fields[key] = text;
  }
  return fields;
}

async function saveRecord(forceRev?: string): Promise<void> {
  if (!store.table || store.busy) return;
  set({ busy: true });
  try {
    const fields = collectFields();
    const body = store.draftBody;
    const isNew = !store.record;
    if (isNew && Object.values(fields).filter((value) => value !== null && value !== '').length === 0 && !body.trim()) {
      showToast(t()('panel.record.empty'));
      return;
    }
    const result = isNew
      ? await call<{ record: string; rev: string }>('createRecord', {
        table: store.table.slug,
        id: String(store.draft.__id ?? '').trim() || undefined,
        fields,
        body,
      })
      : await call<{ type?: string; rev?: string; record?: string; current?: RecordDetail }>('saveRecord', {
        table: store.table.slug,
        record: store.record?.id,
        rev: forceRev || store.record?.rev,
        fields,
        body,
      });
    if (result && (result as { type?: string }).type === 'conflict') {
      const current = (result as { current?: RecordDetail }).current;
      if (current) {
        set({ conflict: { rev: current.rev, fields: current.fields, body: current.body, inline: current.inline } });
      }
      return;
    }
    const id = (result as { record?: string }).record ?? store.record?.id ?? '';
    set({ dirty: false, conflict: null });
    showToast(t()('panel.record.saved'));
    await openRecord(id);
    await refreshTableQuietly();
  } catch (error) {
    showToast(message(error));
  } finally {
    set({ busy: false });
  }
}

async function refreshTableQuietly(): Promise<void> {
  if (!store.table) return;
  try {
    const payload = await call<{ table: TableMeta; records: RecordEntry[] }>('requestTable', { table: store.table.slug });
    set({ table: payload.table, records: payload.records ?? [] });
  } catch {
    // Quiet refresh: the next explicit action will surface a real error.
  }
}

async function deleteRecordNow(): Promise<void> {
  if (!store.table || !store.record) return;
  try {
    await call('deleteRecord', { table: store.table.slug, record: store.record.id });
    showToast(t()('panel.toast.deleted'));
    set({ view: 'table', record: null, dirty: false, conflict: null });
    await refreshTableQuietly();
  } catch (error) {
    showToast(message(error));
  }
}

function openRootDialog(): void {
  set({
    modal: {
      title: t()('panel.dialog.root.title'),
      body: t()('panel.dialog.root.body'),
      submitLabel: t()('panel.dialog.root.save'),
      fields: [{ key: 'root', label: t()('panel.dialog.root.field'), value: store.tablesRoot }],
      onSubmit: async (values) => {
        try {
          await call('setTablesRoot', { root: values.root });
          closeModal();
          await goHomeNow();
        } catch (error) {
          showToast(message(error));
        }
      },
    },
  });
}

function openImport(): void {
  if (!store.table) return;
  set({
    modal: {
      title: t()('panel.dialog.import.title'),
      body: t()('panel.dialog.import.body'),
      submitLabel: t()('panel.dialog.import.submit'),
      fields: [{ key: 'csv', label: t()('panel.dialog.import.field'), type: 'textarea', mono: true }],
      onSubmit: async (values) => {
        try {
          const result = await call<{ count: number }>('importCsv', { table: store.table?.slug, csv: values.csv });
          closeModal();
          showToast(t()('panel.toast.imported', { count: result.count }));
          await reloadRows();
        } catch (error) {
          showToast(message(error));
        }
      },
    },
  });
}

async function openExport(): Promise<void> {
  if (!store.table) return;
  try {
    const result = await call<{ table: string; csv: string; count: number }>('exportCsv', {
      table: store.table.slug,
      view: store.activeView || undefined,
    });
    set({
      modal: {
        title: t()('panel.dialog.export.title'),
        body: `${result.table} · ${t()('panel.home.records', { count: result.count })}`,
        submitLabel: t()('panel.toast.exported'),
        fields: [{ key: 'csv', label: 'CSV', type: 'textarea', value: result.csv, mono: true }],
        onSubmit: async (values) => {
          try {
            await navigator.clipboard.writeText(values.csv ?? '');
            showToast(t()('panel.toast.exported'));
          } catch {
            // Clipboard can be unavailable in a webview; the text is visible.
          }
          closeModal();
        },
      },
    });
  } catch (error) {
    showToast(message(error));
  }
}

function openNewTable(): void {
  set({
    modal: {
      title: t()('panel.dialog.newTable.title'),
      submitLabel: t()('panel.dialog.create'),
      // Only a name: columns are the table's own business, added from the
      // header once there is data to describe.
      fields: [{ key: 'name', label: t()('panel.dialog.newTable.name'), placeholder: '小程序清单' }],
      onSubmit: async (values) => {
        const name = String(values.name ?? '').trim();
        if (!name) return;
        try {
          const created = await call<{ table: string }>('createTable', { name });
          closeModal();
          await refreshTables();
          await openTable(created.table);
        } catch (error) {
          showToast(message(error));
        }
      },
    },
  });
}

function closeModal(): void {
  set({ modal: null });
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── Navigation guards ──────────────────────────────────────────────────────

function guardLeave(next: () => void): void {
  if (store.view !== 'record' || !store.dirty) {
    next();
    return;
  }
  set({
    modal: {
      title: t()('panel.record.unsavedTitle'),
      body: t()('panel.record.unsavedBody'),
      submitLabel: t()('panel.record.discard'),
      danger: true,
      onSubmit: () => {
        closeModal();
        set({ dirty: false });
        next();
      },
    },
  });
}

async function goHomeNow(): Promise<void> {
  set({ view: 'home', table: null, record: null, dirty: false, conflict: null });
  await refreshTables();
}

function goHome(): void {
  guardLeave(() => {
    void goHomeNow();
  });
}

function backToTable(): void {
  guardLeave(() => {
    set({ view: 'table', dirty: false, conflict: null });
    void refreshTableQuietly();
  });
}

// ── Live updates from the AI ───────────────────────────────────────────────

async function handleEvent(event: {
  event?: string;
  kind?: string;
  table?: string;
  record?: string;
  rev?: string;
  origin?: string;
}): Promise<void> {
  if (!event?.event) return;
  if (event.event === 'tables' || event.kind === 'tables') {
    await refreshTables();
    return;
  }
  if (event.event === 'table') {
    if (store.view === 'table' && store.table?.slug === event.table) await refreshTableQuietly();
    return;
  }
  if (event.event !== 'record' || !event.table || !event.record) return;

  if (store.view === 'table' && store.table?.slug === event.table) {
    try {
      const payload = await call<{ record: RecordDetail }>('requestRecord', { table: event.table, record: event.record });
      const index = store.records.findIndex((entry) => entry.id === event.record);
      if (index === -1) {
        await reloadRows();
      } else {
        const next = [...store.records];
        next[index] = payload.record;
        set({ records: next });
      }
    } catch {
      // The record may have been deleted; the next explicit refresh reconciles.
    }
    return;
  }
  if (store.view === 'record' && store.table?.slug === event.table && store.record?.id === event.record && event.origin === 'ai') {
    try {
      const payload = await call<{ record: RecordDetail }>('requestRecord', { table: event.table, record: event.record });
      if (!store.dirty) {
        set({
          record: payload.record,
          draft: hydrateDraft(payload.record),
          draftBody: payload.record.body,
          dirty: false,
        });
      } else {
        set({ conflict: { rev: payload.record.rev, fields: payload.record.fields, body: payload.record.body, inline: payload.record.inline } });
      }
    } catch {
      // Ignore: the conflict path is best-effort until the user saves.
    }
  }
}

// ── Host messages ──────────────────────────────────────────────────────────

function installBridge(): void {
  if (!bridge) return;
  bridge.onMessage((raw) => {
    const msg = raw as Record<string, unknown>;
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'response': {
        const entry = pending.get(String(msg.requestId));
        if (!entry) return;
        pending.delete(String(msg.requestId));
        if (msg.ok) entry.resolve(msg.data);
        else entry.reject(new Error(String(msg.error || 'The host rejected the request.')));
        return;
      }
      case 'init':
        applyInit(msg as unknown as InitPayload);
        return;
      case 'event':
        void handleEvent(msg as Parameters<typeof handleEvent>[0]);
        return;
      case 'error':
        if (msg.message) showToast(String(msg.message));
        return;
      case 'finch:env':
        set({ appView: msg.view === 'appView', locale: typeof msg.locale === 'string' && msg.locale ? msg.locale : store.locale });
        void refreshTables();
        return;
      case 'finch:menu':
        handleToolbar(String(msg.itemId));
        return;
      default:
        return;
    }
  });
}

function handleToolbar(itemId: string): void {
  if (itemId === 'back') {
    if (store.view === 'record') backToTable();
    else if (store.view === 'table') goHome();
    return;
  }
  if (itemId === 'new-table') {
    openNewTable();
    return;
  }
  if (itemId === 'new-record') {
    if (store.view === 'record') backToTable();
    openNewRecord();
    return;
  }
  if (itemId === 'import') {
    openImport();
    return;
  }
  if (itemId === 'export') {
    void openExport();
    return;
  }
  if (itemId === 'refresh') {
    if (store.view === 'home') void refreshTables();
    else if (store.table) void openTable(store.table.slug);
  }
}

installBridge();
void call<InitPayload>('requestInit').then(applyInit).catch(() => {});

// ── Components ─────────────────────────────────────────────────────────────

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(formatValue).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function formatDate(ms: number | undefined): string {
  if (!ms) return '—';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function syncToolbar(view: View): void {
  const panel = bridge?.panel;
  if (!panel?.updateToolbarItem) return;
  const patch = (id: string, disabled: boolean) => {
    try {
      Promise.resolve(panel.updateToolbarItem?.(id, { disabled })).catch(() => {});
    } catch {
      // Older hosts simply do not expose this; the in-page controls still work.
    }
  };
  patch('back', view === 'home');
  patch('new-record', view !== 'table');
}

function HomeView({ state }: { state: Store }): JSX.Element {
  const tr = t();
  return (
    <section id="homeView" className="view" hidden={state.view !== 'home'} aria-labelledby="homeTitle">
      <div className="home-head">
        <div>
          <h2 id="homeTitle" className="home-title">{tr('panel.home.title')}</h2>
          <p id="homeTagline" className="home-tagline">{tr('panel.home.tagline')}</p>
        </div>
        <div className="home-cta">
          <Button id="newTable" variant="primary" size="sm" leadingIcon={<Plus size={14} />} onClick={openNewTable}>
            {tr('panel.home.newTable')}
          </Button>
        </div>
      </div>
      {state.tables.length === 0 ? (
        <div id="homeEmpty" className="home-empty">
          <Empty title={tr('panel.home.emptyTitle')} description={tr('panel.home.emptyBody')}>
            <Button variant="secondary" size="sm" onClick={openNewTable}>
              {tr('panel.home.newTable')}
            </Button>
          </Empty>
        </div>
      ) : (
        <div id="homeGrid" className="home-grid">
          {state.tables.map((table) => (
            <button
              key={table.slug}
              type="button"
              className="doc-card"
              onClick={() => void openTable(table.slug)}
            >
              <span className="doc-title">{table.name}</span>
              <span className="doc-sub">{table.description || table.slug}</span>
              <span className="doc-foot">
                <Badge size="sm">{tr('panel.home.records', { count: table.recordCount })}</Badge>
                <Badge size="sm">{tr('panel.home.columns', { count: table.columnCount })}</Badge>
                <span className="doc-foot-sep">{tr('panel.home.updated', { date: formatDate(table.updatedAt) })}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function visibleColumns(state: Store): ColumnDef[] {
  if (!state.table) return [];
  const hidden = state.columnsHidden[state.table.slug] ?? [];
  return state.table.columns.filter((column) => !hidden.includes(column.key));
}

/** Property type picker: 自动 first, then the seven Finch column kinds. */
const COLUMN_TYPES: { value: string }[] = [
  { value: 'auto' },
  { value: 'text' },
  { value: 'number' },
  { value: 'date' },
  { value: 'bool' },
  { value: 'url' },
  { value: 'select' },
  { value: 'multiselect' },
];

function columnTypeOptions(): { value: string; label: string }[] {
  const tr = t();
  return COLUMN_TYPES.map((option) => ({ value: option.value, label: tr(`panel.type.${option.value}`) }));
}

async function addColumnNow(key: string, columnType: string): Promise<void> {
  if (!store.table) return;
  const name = key.trim();
  if (!name) return;
  try {
    await call('addColumn', {
      table: store.table.slug,
      key: name,
      label: name,
      columnType: columnType === 'auto' ? undefined : columnType,
    });
    await reloadRows();
  } catch (error) {
    showToast(message(error));
  }
}

async function updateColumnNow(key: string, patch: { label?: string; columnType?: string | null; hidden?: boolean }): Promise<void> {
  if (!store.table) return;
  try {
    await call('updateColumn', { table: store.table.slug, key, ...patch });
    await reloadRows();
  } catch (error) {
    showToast(message(error));
  }
}

async function deleteColumnNow(key: string): Promise<void> {
  if (!store.table) return;
  try {
    await call('deleteColumn', { table: store.table.slug, key });
    await reloadRows();
  } catch (error) {
    showToast(message(error));
  }
}

/** One editable cell. Commits on blur/Enter; Enter and Tab move the cursor. */
function Cell({
  rowIndex,
  columnIndex,
  column,
  value,
  recordId,
  dirty,
}: {
  rowIndex: number;
  columnIndex: number;
  column: EffectiveColumn;
  value: unknown;
  recordId: string | undefined;
  dirty: boolean;
}): JSX.Element {
  const [draft, setDraft] = useState(() => formatValue(value));
  const [editing, setEditing] = useState(false);
  // Enter commits, then the focus move blurs the same input — without these
  // two guards that second blur creates a duplicate record.
  const lastCommitted = useRef(formatValue(value));
  const inFlight = useRef(false);

  useEffect(() => {
    if (editing) return;
    setDraft(formatValue(value));
    lastCommitted.current = formatValue(value);
  }, [value, editing]);

  const commit = async (next: string) => {
    if (next === lastCommitted.current || inFlight.current) return;
    inFlight.current = true;
    try {
      const payload: Record<string, unknown> = { table: store.table?.slug, field: column.key, value: next };
      if (recordId) payload.record = recordId;
      const result = await call<{ record: string }>('saveCell', payload);
      lastCommitted.current = next;
      if (!recordId) {
        // The row graduated into a real record: clear the draft so the same
        // value is not written a second time from the empty row.
        setDraft('');
        lastCommitted.current = '';
        await reloadRows();
      }
    } catch (error) {
      showToast(message(error));
      setDraft(formatValue(value));
      lastCommitted.current = formatValue(value);
    } finally {
      inFlight.current = false;
    }
  };

  const move = (columnOffset: number, rowOffset: number) => {
    const target = `[data-cell="${rowIndex + rowOffset}:${columnIndex + columnOffset}"]`;
    const node = document.querySelector<HTMLElement>(target);
    if (node) {
      node.focus();
      if (node instanceof HTMLInputElement) node.select();
    }
  };

  if (column.type === 'bool') {
    return (
      <td className="cell cell-bool">
        <CheckBox
          active={value === true || value === 'true'}
          size="sm"
          onToggle={() => {
            void commit(value === true ? 'false' : 'true');
          }}
        />
      </td>
    );
  }

  return (
    <td className={`cell${dirty ? ' is-dirty' : ''}`}>
      <input
        className="cell-input"
        data-cell={`${rowIndex}:${columnIndex}`}
        data-field={column.key}
        value={draft}
        inputMode={column.type === 'number' ? 'decimal' : undefined}
        type={column.type === 'date' ? 'text' : 'text'}
        placeholder={column.type === 'date' ? 'YYYY-MM-DD' : ''}
        onFocus={() => setEditing(true)}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          setEditing(false);
          void commit(draft.trim());
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            void commit(draft.trim()).then(() => move(0, 1));
          } else if (event.key === 'Tab') {
            event.preventDefault();
            void commit(draft.trim()).then(() => {
              const lastColumn = (store.table?.columns.filter((item) => !item.hidden).length ?? 1) - 1;
              if (columnIndex >= lastColumn) move(-lastColumn, 1);
              else move(1, 0);
            });
          } else if (event.key === 'Escape') {
            setDraft(formatValue(value));
            (event.target as HTMLInputElement).blur();
          }
        }}
      />
    </td>
  );
}

function ColumnHeaderMenu({
  column,
  onClose,
}: {
  column: EffectiveColumn;
  onClose: () => void;
}): JSX.Element {
  const [rename, setRename] = useState(column.label);
  return (
    <div id="columnMenu" className="column-menu" role="menu">
      <label className="column-menu-label" htmlFor="columnRename">{t()('panel.column.name')}</label>
      <Input
        id="columnRename"
        value={rename}
        onChange={(event) => setRename(event.target.value)}
        onBlur={() => {
          if (rename.trim() && rename.trim() !== column.label) void updateColumnNow(column.key, { label: rename.trim() });
        }}
        size="sm"
      />
      <span className="column-menu-label">{t()('panel.column.type')}</span>
      <div id="columnTypeSelect">
        <InlineSelect
          value={column.type}
          options={columnTypeOptions().filter((option) => option.value !== 'auto')}
          onChange={(next) => void updateColumnNow(column.key, { columnType: String(next) })}
        />
      </div>
      <div className="column-menu-actions">
        <Button variant="ghost" size="sm" data-action="hide" onClick={() => { void updateColumnNow(column.key, { hidden: true }); onClose(); }}>
          {t()('panel.column.hide')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          data-action="delete"
          disabled={column.key === 'title'}
          onClick={() => {
            set({
              modal: {
                title: t()('panel.column.deleteTitle', { name: column.label }),
                body: t()('panel.column.deleteBody'),
                submitLabel: t()('panel.column.delete'),
                danger: true,
                onSubmit: async () => {
                  closeModal();
                  await deleteColumnNow(column.key);
                },
              },
            });
            onClose();
          }}
        >
          {t()('panel.column.delete')}
        </Button>
      </div>
    </div>
  );
}

function AddColumnPopover({ onClose }: { onClose: () => void }): JSX.Element {
  const [name, setName] = useState('');
  const [columnType, setColumnType] = useState('auto');
  return (
    <div id="columnForm" className="add-column" role="dialog" aria-label={t()('panel.column.add')}>
      <Input
        id="columnName"
        value={name}
        placeholder={t()('panel.column.name')}
        autoFocus
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && name.trim()) {
            void addColumnNow(name, columnType).then(onClose);
          }
          if (event.key === 'Escape') onClose();
        }}
        size="sm"
      />
      <div id="columnType" className="add-column-type">
        <span className="add-column-label">{t()('panel.column.type')}</span>
        <InlineSelect value={columnType} options={columnTypeOptions()} onChange={(next) => setColumnType(String(next))} />
      </div>
      <div className="add-column-actions">
        <Button variant="ghost" size="sm" onClick={onClose}>{t()('panel.column.cancel')}</Button>
        <Button
          id="columnSubmit"
          variant="primary"
          size="sm"
          disabled={!name.trim()}
          onClick={() => {
            void addColumnNow(name, columnType).then(onClose);
          }}
        >
          {t()('panel.column.create')}
        </Button>
      </div>
    </div>
  );
}

function TableView({
  state,
  onColumns,
}: {
  state: Store;
  onColumns: (hidden: string[]) => void;
}): JSX.Element {
  const tr = t();
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const table = state.table;
  const columns = state.table ? state.table.columns.filter((column) => !(state.columnsHidden[state.table?.slug ?? ''] ?? []).includes(column.key) && !column.hidden) : [];
  const needle = search.trim().toLowerCase();
  const rows = needle
    ? state.records.filter((record) => {
      const haystack = [record.id, ...columns.map((column) => formatValue(record.fields[column.key]))].join(' ').toLowerCase();
      return haystack.includes(needle);
    })
    : state.records;

  const viewOptions = [{ value: '', label: tr('panel.table.allRecords') }, ...(table?.views ?? []).map((view) => ({ value: view.id, label: view.name }))];
  const viewValue = state.activeView || '';

  return (
    <section id="tableView" className="view" hidden={state.view !== 'table'}>
      <div className="table-head">
        <Button id="tableBack" variant="ghost" size="sm" icon={<ArrowLeft size={15} />} onClick={goHome} aria-label={tr('panel.back')} />
        <div className="table-title">
          <h2 id="tableName">{table?.name ?? ''}</h2>
          <p id="tableSub" className="table-sub">
            {table ? `${table.slug} · ${tr('panel.home.records', { count: state.records.length })}` : ''}
          </p>
        </div>
        <div className="table-tools">
          <div id="viewSelect" className="control-wrap">
            <InlineSelect
              value={viewValue}
              options={viewOptions}
              onChange={(value) => {
                set({ activeView: String(value) });
                void reloadRows();
              }}
            />
          </div>
          <div className="search-wrap">
            <Input
              id="searchInput"
              value={search}
              placeholder={tr('panel.table.search')}
              onChange={(event) => setSearch(event.target.value)}
              size="sm"
            />
          </div>
          <div className="menu-wrap">
            <Button id="columnsBtn" variant="secondary" size="sm" leadingIcon={<Columns3 size={14} />} onClick={() => setMenuFor(menuFor ? null : '__list__')}>
              {tr('panel.table.columns')}
            </Button>
            {menuFor === '__list__' && (
              <div id="columnsMenu" className="menu">
                {table?.columns.map((column) => (
                  <div key={column.key} className="menu-row" data-column={column.key}>
                    <CheckBox
                      active={!(state.columnsHidden[table.slug] ?? []).includes(column.key)}
                      size="sm"
                      onToggle={() => {
                        const hidden = state.columnsHidden[table.slug] ?? [];
                        const next = hidden.filter((key) => key !== column.key);
                        if (!hidden.includes(column.key)) next.push(column.key);
                        onColumns(next);
                      }}
                    >
                      {column.label}
                    </CheckBox>
                  </div>
                ))}
              </div>
            )}
          </div>
          <Button
            id="refreshBtn"
            variant="ghost"
            size="sm"
            icon={<RefreshCw size={15} />}
            aria-label={tr('panel.table.refresh')}
            onClick={() => {
              if (store.table) void openTable(store.table.slug);
            }}
          />
        </div>
      </div>
      <div id="tableScroll" className="table-scroll">
        <table id="recordsTable" className="records">
          <thead>
            <tr id="recordsHead">
              <th className="id-col">id</th>
              {columns.map((column) => (
                <th key={column.key} data-column={column.key} className={state.sort.some((item) => item.key === column.key) ? 'is-sorted' : ''}>
                  <span className="th-inner">
                    <button type="button" className="th-label" onClick={() => toggleSort(state, column.key)}>
                      {column.label}
                      {sortMark(state, column.key)}
                    </button>
                    <button
                      type="button"
                      className="th-menu-btn"
                      aria-label={`${column.label} · ${t()('panel.column.type')}`}
                      onClick={() => setMenuFor(menuFor === column.key ? null : column.key)}
                    >
                      ⋯
                    </button>
                  </span>
                  {menuFor === column.key && <ColumnHeaderMenu column={column} onClose={() => setMenuFor(null)} />}
                </th>
              ))}
              <th className="add-col">
                <div className="add-col-wrap">
                  <Button id="addColumnBtn" variant="ghost" size="sm" icon={<Plus size={14} />} aria-label={t()('panel.column.add')} onClick={() => setAdding((value) => !value)} />
                  {adding && <AddColumnPopover onClose={() => setAdding(false)} />}
                </div>
              </th>
            </tr>
          </thead>
          <tbody id="recordsBody">
            {rows.map((record, rowIndex) => (
              <tr key={record.id} data-id={record.id}>
                <td className="cell-id id-col">
                  <button type="button" className="id-open" title={t()('panel.record.openDetail')} onClick={() => void openRecord(record.id)}>
                    {record.id}
                  </button>
                </td>
                {columns.map((column, columnIndex) => (
                  <Cell
                    key={column.key}
                    rowIndex={rowIndex}
                    columnIndex={columnIndex}
                    column={column}
                    value={record.fields[column.key]}
                    recordId={record.id}
                    dirty={false}
                  />
                ))}
                <td className="add-col" />
              </tr>
            ))}
            <tr id="newRecordRow" className="new-row">
              <td className="cell-id id-col new-row-label">{t()('panel.record.newRow')}</td>
              {columns.map((column, columnIndex) => (
                <Cell
                  key={`new-${column.key}`}
                  rowIndex={rows.length}
                  columnIndex={columnIndex}
                  column={column}
                  value=""
                  recordId={undefined}
                  dirty={false}
                />
              ))}
              <td className="add-col" />
            </tr>
          </tbody>
        </table>
        {state.records.length === 0 && <p id="tableEmpty" className="table-empty">{tr('panel.table.empty')}</p>}
        {needle && rows.length === 0 && state.records.length > 0 && <p className="table-empty">{tr('panel.table.emptyFiltered')}</p>}
      </div>
    </section>
  );
}

function sortMark(state: Store, key: string): string {
  const current = state.sort.find((item) => item.key === key);
  if (!current) return '';
  return current.dir === 'desc' ? ' ↓' : ' ↑';
}

function toggleSort(state: Store, key: string): void {
  const current = state.sort.find((item) => item.key === key);
  if (!current) set({ sort: [{ key, dir: 'asc' }] });
  else if (current.dir === 'asc') set({ sort: [{ key, dir: 'desc' }] });
  else set({ sort: [] });
  void reloadRows();
}

function Field({
  column,
  value,
  onChange,
  readOnlyId,
}: {
  column: EffectiveColumn;
  value: string | boolean;
  onChange: (next: string | boolean) => void;
  readOnlyId?: boolean;
}): JSX.Element {
  const label = column.label || column.key;
  if (column.type === 'bool') {
    return (
      <div className="field" data-key={column.key}>
        <span className="field-label">{label}</span>
        <CheckBox active={value === true} onToggle={() => onChange(value !== true)} size="sm">
          {value === true ? 'true' : 'false'}
        </CheckBox>
      </div>
    );
  }
  if (column.type === 'select') {
    const options = (column.options ?? []).map((option) => ({ value: option, label: option }));
    if (value && !options.some((option) => option.value === value)) options.push({ value: String(value), label: String(value) });
    options.unshift({ value: '', label: '—' });
    return (
      <div className="field" data-key={column.key}>
        <span className="field-label">{label}</span>
        <InlineSelect value={String(value)} options={options} onChange={(next) => onChange(String(next))} />
      </div>
    );
  }
  return (
    <div className="field" data-key={column.key}>
      <label className="field-label" htmlFor={`field-${column.key}`}>
        {label}
        {column.key !== label && <span className="field-key">{column.key}</span>}
      </label>
      <Input
        id={`field-${column.key}`}
        value={String(value)}
        readOnly={readOnlyId}
        placeholder={column.type === 'date' ? 'YYYY-MM-DD' : ''}
        onChange={(event) => onChange(event.target.value)}
        size="sm"
        mono={column.type === 'url'}
      />
    </div>
  );
}

function ConflictBanner({ state }: { state: Store }): JSX.Element {
  const tr = t();
  const [diff, setDiff] = useState<string | null>(null);
  const conflict = state.conflict;
  if (!conflict) return <></>;
  return (
    <div id="conflictBanner" className="conflict">
      <div className="conflict-text">
        <b>{tr('panel.conflict.title')}</b>
        <p>{tr('panel.conflict.body')}</p>
      </div>
      <div className="conflict-actions">
        <Button
          id="conflictDiff"
          variant="ghost"
          size="sm"
          onClick={() => {
            if (diff !== null) {
              setDiff(null);
              return;
            }
            const before = store.record?.body ?? '';
            const lines: string[] = [];
            const left = before.split('\n');
            const right = conflict.body.split('\n');
            for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
              if ((left[i] ?? '') === (right[i] ?? '')) continue;
              if (left[i] !== undefined) lines.push(`- ${left[i]}`);
              if (right[i] !== undefined) lines.push(`+ ${right[i]}`);
            }
            setDiff(lines.join('\n') || '(no line-level difference)');
          }}
        >
          {tr('panel.conflict.diff')}
        </Button>
        <Button
          id="conflictTheirs"
          variant="secondary"
          size="sm"
          onClick={() => {
            set({
              record: store.record ? { ...store.record, ...conflict, id: store.record.id, mtimeMs: store.record.mtimeMs } : store.record,
              draft: hydrateDraft({
                id: store.record?.id ?? '',
                rev: conflict.rev,
                mtimeMs: store.record?.mtimeMs ?? Date.now(),
                fields: conflict.fields,
                body: conflict.body,
                inline: conflict.inline,
              }),
              draftBody: conflict.body,
              dirty: false,
              conflict: null,
            });
          }}
        >
          {tr('panel.conflict.theirs')}
        </Button>
        <Button id="conflictMine" variant="primary" size="sm" onClick={() => void saveRecord(conflict.rev)}>
          {tr('panel.conflict.mine')}
        </Button>
        <Button id="conflictDismiss" variant="ghost" size="sm" onClick={() => set({ conflict: null })} aria-label={tr('panel.conflict.dismiss')}>
          ✕
        </Button>
      </div>
      {diff !== null && (
        <pre id="conflictDiffView" className="conflict-diff">
          {diff}
        </pre>
      )}
    </div>
  );
}

function RecordView({ state }: { state: Store }): JSX.Element {
  const tr = t();
  const table = state.table;
  const record = state.record;
  const isNew = !record;
  const fields: EffectiveColumn[] = table ? [...table.columns] : [];
  const extraKeys = Object.keys(state.draft).filter((key) => key !== '__id' && !fields.some((column) => column.key === key));

  return (
    <section id="recordView" className="view record-view" hidden={state.view !== 'record'}>
      <div className="record-head">
        <Button id="recordBack" variant="ghost" size="sm" icon={<ArrowLeft size={15} />} onClick={backToTable} aria-label={tr('panel.back')} />
        <div className="record-title">
          <h2 id="recordTitle">{isNew ? tr('panel.record.newTitle') : String(record?.fields.title ?? record?.fields.name ?? record?.id ?? '')}</h2>
          <p id="recordMeta" className="record-meta">
            {isNew ? table?.name ?? '' : `${record?.id} · ${tr('panel.record.updated')} ${formatDate(record?.mtimeMs)}`}
          </p>
        </div>
        <div className="record-actions">
          <Button id="recordDelete" variant="ghost" size="sm" hidden={isNew} onClick={() => void requestDelete()}>
            {tr('panel.record.delete')}
          </Button>
          <Button id="recordSave" variant="primary" size="sm" onClick={() => void saveRecord()}>
            {tr('panel.record.save')}
          </Button>
        </div>
      </div>

      <ConflictBanner state={state} />

      <form id="recordForm" className="record-form" onSubmit={(event) => event.preventDefault()}>
        {isNew && (
          <div className="field" data-key="__id">
            <label className="field-label" htmlFor="field-__id">
              {tr('panel.record.id')}
            </label>
            <Input
              id="field-__id"
              value={String(state.draft.__id ?? '')}
              placeholder="my-record"
              onChange={(event) => set({ draft: { ...state.draft, __id: event.target.value }, dirty: true })}
              size="sm"
            />
            <span className="field-hint">{tr('panel.record.idHint')}</span>
          </div>
        )}
        {fields.map((column) => (
          <Field
            key={column.key}
            column={column}
            value={state.draft[column.key] ?? ''}
            onChange={(next) => set({ draft: { ...state.draft, [column.key]: next }, dirty: true })}
          />
        ))}
        {extraKeys.map((key) => (
          <div className="field" data-key={key} key={key}>
            <label className="field-label" htmlFor={`field-${key}`}>{key}</label>
            <Input
              id={`field-${key}`}
              value={String(state.draft[key] ?? '')}
              onChange={(event) => set({ draft: { ...state.draft, [key]: event.target.value }, dirty: true })}
              size="sm"
            />
          </div>
        ))}
      </form>

      <section className="record-section">
        <h3 className="record-section-title">{tr('panel.record.body')}</h3>
        <TextArea
          id="bodyEditor"
          className="body-editor"
          value={state.draftBody}
          placeholder={tr('panel.record.bodyPlaceholder')}
          onChange={(event) => set({ draftBody: event.target.value, dirty: true })}
        />
      </section>

      <section className="record-section" id="inlineSection">
        <h3 className="record-section-title">{tr('panel.record.inline')}</h3>
        <div id="inlineList" className="inline-list">
          {(record?.inline ?? []).length === 0 ? (
            <p className="inline-empty">{tr('panel.record.inlineEmpty')}</p>
          ) : (
            (record?.inline ?? []).map((field) => (
              <div key={`${field.key}-${field.line}`} className="inline-row">
                <span className="inline-key">{field.key}</span>
                <span className="inline-value">{field.value || '—'}</span>
                <span className="inline-line">L{field.line}</span>
              </div>
            ))
          )}
        </div>
      </section>
    </section>
  );
}

function requestDelete(): void {
  set({
    modal: {
      title: t()('panel.dialog.confirmDelete'),
      body: t()('panel.record.deleteHint'),
      submitLabel: t()('panel.record.delete'),
      danger: true,
      onSubmit: async () => {
        await deleteRecordNow();
        closeModal();
      },
    },
  });
}

function ModalHost({ state }: { state: Store }): JSX.Element {
  const tr = t();
  const dialog = useRef<HTMLDialogElement | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const spec = state.modal;

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (spec && !node.open) {
      const initial: Record<string, string> = {};
      for (const field of spec.fields ?? []) initial[field.key] = field.value ?? '';
      setValues(initial);
      node.showModal();
    } else if (!spec && node.open) {
      node.close();
    }
  }, [spec]);

  return (
    <dialog id="modal" ref={dialog} className="modal">
      {!spec ? null : (
      <form
        method="dialog"
        id="modalForm"
        onSubmit={(event) => {
          event.preventDefault();
          void spec.onSubmit(values);
        }}
      >
        <h2 id="modalTitle" className="modal-title">{spec.title}</h2>
        {spec.body && <p id="modalBody" className="modal-body">{spec.body}</p>}
        <div id="modalFields" className="modal-fields">
          {(spec.fields ?? []).map((field) => (
            <div key={field.key} className="modal-field">
              <label htmlFor={`modal-${field.key}`}>{field.label}</label>
              {field.type === 'textarea' ? (
                <TextArea
                  id={`modal-${field.key}`}
                  value={values[field.key] ?? ''}
                  onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}
                />
              ) : field.type === 'select' ? (
                <InlineSelect
                  value={values[field.key] ?? ''}
                  options={field.options ?? []}
                  onChange={(next) => setValues({ ...values, [field.key]: String(next) })}
                />
              ) : (
                <Input
                  id={`modal-${field.key}`}
                  value={values[field.key] ?? ''}
                  placeholder={field.placeholder ?? ''}
                  onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}
                />
              )}
            </div>
          ))}
        </div>
        <div className="modal-actions">
          <Button
            id="modalCancel"
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              closeModal();
            }}
          >
            {spec.cancelLabel ?? tr('panel.dialog.cancel')}
          </Button>
          <Button id="modalSubmit" type="submit" variant={spec.danger ? 'danger' : 'primary'} size="sm">
            {spec.submitLabel}
          </Button>
        </div>
      </form>
      )}
    </dialog>
  );
}

function App(): JSX.Element {
  const state = useStore();
  useEffect(() => {
    syncToolbar(state.view);
  }, [state.view]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && store.view === 'record') {
        event.preventDefault();
        void saveRecord();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const tr = t();

  return (
    <div id="app" className="app" data-view={state.view}>
      <header id="appHeader" className="app-header" hidden={!state.appView}>
        <div className="app-brand">
          <span className="app-brand-icon" aria-hidden="true">
            <Table2 size={18} />
          </span>
          <div className="app-brand-text">
            <h1 id="appTitle">{tr('panel.appTitle')}</h1>
            <p id="appTagline">{tr('panel.home.tagline')}</p>
          </div>
        </div>
        <div className="app-root">
          <span className="app-root-label">{tr('panel.home.root')}</span>
          <code id="rootPath" className="app-root-path" title={state.tablesRoot}>{state.tablesRoot}</code>
          <Button id="changeRoot" variant="ghost" size="sm" onClick={openRootDialog}>
            {tr('panel.home.changeRoot')}
          </Button>
        </div>
      </header>

      <HomeView state={state} />
      <TableView
        state={state}
        onColumns={(hidden) => {
          if (!state.table) return;
          const next = { ...state.columnsHidden, [state.table.slug]: hidden };
          set({ columnsHidden: next });
          try {
            localStorage.setItem(`dataview.columns.${state.table.slug}`, JSON.stringify(hidden));
          } catch {
            // Private mode: column choices simply do not persist.
          }
        }}
      />
      <RecordView state={state} />
      <ModalHost state={state} />

      <div id="toast" className="toast" hidden={!state.toast}>
        {state.toast?.text ?? ''}
      </div>
    </div>
  );
}

const container = document.getElementById('root');
if (container) {
  const locale = resolveLocale(navigator.language);
  set({ locale: locale === 'zh' ? 'zh-CN' : 'en-US' });
  createRoot(container).render(<App />);
}
