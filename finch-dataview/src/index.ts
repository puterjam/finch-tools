/**
 * finch-dataview — Markdown notes as a database.
 *
 * One record per `.md` file, frontmatter as typed fields, and a single
 * `dataview` tool whose `action` decides what happens. The panel and the AI
 * share the same query DSL (`./query.ts`) and the same file layer
 * (`./store.ts`), so a view the user saves in the panel is exactly what the AI
 * queries later.
 *
 * Reads and writes are plain Markdown: no sidecar database, no lock file. The
 * index under `ctx.storagePath` is a cache and can be deleted at any time.
 */

import type * as finch from 'finch';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { parseCsv, readCsvTable, stringifyCsv } from './csv.js';
import { translator } from './strings.js';
import { parseFrontmatter, stringifyFrontmatter, type YamlMap, type YamlValue } from './frontmatter.js';
import { parseInlineFields } from './inline-fields.js';
import { applyQuery, QueryError, type FilterSpec, type Row, type SortSpec } from './query.js';
import {
  COLUMN_TYPES,
  ConflictError,
  clearFieldValues,
  columnsForNewFields,
  contentRev,
  createIndex,
  defaultTablesRoot,
  deleteRecord,
  ensureDir,
  expandPath,
  listTables,
  listTrash,
  loadCache,
  normalizeColumn,
  normalizeView,
  resolveColumns,
  pathExists,
  readRecord,
  readTable,
  recordPath,
  saveCache,
  scanTable,
  slugify,
  tableDir,
  TITLE_KEY,
  TITLE_LABEL,
  toRow,
  uniqueSlug,
  upsertRecord,
  withTableLock,
  writeTable,
  type ColumnDef,
  type ColumnType,
  type EffectiveColumn,
  type IndexState,
  type RecordDetail,
  type RecordEntry,
  type TableListing,
  type TableMeta,
  type ViewDef,
} from './store.js';

// ── Shared state ──────────────────────────────────────────────────────────

interface RuntimeState {
  index: IndexState | null;
  /** Per-file cache from disk, keyed by table slug. */
  cacheTables: Record<string, Record<string, { mtimeMs: number; size: number; rev: string; fields: YamlMap }>> | null;
  cacheRoot: string | null;
}

const state: RuntimeState = { index: null, cacheTables: null, cacheRoot: null };

const KEY_TABLES_ROOT = 'tablesRoot';
const MAX_QUERY_ROWS = 500;

/**
 * UI copy for host-rendered surfaces (settings menu, modal dialogs, toasts).
 * Read from the bundled catalog, not `ctx.i18n`: that surface only resolves
 * fields the manifest declares, so a custom key silently comes back as the
 * key itself.
 */
function tr(ctx: finch.MiniToolContext, key: string, fallback: string, vars?: Record<string, string | number>): string {
  const message = translator(ctx.i18n.locale)(key, vars);
  return message === key ? fallback : message;
}

// ── Tables root & index ───────────────────────────────────────────────────

export async function resolveTablesRoot(ctx: finch.MiniToolContext): Promise<string> {
  const stored = await ctx.storage.get<string>(KEY_TABLES_ROOT);
  const fromSettings = ctx.settings.get<string>('tablesRoot');
  const candidate = (stored ?? fromSettings ?? '').trim();
  const root = candidate ? expandPath(candidate) : defaultTablesRoot(ctx.storagePath);
  await ensureDir(root);
  return root;
}

async function getIndex(ctx: finch.MiniToolContext): Promise<IndexState> {
  const root = await resolveTablesRoot(ctx);
  if (state.index && state.index.tablesRoot === root) return state.index;
  const cached = await loadCache(ctx.storagePath);
  state.index = createIndex(root);
  state.cacheTables = cached && cached.root === root ? cached.tables : null;
  state.cacheRoot = cached?.root ?? null;
  return state.index;
}

async function persistIndex(ctx: finch.MiniToolContext): Promise<void> {
  if (!state.index) return;
  try {
    await saveCache(ctx.storagePath, state.index);
  } catch (err) {
    ctx.logger.warn(`Could not persist the dataview index cache: ${String(err)}`);
  }
}

interface ScanOutcome {
  meta: TableMeta;
  records: Map<string, RecordEntry>;
  tookMs: number;
  parsed: number;
  reused: number;
}

async function scanTableNow(ctx: finch.MiniToolContext, table: string, force = false): Promise<ScanOutcome> {
  const index = await getIndex(ctx);
  const meta = await readTable(index.tablesRoot, table);
  const known = index.tables.get(table);
  if (known && !force) {
    return { meta, records: known, tookMs: 0, parsed: 0, reused: known.size };
  }
  const cached = state.cacheTables?.[table];
  const scan = await scanTable(index.tablesRoot, table, cached);
  index.tables.set(table, scan.records);
  index.lastScan = { tookMs: scan.tookMs, parsed: scan.parsed, reused: scan.reused, tables: index.tables.size };
  await persistIndex(ctx);
  return { meta, records: scan.records, tookMs: scan.tookMs, parsed: scan.parsed, reused: scan.reused };
}

function invalidateTable(table: string): void {
  state.index?.tables.delete(table);
}

async function allTableListings(ctx: finch.MiniToolContext): Promise<TableListing[]> {
  const index = await getIndex(ctx);
  return listTables(index.tablesRoot, state.cacheTables ?? {});
}

function rowsFor(records: Map<string, RecordEntry>, query: Parameters<typeof applyQuery>[1]): Row[] {
  const rows = [...records.values()].map(toRow);
  return applyQuery(rows, query).rows;
}

// ── Formatting ────────────────────────────────────────────────────────────

function text(message: string, isError = false): finch.ToolResult {
  return { content: [{ type: 'text', text: message }], isError };
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map((item) => formatValue(item)).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function markdownTable(columns: string[], rows: readonly Row[]): string {
  const escape = (value: unknown) => formatValue(value).replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const header = `| ${['id', ...columns.filter((key) => key !== 'id')].join(' | ')} |`;
  const divider = `| ${['id', ...columns.filter((key) => key !== 'id')].map(() => '---').join(' | ')} |`;
  const body = rows.map((row) => `| ${['id', ...columns.filter((key) => key !== 'id')].map((key) => escape(row[key])).join(' | ')} |`);
  return [header, divider, ...body].join('\n');
}

function columnLabel(column: ColumnDef): string {
  return column.label ?? column.key;
}

function coerceCsvValue(raw: string, column: ColumnDef | undefined): YamlValue {
  const value = raw.trim();
  if (!value) return null;
  if (!column) return value;
  switch (column.type) {
    case 'number': {
      const num = Number(value.replace(/,/g, ''));
      return Number.isFinite(num) ? num : value;
    }
    case 'bool': {
      const lowered = value.toLowerCase();
      if (['true', 'yes', '1', '是'].includes(lowered)) return true;
      if (['false', 'no', '0', '否'].includes(lowered)) return false;
      return value;
    }
    default:
      return value;
  }
}

/**
 * Every record write goes through here so that "fields come from the data"
 * holds on both surfaces: after the file is written, any field the table never
 * declared becomes a column, with its type frozen from the first value.
 */
async function persistRecord(
  ctx: finch.MiniToolContext,
  table: string,
  id: string | undefined,
  input: { fields?: YamlMap; body?: string; fill?: boolean },
  options: { expectedRev?: string } = {},
): Promise<{ result: Awaited<ReturnType<typeof upsertRecord>>; added: ColumnDef[] }> {
  const index = await getIndex(ctx);
  // Read meta → write record → merge discovered columns → write meta must be
  // one step per table. AI calls tools in parallel; without this, two writes
  // start from the same column snapshot and the last one drops the other's
  // new column.
  return withTableLock(`${index.tablesRoot}::${table}`, async () => {
    const meta = await readTable(index.tablesRoot, table);
    const result = await upsertRecord(index.tablesRoot, table, meta, id, input, options);
    const added = columnsForNewFields(meta, result.fields);
    if (added.length) {
      try {
        await writeTable(index.tablesRoot, { ...meta, columns: [...meta.columns, ...added] });
      } catch (err) {
        // The record is already on disk. Saying only "ENOENT" made the caller
        // think nothing was written, so spell out the half-finished state.
        throw new Error(
          `Record "${result.id}" was written to "${table}", but registering new column(s) ` +
            `${added.map((column) => column.key).join(', ')} failed: ${err instanceof Error ? err.message : String(err)}. ` +
            'The record is on disk; run action=scan before relying on the column list.',
        );
      }
    }
    invalidateTable(table);
    return { result, added };
  });
}

// ── Panel registry ────────────────────────────────────────────────────────

const livePanels = new Set<finch.AppPanel>();
const boundPanels = new WeakSet<finch.AppPanel>();

interface PanelEnv {
  view: string;
  sessionId: string;
  spaceId: string;
  spaceName: string;
  locale: string;
}

function panelEnv(ctx: finch.MiniToolContext, panel: finch.AppPanel): PanelEnv {
  return {
    view: panel.view ?? 'session',
    sessionId: panel.sessionId ?? '',
    spaceId: panel.spaceId ?? '',
    spaceName: panel.spaceName ?? '',
    locale: ctx.i18n.locale,
  };
}

async function buildInitPayload(ctx: finch.MiniToolContext, panel: finch.AppPanel) {
  const root = await resolveTablesRoot(ctx);
  const tables = await allTableListings(ctx);
  return {
    type: 'init',
    tablesRoot: root,
    tables,
    env: panelEnv(ctx, panel),
    index: state.index?.lastScan ?? null,
  };
}

interface TableQueryOptions {
  view?: string;
  filter?: FilterSpec;
  sort?: SortSpec[];
  group?: string;
}

async function buildTablePayload(
  ctx: finch.MiniToolContext,
  table: string,
  force = false,
  options: TableQueryOptions = {},
) {
  const outcome = await scanTableNow(ctx, table, force);
  const view = options.view ? outcome.meta.views.find((item) => item.id === options.view) : undefined;
  const rows = applyQuery([...outcome.records.values()].map(toRow), {
    filter: options.filter ?? view?.filter,
    sort: options.sort?.length ? options.sort : view?.sort,
    group: options.group ?? view?.group,
  }).rows;
  const byId = new Map([...outcome.records.values()].map((entry) => [entry.id, entry]));
  const records = rows
    .map((row) => byId.get(row.id))
    .filter((entry): entry is RecordEntry => Boolean(entry))
    .map((entry) => ({ id: entry.id, rev: entry.rev, mtimeMs: entry.mtimeMs, fields: entry.fields }));
  return {
    type: 'table',
    table: {
      slug: outcome.meta.slug,
      name: outcome.meta.name,
      description: outcome.meta.description,
      // Declared columns plus every key the records actually use, typed.
      columns: resolveColumns(outcome.meta, outcome.records.values()),
      views: outcome.meta.views,
      dir: outcome.meta.dir,
    },
    records,
    scan: { tookMs: outcome.tookMs, parsed: outcome.parsed, reused: outcome.reused },
  };
}

async function buildRecordPayload(ctx: finch.MiniToolContext, table: string, id: string) {
  const record = await readRecord((await getIndex(ctx)).tablesRoot, table, id);
  return {
    type: 'record',
    table,
    record: {
      id: record.id,
      rev: record.rev,
      fields: record.fields,
      body: record.body,
      inline: record.inline,
      mtimeMs: record.mtimeMs,
    },
  };
}

async function broadcast(ctx: finch.MiniToolContext, message: unknown, except?: finch.AppPanel): Promise<void> {
  for (const panel of livePanels) {
    if (panel === except) continue;
    try {
      await panel.postMessage(message);
    } catch (err) {
      ctx.logger.warn(`Failed to push a dataview update to panel ${panel.id}: ${String(err)}`);
    }
  }
}

async function notifyChanged(
  ctx: finch.MiniToolContext,
  payload: { table: string; record?: string; rev?: string; origin: 'ai' | 'panel'; kind?: 'record' | 'table' | 'tables' },
  except?: finch.AppPanel,
): Promise<void> {
  await broadcast(ctx, { type: 'event', event: payload.kind ?? 'record', ...payload }, except);
}

// ── Panel messages ────────────────────────────────────────────────────────

interface PanelRequest {
  type: string;
  requestId?: string;
  table?: string;
  record?: string;
  rev?: string;
  fields?: YamlMap;
  body?: string;
  meta?: { name?: string; description?: string; columns?: unknown[]; views?: unknown[] };
  name?: string;
  description?: string;
  key?: string;
  label?: string;
  columnType?: string | null;
  hidden?: boolean;
  field?: string;
  value?: unknown;
  columns?: unknown[];
  csv?: string;
  root?: string;
  id?: string;
  [key: string]: unknown;
}

async function handleRequest(ctx: finch.MiniToolContext, panel: finch.AppPanel, msg: PanelRequest): Promise<unknown> {
  switch (msg.type) {
    case 'requestInit':
      return buildInitPayload(ctx, panel);

    case 'requestTables': {
      const tables = await allTableListings(ctx);
      return { type: 'tables', tables, tablesRoot: await resolveTablesRoot(ctx) };
    }

    case 'requestTable':
      return buildTablePayload(ctx, requireString(msg.table, 'table'), Boolean(msg.force), {
        view: typeof msg.view === 'string' && msg.view ? msg.view : undefined,
        filter: msg.filter as FilterSpec | undefined,
        sort: Array.isArray(msg.sort) ? (msg.sort as SortSpec[]) : undefined,
        group: typeof msg.group === 'string' && msg.group ? msg.group : undefined,
      });

    case 'requestRecord':
      return buildRecordPayload(ctx, requireString(msg.table, 'table'), requireString(msg.record, 'record'));

    case 'saveRecord': {
      const table = requireString(msg.table, 'table');
      const id = requireString(msg.record, 'record');
      try {
        const { result, added } = await persistRecord(
          ctx,
          table,
          id,
          { fields: (msg.fields ?? {}) as YamlMap, body: typeof msg.body === 'string' ? msg.body : undefined },
          { expectedRev: typeof msg.rev === 'string' && msg.rev ? msg.rev : undefined },
        );
        await notifyChanged(ctx, { table, record: result.id, rev: result.rev, origin: 'panel' }, panel);
        if (added.length) await notifyChanged(ctx, { table, kind: 'table', origin: 'panel' }, panel);
        return { type: 'saved', table, record: result.id, rev: result.rev, columns: added.map((column) => column.key) };
      } catch (err) {
        if (err instanceof ConflictError) {
          return {
            type: 'conflict',
            table,
            record: id,
            current: {
              id: err.current.id,
              rev: err.current.rev,
              fields: err.current.fields,
              body: err.current.body,
              inline: err.current.inline,
            },
          };
        }
        throw err;
      }
    }

    case 'createRecord': {
      const table = requireString(msg.table, 'table');
      const fields = (msg.fields ?? {}) as YamlMap;
      const writable = Object.values(fields).filter((value) => value !== undefined && value !== null).length;
      if (writable === 0 && typeof msg.body !== 'string') {
        throw new Error('Add at least one field before saving — an empty record would just be an empty file.');
      }
      const { result, added } = await persistRecord(ctx, table, typeof msg.id === 'string' && msg.id ? msg.id : undefined, {
        fields,
        body: typeof msg.body === 'string' ? msg.body : undefined,
      });
      await notifyChanged(ctx, { table, record: result.id, rev: result.rev, origin: 'panel' }, panel);
      if (added.length) await notifyChanged(ctx, { table, kind: 'table', origin: 'panel' }, panel);
      return { type: 'created', table, record: result.id, rev: result.rev, columns: added.map((column) => column.key) };
    }

    // One cell at a time — the grid writes continuously, so it must not go
    // through a whole-record save on every keystroke.
    case 'saveCell': {
      const table = requireString(msg.table, 'table');
      const field = requireString(msg.field, 'field');
      const raw = msg.value;
      const value: YamlValue =
        raw === null || raw === undefined || raw === '' ? null : typeof raw === 'boolean' || typeof raw === 'number' ? raw : String(raw);
      const { result, added } = await persistRecord(ctx, table, typeof msg.record === 'string' && msg.record ? msg.record : undefined, {
        fields: { [field]: value } as YamlMap,
      });
      await notifyChanged(ctx, { table, record: result.id, rev: result.rev, origin: 'panel' }, panel);
      if (added.length) await notifyChanged(ctx, { table, kind: 'table', origin: 'panel' }, panel);
      return { type: 'cellSaved', table, record: result.id, rev: result.rev, columns: added.map((column) => column.key) };
    }

    case 'addColumn': {
      const table = requireString(msg.table, 'table');
      const key = requireString(msg.key, 'key').trim();
      const index = await getIndex(ctx);
      const column = await withTableLock(`${index.tablesRoot}::${table}`, async () => {
        const meta = await readTable(index.tablesRoot, table);
        if (meta.columns.some((item) => item.key === key)) {
          throw new Error(`Column "${key}" already exists.`);
        }
        const type = COLUMN_TYPES.includes(msg.columnType as ColumnType) ? (msg.columnType as ColumnType) : undefined;
        const next: ColumnDef = {
          key,
          label: typeof msg.label === 'string' && msg.label.trim() ? msg.label.trim() : key,
          ...(type ? { type } : {}),
        };
        await writeTable(index.tablesRoot, { ...meta, columns: [...meta.columns, next] });
        return next;
      });
      invalidateTable(table);
      await notifyChanged(ctx, { table, kind: 'table', origin: 'panel' }, panel);
      return { type: 'columnAdded', table, column };
    }

    case 'updateColumn': {
      const table = requireString(msg.table, 'table');
      const key = requireString(msg.key, 'key');
      const index = await getIndex(ctx);
      const next = await withTableLock(`${index.tablesRoot}::${table}`, async () => {
        const meta = await readTable(index.tablesRoot, table);
        const columns = meta.columns.length
          ? meta.columns
          : resolveColumns(meta, (await scanTableNow(ctx, table)).records.values()).map((column) => ({
            key: column.key,
            label: column.label,
            type: column.type,
          }));
        const position = columns.findIndex((column) => column.key === key);
        if (position === -1) throw new Error(`Column "${key}" not found.`);
        const current = columns[position] as ColumnDef;
        const updated: ColumnDef = { ...current };
        if (typeof msg.label === 'string' && msg.label.trim()) updated.label = msg.label.trim();
        if (msg.columnType === 'auto' || msg.columnType === null) delete updated.type;
        else if (COLUMN_TYPES.includes(msg.columnType as ColumnType)) updated.type = msg.columnType as ColumnType;
        if (msg.hidden === true) updated.hidden = true;
        else if (msg.hidden === false) delete updated.hidden;
        const merged = [...columns];
        merged[position] = updated;
        await writeTable(index.tablesRoot, { ...meta, columns: merged });
        return updated;
      });
      invalidateTable(table);
      await notifyChanged(ctx, { table, kind: 'table', origin: 'panel' }, panel);
      return { type: 'columnUpdated', table, column: next };
    }

    case 'deleteColumn': {
      const table = requireString(msg.table, 'table');
      const key = requireString(msg.key, 'key');
      if (key === TITLE_KEY) throw new Error('The 标题 column cannot be deleted.');
      const index = await getIndex(ctx);
      const cleared = await withTableLock(`${index.tablesRoot}::${table}`, async () => {
        const meta = await readTable(index.tablesRoot, table);
        await writeTable(index.tablesRoot, { ...meta, columns: meta.columns.filter((column) => column.key !== key) });
        return clearFieldValues(index.tablesRoot, table, [key]);
      });
      invalidateTable(table);
      await notifyChanged(ctx, { table, kind: 'table', origin: 'panel' }, panel);
      return { type: 'columnDeleted', table, key, cleared };
    }

    case 'deleteRecord': {
      const table = requireString(msg.table, 'table');
      const index = await getIndex(ctx);
      const trashed = await deleteRecord(index.tablesRoot, table, requireString(msg.record, 'record'));
      invalidateTable(table);
      await notifyChanged(ctx, { table, record: msg.record, origin: 'panel' }, panel);
      return { type: 'deleted', table, record: msg.record, trashPath: trashed };
    }

    case 'saveTable': {
      const table = requireString(msg.table, 'table');
      const index = await getIndex(ctx);
      await withTableLock(`${index.tablesRoot}::${table}`, async () => {
        const current = await readTable(index.tablesRoot, table);
        const meta = msg.meta ?? {};
        const columns = Array.isArray(meta.columns)
          ? meta.columns.map(normalizeColumn).filter((column): column is ColumnDef => column !== null)
          : current.columns;
        const views = Array.isArray(meta.views)
          ? meta.views.map(normalizeView).filter((view): view is ViewDef => view !== null)
          : current.views;
        const next: TableMeta = {
          ...current,
          name: typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : current.name,
          description: typeof meta.description === 'string' ? meta.description : current.description,
          columns,
          views,
        };
        await writeTable(index.tablesRoot, next);
      });
      invalidateTable(table);
      await notifyChanged(ctx, { table, kind: 'table', origin: 'panel' }, panel);
      return { type: 'tableSaved', table };
    }

    case 'createTable': {
      const name = requireString(msg.name, 'name');
      const root = await resolveTablesRoot(ctx);
      const index = await getIndex(ctx);
      // Two parallel creates of the same name must not pick the same directory.
      const slug = await withTableLock(`${root}::create::${slugify(name, 'table')}`, async () =>
        uniqueSlug(root, slugify(name, 'table'), ''),
      );
      const columns: ColumnDef[] = [{ key: TITLE_KEY, label: TITLE_LABEL, type: 'text' }];
      const meta: TableMeta = {
        slug,
        name,
        description: typeof msg.description === 'string' ? msg.description : '',
        columns,
        views: [],
        body: '',
        dir: tableDir(index.tablesRoot, slug),
      };
      await writeTable(index.tablesRoot, meta);
      invalidateTable(slug);
      await notifyChanged(ctx, { table: slug, kind: 'tables', origin: 'panel' }, panel);
      return { type: 'tableCreated', table: slug, name };
    }

    case 'exportCsv': {
      const table = requireString(msg.table, 'table');
      const index = await getIndex(ctx);
      const meta = await readTable(index.tablesRoot, table);
      const outcome = await scanTableNow(ctx, table);
      const rows = rowsFor(outcome.records, { filter: msg.filter as FilterSpec | undefined, sort: msg.sort as SortSpec[] | undefined });
      const columns = resolveColumns(meta, outcome.records.values()).map((column) => column.key);
      const header = ['id', ...columns.filter((key) => key !== 'id')];
      const body = rows.map((row) => header.map((key) => formatValue(row[key])));
      return { type: 'csv', table, csv: stringifyCsv([header, ...body]), count: rows.length };
    }

    case 'importCsv': {
      const table = requireString(msg.table, 'table');
      const index = await getIndex(ctx);
      const { header, rows } = readCsvTable(requireString(msg.csv, 'csv'));
      const idKey = header.find((key) => key === 'id') ?? header.find((key) => key === 'title' || key === 'name');
      const created: string[] = [];
      for (const row of rows) {
        const fields: YamlMap = {};
        const currentMeta = await readTable(index.tablesRoot, table);
        header.forEach((key, position) => {
          if (key === 'id') return;
          const column = currentMeta.columns.find((item) => item.key === key);
          const value = coerceCsvValue(row[position] ?? '', column);
          if (value !== null) fields[key] = value;
        });
        const id = idKey ? slugify(row[header.indexOf(idKey)] ?? '', '') : '';
        const { result } = await persistRecord(ctx, table, id || undefined, { fields });
        created.push(result.id);
      }
      invalidateTable(table);
      await notifyChanged(ctx, { table, kind: 'table', origin: 'panel' }, panel);
      return { type: 'imported', table, count: created.length, records: created };
    }

    case 'pickTablesRoot':
    case 'setTablesRoot': {
      if (msg.type === 'pickTablesRoot') {
        const picked = await ctx.ui.pickFile({
          title: tr(ctx, 'panel.dialog.root.browse', 'Pick a file inside the folder'),
          description: tr(
            ctx,
            'panel.dialog.root.browseHint',
            'Finch has no folder picker here yet — choose any file inside the folder and its parent folder becomes the tables root.',
          ),
          allowSpaceSwitch: panel.view === 'appView',
        });
        if (picked.action !== 'select' || picked.files.length === 0) return { type: 'cancelled' };
        const file = picked.files[0];
        const folder = file && file.isDir ? file.path : dirname((file as { path: string }).path);
        return applyTablesRoot(ctx, folder);
      }
      return applyTablesRoot(ctx, requireString(msg.root, 'root'));
    }

    case 'rescan': {
      const index = await getIndex(ctx);
      const table = typeof msg.table === 'string' && msg.table ? msg.table : '';
      if (table) {
        invalidateTable(table);
        const payload = await buildTablePayload(ctx, table, true);
        await notifyChanged(ctx, { table, kind: 'table', origin: 'panel' }, panel);
        return payload;
      }
      state.index = null;
      return buildInitPayload(ctx, panel);
    }

    default:
      throw new Error(`Unknown dataview panel request: ${msg.type}`);
  }
}

async function applyTablesRoot(ctx: finch.MiniToolContext, folder: string): Promise<unknown> {
  const target = expandPath(folder);
  if (!(await pathExists(target))) {
    throw new Error(`Folder not found: ${target}. Create it first, or paste an existing absolute path.`);
  }
  await ensureDir(target);
  await ctx.storage.set(KEY_TABLES_ROOT, target);
  state.index = null;
  state.cacheTables = null;
  await notifyChanged(ctx, { table: '', kind: 'tables', origin: 'panel' });
  return { type: 'rootChanged', tablesRoot: target };
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Missing "${field}".`);
  return value.trim();
}

async function handlePanelMessage(ctx: finch.MiniToolContext, panel: finch.AppPanel, raw: unknown): Promise<unknown> {
  const msg = raw as PanelRequest;
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return undefined;
  try {
    const data = await handleRequest(ctx, panel, msg);
    if (msg.requestId === undefined) {
      if (data) await panel.postMessage(data).catch(() => {});
      return undefined;
    }
    return { type: 'response', requestId: msg.requestId, ok: true, data };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (msg.requestId === undefined) {
      await panel.postMessage({ type: 'error', message }).catch(() => {});
      return undefined;
    }
    return { type: 'response', requestId: msg.requestId, ok: false, error: message };
  }
}

// ── Agent tool ────────────────────────────────────────────────────────────

const ACTION_DESCRIPTIONS: Record<string, string> = {
  status: 'Show tablesRoot, table count and index state.',
  list: 'List tables with record counts and column counts.',
  create: 'Create a table from a name alone. It starts with one 标题 column; do not design fields up front.',
  schema: 'Optional tweak: rename/retype/reorder columns, or delete one (its values are cleared, records stay).',
  query: 'Query records by a saved view (view) or an inline filter/sort/group DSL.',
  get: 'Read one record: frontmatter, body and inline Key:: Value fields.',
  upsert: 'Create or merge-update one record. Frontmatter is merged, never replaced wholesale; pass body to rewrite the prose.',
  delete: 'Move a record to <tablesRoot>/.trash/<table>/. Never deletes the file.',
  view_save: 'Save or update a named view (id, name, filter, sort, group, columns).',
  import_csv: 'Import CSV rows as records. The header row maps to column keys.',
  export_csv: 'Export the current view as CSV text (or write it to path).',
  scan: 'Rebuild the index after external edits (git pull, another editor).',
};

function registerTool(ctx: finch.MiniToolContext): finch.Disposable {
  return ctx.tools.register({
    name: 'dataview',
    title: 'Data Tables',
    description:
      'Markdown notes as a database: one record per .md file, frontmatter as typed fields.\n' +
      Object.entries(ACTION_DESCRIPTIONS)
        .map(([action, description]) => `  ${action.padEnd(10)} — ${description}`)
        .join('\n') +
      '\nData layout: one record per <tablesRoot>/<table>/<record>.md; the file name is the record id. Columns come from the records — a field used by any record is a column.\n' +
      '_table.md only carries overrides (column order / label / type / hidden) plus saved views; it is NOT a schema you have to write first.\n' +
      'Start from data: create with a name, then upsert records. A field that was never declared becomes a column automatically, typed from its first value and then fixed.\n' +
      'Upsert merges frontmatter instead of replacing it: pass only the fields you change, and use null to delete a field. Body is only rewritten when you pass body.\n' +
      'Inline `Key:: Value` fields in the body are read-only in this version — read them with action=get, do not try to edit them.\n' +
      'delete always moves the file to .trash; there is no permanent delete.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'list', 'create', 'schema', 'query', 'get', 'upsert', 'delete', 'view_save', 'import_csv', 'export_csv', 'scan'],
        },
        table: { type: 'string', description: 'Table id (its directory name).' },
        record: { type: 'string', description: 'Record id (file name without .md).' },
        name: { type: 'string', description: 'Table name for action=create.' },
        description: { type: 'string', description: 'Table description for action=create.' },
        columns: {
          type: 'array',
          description:
            'Only for action=schema (tweak a column: key, label, type, options) or action=query (projection: an array of field names). action=create does not need it — columns appear as records use fields.',
          items: { type: 'object' },
        },
        views: { type: 'array', description: 'View definitions: { id, name, filter, sort, group, columns }.', items: { type: 'object' } },
        view: { type: 'string', description: 'Saved view id for action=query.' },
        filter: {
          type: 'object',
          description:
            'Filter DSL: { field: value } is equality, { field: { op: value } } uses an operator. Operators: eq, ne, contains, gt, gte, lt, lte, in, empty. Multiple fields are ANDed.',
        },
        sort: { type: 'array', description: 'Sort: [{ "key": "updated", "dir": "desc" }].', items: { type: 'object' } },
        group: { type: 'string', description: 'Group results by this field.' },
        format: { type: 'string', enum: ['json', 'markdown'], description: 'Query output format. Default json.' },
        limit: { type: 'number', description: 'Max rows returned by query. Default 100.' },
        fields: { type: 'object', description: 'Frontmatter fields to merge (upsert) or set (create). null removes a field.' },
        remove: { type: 'array', description: 'Column keys to delete (action=schema). Their values are cleared from every record; the records themselves stay.', items: { type: 'string' } },
        fill: { type: 'boolean', description: 'For upsert: only fill fields that are currently empty instead of overwriting.', },
        body: { type: 'string', description: 'Record body in Markdown. Omit to keep the existing body.' },
        csv: { type: 'string', description: 'CSV text for import_csv.' },
        path: { type: 'string', description: 'Absolute .csv path for export_csv, or a .csv file for import_csv.' },
        tablesRoot: { type: 'string', description: 'Switch tablesRoot (absolute path) before running the action.' },
      },
      required: ['action'],
    },
    risk: 'medium',
    timeoutMs: 60000,
    async execute(input): Promise<finch.ToolResult> {
      const action = String(input.action ?? '');
      try {
        if (typeof input.tablesRoot === 'string' && input.tablesRoot.trim()) {
          await applyTablesRoot(ctx, input.tablesRoot);
        }
        return await runAction(ctx, action, input);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const hint = err instanceof QueryError ? ' Adjust the filter/sort and try again.' : '';
        return text(`${message}${hint}`, true);
      }
    },
  });
}

async function runAction(ctx: finch.MiniToolContext, action: string, input: Record<string, unknown>): Promise<finch.ToolResult> {
  const index = await getIndex(ctx);

  switch (action) {
    case 'status': {
      const tables = await allTableListings(ctx);
      const total = tables.reduce((sum, table) => sum + table.recordCount, 0);
      const scanned = state.index ? [...state.index.tables.keys()] : [];
      return text(
        [
          `tablesRoot: ${index.tablesRoot}`,
          `tables: ${tables.length}`,
          `records: ${total}`,
          `indexed tables: ${scanned.length ? scanned.join(', ') : '(none yet — the first query scans lazily)'}`,
          state.index?.lastScan
            ? `last scan: ${state.index.lastScan.tookMs.toFixed(1)} ms, parsed ${state.index.lastScan.parsed}, reused ${state.index.lastScan.reused}`
            : 'last scan: not run in this session',
        ].join('\n'),
      );
    }

    case 'list': {
      const tables = await allTableListings(ctx);
      if (tables.length === 0) {
        return text(`No tables in ${index.tablesRoot} yet. Create one with action=create (name + columns).`);
      }
      return text(
        tables
          .map((table) => {
            const updated = table.updatedAt ? new Date(table.updatedAt).toISOString().slice(0, 10) : 'never';
            return `- ${table.slug} — ${table.name} · ${table.recordCount} records · ${table.columnCount} columns · updated ${updated}`;
          })
          .join('\n'),
      );
    }

    case 'create': {
      const name = requireString(input.name, 'name');
      const slug = typeof input.table === 'string' && input.table.trim() ? slugify(input.table, 'table') : await uniqueSlug(index.tablesRoot, slugify(name, 'table'), '');
      if (await pathExists(join(index.tablesRoot, slug, '_table.md'))) {
        return text(`Table "${slug}" already exists. Use action=upsert to add records, or action=schema to tweak its columns.`, true);
      }
      // Name only. A new table starts with one 标题 column; every other column
      // appears when a record actually has that field.
      const given = (Array.isArray(input.columns) ? input.columns : []).map(normalizeColumn).filter((column): column is ColumnDef => column !== null);
      const columns: ColumnDef[] = given.length ? given : [{ key: TITLE_KEY, label: TITLE_LABEL, type: 'text' }];
      const views = (Array.isArray(input.views) ? input.views : []).map(normalizeView).filter((view): view is ViewDef => view !== null);
      const meta: TableMeta = {
        slug,
        name,
        description: typeof input.description === 'string' ? input.description : '',
        columns,
        views: views.length ? views : [{ id: 'all', name: 'All', sort: [{ key: 'updated', dir: 'desc' }] }],
        body: typeof input.body === 'string' ? input.body : '',
        dir: tableDir(index.tablesRoot, slug),
      };
      await writeTable(index.tablesRoot, meta);
      invalidateTable(slug);
      await notifyChanged(ctx, { table: slug, kind: 'tables', origin: 'ai' });
      return text(
        `Created table "${slug}" (${name}). Columns: ${columns.map((column) => `${column.key}:${column.type ?? 'auto'}`).join(', ')}.\n` +
          `Write records with action=upsert — fields you have not declared become columns automatically.`,
      );
    }

    case 'schema': {
      const table = requireString(input.table, 'table');
      const incoming = (Array.isArray(input.columns) ? input.columns : [])
        .map(normalizeColumn)
        .filter((column): column is ColumnDef => column !== null);
      const remove = Array.isArray(input.remove) ? input.remove.map((key) => String(key)) : [];
      if (incoming.length === 0 && remove.length === 0) {
        return text('Pass columns[] to add or update a column, or remove[] to delete one.', true);
      }
      const nextColumns = await withTableLock(`${index.tablesRoot}::${table}`, async () => {
        const current = await readTable(index.tablesRoot, table);
        const merged = [...current.columns];
        for (const [index0, column] of incoming.entries()) {
          const rawType = (Array.isArray(input.columns) ? input.columns[index0] : undefined) as { type?: unknown } | undefined;
          const position = merged.findIndex((item) => item.key === column.key);
          if (position >= 0) {
            const next = { ...merged[position], ...column } as ColumnDef;
            if (rawType?.type === 'auto') delete next.type;
            merged[position] = next;
          } else {
            merged.push(column);
          }
        }
        const kept = merged.filter((column) => !remove.includes(column.key));
        await writeTable(index.tablesRoot, { ...current, columns: kept });
        if (remove.length) await clearFieldValues(index.tablesRoot, table, remove);
        return kept;
      });
      invalidateTable(table);
      await notifyChanged(ctx, { table, kind: 'table', origin: 'ai' });
      return text(
        `Table "${table}" now has ${nextColumns.length} columns: ${nextColumns.map((column) => `${column.key}:${column.type}`).join(', ')}.` +
          (remove.length ? ` Removed: ${remove.join(', ')} (their values were cleared from records).` : ''),
      );
    }

    case 'query': {
      const table = requireString(input.table, 'table');
      const outcome = await scanTableNow(ctx, table);
      let query = {
        filter: input.filter as FilterSpec | undefined,
        sort: input.sort as SortSpec[] | undefined,
        group: typeof input.group === 'string' ? input.group : undefined,
        columns: Array.isArray(input.columns) ? (input.columns as string[]) : undefined,
      };
      if (typeof input.view === 'string' && input.view.trim()) {
        const view = outcome.meta.views.find((item) => item.id === input.view);
        if (!view) {
          return text(
            `No view "${input.view}" in table "${table}". Available views: ${outcome.meta.views.map((item) => item.id).join(', ') || '(none)'}.`,
            true,
          );
        }
        query = {
          filter: view.filter,
          sort: view.sort,
          group: view.group,
          columns: query.columns ?? view.columns,
        };
      }
      const result = applyQuery([...outcome.records.values()].map(toRow), query);
      const limit = Math.min(Math.max(Number(input.limit ?? 100) || 100, 1), MAX_QUERY_ROWS);
      const rows = result.rows.slice(0, limit);
      const columns = query.columns?.length
        ? query.columns
        : outcome.meta.columns.map((column) => column.key).filter((key) => key !== 'id');
      if (input.format === 'markdown') {
        return text(
          `${table}: ${result.rows.length} record(s)${result.rows.length > rows.length ? ` (showing ${rows.length})` : ''}\n\n${markdownTable(
            columns.length ? columns : inferColumns(rows),
            rows,
          )}`,
        );
      }
      return text(
        JSON.stringify(
          {
            table,
            view: typeof input.view === 'string' ? input.view : null,
            total: result.rows.length,
            returned: rows.length,
            columns: columns.length ? columns : inferColumns(rows),
            rows,
            ...(result.groups ? { groups: result.groups.map((group) => ({ key: group.key, count: group.rows.length })) } : {}),
          },
          null,
          0,
        ),
      );
    }

    case 'get': {
      const table = requireString(input.table, 'table');
      const id = requireString(input.record, 'record');
      const record = await readRecord(index.tablesRoot, table, id);
      return text(
        JSON.stringify(
          {
            table,
            id: record.id,
            rev: record.rev,
            path: recordPath(index.tablesRoot, table, id),
            frontmatter: record.fields,
            inline: record.inline.map((field) => ({ key: field.key, value: field.value, line: field.line })),
            body: record.body,
          },
          null,
          2,
        ),
      );
    }

    case 'upsert': {
      const table = requireString(input.table, 'table');
      // A non-string record id used to be ignored, which silently produced
      // "record.md" / "record-2.md" junk. Reject it instead of guessing.
      if (input.record !== undefined && (typeof input.record !== 'string' || !input.record.trim())) {
        throw new Error(
          '"record" must be a record id string (the file name without .md). Omit it to derive the id from title, or pass record: "my-record".',
        );
      }
      if (input.fields !== undefined && (typeof input.fields !== 'object' || input.fields === null || Array.isArray(input.fields))) {
        throw new Error('"fields" must be an object of { field: value }, e.g. { "status": "Published" }.');
      }
      const fields = (input.fields ?? {}) as YamlMap;
      const writable = Object.values(fields).filter((value) => value !== undefined).length;
      if (writable === 0 && typeof input.body !== 'string') {
        throw new Error('upsert needs at least one field in "fields" (or a body). Nothing was written.');
      }
      const id = typeof input.record === 'string' && input.record.trim() ? input.record.trim() : undefined;
      const { result, added } = await persistRecord(ctx, table, id, {
        fields,
        body: typeof input.body === 'string' ? input.body : undefined,
        fill: input.fill === true,
      });
      await notifyChanged(ctx, { table, record: result.id, rev: result.rev, origin: 'ai' });
      if (added.length) await notifyChanged(ctx, { table, kind: 'table', origin: 'ai' });
      return text(
        `${result.created ? 'Created' : 'Updated'} record "${result.id}" in "${table}".\npath: ${result.path}\nrev: ${result.rev}` +
          (added.length
            ? `\nnew columns: ${added.map((column) => `${column.key}:${column.type}`).join(', ')}`
            : ''),
      );
    }

    case 'delete': {
      const table = requireString(input.table, 'table');
      const id = requireString(input.record, 'record');
      const trashed = await deleteRecord(index.tablesRoot, table, id);
      invalidateTable(table);
      await notifyChanged(ctx, { table, record: id, origin: 'ai' });
      return text(`Moved record "${id}" from "${table}" to ${trashed}. Nothing was permanently deleted.`);
    }

    case 'view_save': {
      const table = requireString(input.table, 'table');
      const view = normalizeView({
        id: input.view ?? input.id,
        name: input.name ?? input.view ?? input.id,
        filter: input.filter,
        sort: input.sort,
        group: input.group,
        columns: input.columns,
      });
      if (!view) return text('view_save needs a view id, e.g. view="published".', true);
      await withTableLock(`${index.tablesRoot}::${table}`, async () => {
        const current = await readTable(index.tablesRoot, table);
        const views = [...current.views];
        const position = views.findIndex((item) => item.id === view.id);
        if (position >= 0) views[position] = view;
        else views.push(view);
        await writeTable(index.tablesRoot, { ...current, views });
      });
      invalidateTable(table);
      await notifyChanged(ctx, { table, kind: 'table', origin: 'ai' });
      return text(`Saved view "${view.id}" (${view.name}) in table "${table}". Query it with action=query, view="${view.id}".`);
    }

    case 'import_csv': {
      const table = requireString(input.table, 'table');
      let csvText = typeof input.csv === 'string' ? input.csv : '';
      if (!csvText && typeof input.path === 'string' && input.path) {
        csvText = await readFile(expandPath(input.path), 'utf-8');
      }
      if (!csvText.trim()) return text('Pass csv (CSV text) or path (absolute .csv file).', true);
      const meta = await readTable(index.tablesRoot, table);
      const { header, rows } = readCsvTable(csvText);
      const idKey = header.find((key) => key === 'id') ?? header.find((key) => key === 'title' || key === 'name');
      const created: string[] = [];
      for (const row of rows) {
        const fields: YamlMap = {};
        header.forEach((key, position) => {
          if (key === 'id') return;
          const column = meta.columns.find((item) => item.key === key);
          const value = coerceCsvValue(row[position] ?? '', column);
          if (value !== null) fields[key] = value;
        });
        const rawId = idKey ? row[header.indexOf(idKey)] : '';
        const result = await upsertRecord(index.tablesRoot, table, meta, rawId ? slugify(rawId, '') : undefined, { fields });
        created.push(result.id);
      }
      invalidateTable(table);
      await notifyChanged(ctx, { table, kind: 'table', origin: 'ai' });
      return text(`Imported ${created.length} record(s) into "${table}": ${created.join(', ')}.`);
    }

    case 'export_csv': {
      const table = requireString(input.table, 'table');
      const meta = await readTable(index.tablesRoot, table);
      const outcome = await scanTableNow(ctx, table);
      const rows = applyQuery([...outcome.records.values()].map(toRow), {
        filter: input.filter as FilterSpec | undefined,
        sort: input.sort as SortSpec[] | undefined,
      }).rows;
      const header = ['id', ...meta.columns.map((column) => column.key).filter((key) => key !== 'id')];
      const csv = stringifyCsv([header, ...rows.map((row) => header.map((key) => formatValue(row[key])))]);
      if (typeof input.path === 'string' && input.path.trim()) {
        const target = expandPath(input.path);
        await ensureDir(dirname(target));
        await writeFile(target, csv, 'utf-8');
        return text(`Exported ${rows.length} record(s) from "${table}" to ${target}.`);
      }
      return text(csv);
    }

    case 'scan': {
      const table = typeof input.table === 'string' && input.table.trim() ? input.table.trim() : '';
      if (table) {
        invalidateTable(table);
        const outcome = await scanTableNow(ctx, table, true);
        return text(
          `Scanned "${table}": ${outcome.records.size} record(s) in ${outcome.tookMs.toFixed(1)} ms (parsed ${outcome.parsed}, reused ${outcome.reused}).`,
        );
      }
      state.index = null;
      const rebuilt = await getIndex(ctx);
      const tables = await allTableListings(ctx);
      let records = 0;
      for (const entry of tables) {
        const outcome = await scanTableNow(ctx, entry.slug, true);
        records += outcome.records.size;
      }
      invalidateTable('');
      return text(`Rescanned ${tables.length} table(s) under ${rebuilt.tablesRoot}: ${records} record(s).`);
    }

    default:
      return text(`Unknown action "${action}". Supported: ${Object.keys(ACTION_DESCRIPTIONS).join(', ')}.`, true);
  }
}

function inferColumns(rows: readonly Row[]): string[] {
  const keys = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (key !== 'id' && key !== 'created') keys.add(key);
    }
  }
  return [...keys];
}

// ── Settings menu ─────────────────────────────────────────────────────────

function registerSettingsMenu(ctx: finch.MiniToolContext): finch.Disposable {
  let lastRoot = '';
  return ctx.settingsMenu.register({
    async getMenu() {
      const root = await resolveTablesRoot(ctx);
      lastRoot = root;
      return [
        {
          id: 'root-status',
          label: tr(ctx, 'menu.root', 'Tables folder'),
          description: root,
          iconName: 'folder-open',
          disabled: true,
        },
        { id: 'change-root', label: tr(ctx, 'menu.changeRoot', 'Change folder'), iconName: 'folder-cog' },
        { id: 'rescan', label: tr(ctx, 'menu.rescan', 'Rescan all tables'), iconName: 'refresh-cw' },
      ];
    },
    async execute(_context, itemId) {
      if (itemId === 'rescan') {
        state.index = null;
        const tables = await allTableListings(ctx);
        await notifyChanged(ctx, { table: '', kind: 'tables', origin: 'ai' });
        ctx.ui.notify(tr(ctx, 'menu.rescanned', 'Rescanned {count} table(s).', { count: String(tables.length) }), 'info');
        return;
      }
      if (itemId === 'change-root') {
        const result = await ctx.ui.showModalDialog({
          title: tr(ctx, 'dialog.root.title', 'Tables folder'),
          description: tr(
            ctx,
            'dialog.root.body',
            'Absolute path to the folder that holds your tables. Point it at a project directory to keep the notes in git.',
          ),
          fields: [
            {
              key: 'root',
              label: tr(ctx, 'dialog.root.field', 'Folder path'),
              type: 'text',
              required: true,
              default: lastRoot,
              placeholder: '~/Projects/notes/tables',
            },
          ],
          actions: [
            { id: 'cancel', label: tr(ctx, 'dialog.cancel', 'Cancel') },
            { id: 'save', label: tr(ctx, 'dialog.root.save', 'Switch folder'), variant: 'primary' },
          ],
        });
        if (result.action !== 'save') return;
        const value = String(result.values?.root ?? '').trim();
        if (!value) return;
        await applyTablesRoot(ctx, value);
        ctx.ui.notify(tr(ctx, 'dialog.root.changed', 'Tables folder: {path}', { path: expandPath(value) }), 'info');
      }
    },
  });
}

// ── Activate ──────────────────────────────────────────────────────────────

export function activate(ctx: finch.MiniToolContext): void {
  ctx.subscriptions.push(registerTool(ctx));
  ctx.subscriptions.push(registerSettingsMenu(ctx));

  ctx.subscriptions.push(
    ctx.ui.onDidOpenPanel((panel) => {
      livePanels.add(panel);
      if (!boundPanels.has(panel)) {
        boundPanels.add(panel);
        ctx.subscriptions.push(
          panel.onDidDispose(() => {
            livePanels.delete(panel);
          }),
          panel.onDidReceiveMessage((message) => handlePanelMessage(ctx, panel, message)),
          panel.onDidChangeVisibility((visible) => {
            // A panel can be re-shown long after its last read; re-send the
            // snapshot instead of trusting the page's copy.
            if (!visible) return;
            void buildInitPayload(ctx, panel)
              .then((payload) => panel.postMessage(payload))
              .catch((err) => ctx.logger.warn(`dataview panel re-init failed: ${String(err)}`));
          }),
        );
      }
      void buildInitPayload(ctx, panel)
        .then((payload) => panel.postMessage(payload))
        .catch((err) => ctx.logger.warn(`dataview panel init failed: ${String(err)}`));
    }),
  );

  ctx.logger.info('finch-dataview activated');
}

// Exported for tools/smoke.mjs — the fake host drives real code paths.
export const __test__ = {
  handlePanelMessage,
  resolveTablesRoot,
  getIndex,
  scanTableNow,
  clearState() {
    state.index = null;
    state.cacheTables = null;
    state.cacheRoot = null;
  },
  parseCsv,
  stringifyCsv,
  parseInlineFields,
  parseFrontmatter,
  stringifyFrontmatter,
  COLUMN_TYPES,
  applyQuery,
  toRow,
  translator,
  readTable,
  scanTable,
  listTrash,
  contentRev,
  expandPath,
};
