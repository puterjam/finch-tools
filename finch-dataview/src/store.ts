/**
 * File layout, record I/O, the metadata index and the trash.
 *
 * Dataview's premise is that the notes ARE the database, so every write here
 * goes through Markdown: each record is its own `<id>.md`, and nothing else is
 * required to read the data back. Columns come from the data itself — a field
 * appearing in any record becomes a column — and `_table.md` only carries
 * overrides (order, label, type, hidden) plus views. The index is only a
 * cache: deleting it never loses information, which is why it lives under the
 * mini tool's own storagePath even when `tablesRoot` points at a project.
 */

import { createHash, randomBytes } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { access, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';

import { parseFrontmatter, stringifyFrontmatter, type YamlMap, type YamlValue } from './frontmatter.js';
import { parseInlineFields, type InlineField } from './inline-fields.js';
import type { FilterSpec, Row, SortSpec } from './query.js';

// ── Types ──────────────────────────────────────────────────────────────────

export type ColumnType = 'text' | 'number' | 'bool' | 'date' | 'url' | 'select' | 'multiselect';

export const COLUMN_TYPES: readonly ColumnType[] = ['text', 'number', 'bool', 'date', 'url', 'select', 'multiselect'];

/**
 * A column as written in `_table.md`. `type` is an override: when it is
 * missing the type is inferred from the values in the records, which is what
 * "the fields come from the data" means in practice.
 */
export interface ColumnDef {
  key: string;
  label?: string;
  type?: ColumnType;
  options?: string[];
  hidden?: boolean;
}

/** What the UI renders: every column, declared or discovered, fully typed. */
export interface EffectiveColumn {
  key: string;
  label: string;
  type: ColumnType;
  options?: string[];
  hidden?: boolean;
  /** False when the column exists only because records use it. */
  declared: boolean;
}

export const TITLE_KEY = 'title';
export const TITLE_LABEL = '标题';

export interface ViewDef {
  id: string;
  name: string;
  filter?: FilterSpec;
  sort?: SortSpec[];
  group?: string;
  columns?: string[];
}

export interface TableMeta {
  slug: string;
  name: string;
  description: string;
  columns: ColumnDef[];
  views: ViewDef[];
  /** Human-readable prose after the frontmatter — preserved on every write. */
  body: string;
  dir: string;
}

export interface RecordEntry {
  id: string;
  rev: string;
  mtimeMs: number;
  size: number;
  fields: YamlMap;
}

export interface RecordDetail extends RecordEntry {
  body: string;
  inline: InlineField[];
}

export interface TableListing {
  slug: string;
  name: string;
  description: string;
  recordCount: number;
  columnCount: number;
  updatedAt: number;
}

interface CacheFile {
  version: 1;
  tablesRoot: string;
  tables: Record<string, Record<string, { mtimeMs: number; size: number; rev: string; fields: YamlMap }>>;
}

export const TRASH_DIR = '.trash';
export const TABLE_FILE = '_table.md';
const RESERVED_KEYS = new Set(['id', '_table', 'file']);
/** Timestamps the writer maintains; they are data, but never table columns. */
const INTERNAL_KEYS = new Set(['created', 'updated']);
/** Keys that can never become a column. */
function isColumnKey(key: string): boolean {
  return !RESERVED_KEYS.has(key) && !INTERNAL_KEYS.has(key);
}

// ── Paths ──────────────────────────────────────────────────────────────────

export function expandPath(input: string): string {
  const trimmed = input.trim();
  if (trimmed === '~') return homedir();
  if (trimmed.startsWith(`~${sep}`) || trimmed.startsWith('~/')) return join(homedir(), trimmed.slice(2));
  return isAbsolute(trimmed) ? trimmed : resolve(trimmed);
}

export function defaultTablesRoot(storagePath: string): string {
  return join(storagePath, 'tables');
}

export async function ensureDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

export function tableDir(root: string, slug: string): string {
  return join(root, assertSlug(slug, 'table'));
}

export function recordPath(root: string, table: string, id: string): string {
  return join(tableDir(root, table), `${assertSlug(id, 'record')}.md`);
}

/** Slugs become directory and file names, so they may not escape the root. */
export function assertSlug(value: string, kind: 'table' | 'record'): string {
  const slug = value.trim();
  if (!slug || slug === '.' || slug === '..' || /[/\\]/.test(slug) || slug.startsWith('.')) {
    throw new Error(`Invalid ${kind} id "${value}": use letters, digits, "-" or "_" and no path separators.`);
  }
  return slug;
}

/** kebab-case for ASCII, spaces → `-`, CJK kept (file names, not URLs). */
export function slugify(input: string, fallback = 'record'): string {
  const cleaned = input
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/['"`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

export async function uniqueSlug(dir: string, base: string, suffix = '.md'): Promise<string> {
  let candidate = base;
  let counter = 2;
  for (;;) {
    if (!(await pathExists(join(dir, `${candidate}${suffix}`)))) return candidate;
    candidate = `${base}-${counter}`;
    counter += 1;
  }
}

// ── Tables ─────────────────────────────────────────────────────────────────

export function normalizeColumn(input: unknown): ColumnDef | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  if (!key || !isColumnKey(key)) return null;
  const column: ColumnDef = { key };
  // A missing type means "infer from the data" — it is a real value, not a
  // fallback, so it must not be written back as `type: text`.
  if (COLUMN_TYPES.includes(raw.type as ColumnType)) column.type = raw.type as ColumnType;
  if (typeof raw.label === 'string' && raw.label.trim()) column.label = raw.label.trim();
  if (Array.isArray(raw.options)) column.options = raw.options.map((item) => String(item));
  if (raw.hidden === true) column.hidden = true;
  return column;
}

export function defaultLabel(key: string): string {
  return key === TITLE_KEY ? TITLE_LABEL : key;
}

/**
 * Type inference for a column that has no declared type.
 *
 * Deliberately conservative: only unambiguously typed values count. A record
 * saying `version: "0.1.2"` is text, and `stars: 12` is a number because it
 * arrived as one. Once a column exists its type is written into `_table.md`,
 * so later values never re-open the question (no drift).
 */
export function inferColumnType(values: readonly YamlValue[]): ColumnType {
  const list = values.filter((value) => value !== null && value !== undefined && value !== '');
  if (list.length === 0) return 'text';
  if (list.some((value) => Array.isArray(value))) return 'multiselect';
  if (list.every((value) => typeof value === 'boolean')) return 'bool';
  if (list.every((value) => typeof value === 'number')) return 'number';
  if (
    list.every(
      (value) =>
        typeof value === 'string' &&
        /^\d{4}-\d{2}-\d{2}([ T][\d:.]+)?$/.test(value) &&
        Number.isFinite(Date.parse(value)),
    )
  ) {
    return 'date';
  }
  if (list.every((value) => typeof value === 'string' && /^https?:\/\/\S+$/i.test(value))) return 'url';
  return 'text';
}

/**
 * Every column the UI should show: declared ones first (in their order), then
 * keys that only exist because a record uses them, in first-seen order.
 */
export function resolveColumns(meta: TableMeta, records: Iterable<RecordEntry>): EffectiveColumn[] {
  const declared = new Map(meta.columns.map((column) => [column.key, column]));
  const discovered = new Map<string, YamlValue[]>();
  const order: string[] = [];
  const sorted = [...records].sort((a, b) => a.mtimeMs - b.mtimeMs || a.id.localeCompare(b.id));
  for (const record of sorted) {
    for (const [key, value] of Object.entries(record.fields)) {
      if (!isColumnKey(key)) continue;
      if (!discovered.has(key)) {
        discovered.set(key, []);
        order.push(key);
      }
      (discovered.get(key) as YamlValue[]).push(value);
    }
  }
  const out: EffectiveColumn[] = [];
  for (const column of meta.columns) {
    const values = discovered.get(column.key) ?? [];
    out.push({
      key: column.key,
      label: column.label ?? defaultLabel(column.key),
      type: column.type ?? inferColumnType(values),
      ...(column.options ? { options: column.options } : {}),
      ...(column.hidden ? { hidden: true } : {}),
      declared: true,
    });
  }
  for (const key of order) {
    if (declared.has(key)) continue;
    const values = discovered.get(key) ?? [];
    out.push({ key, label: defaultLabel(key), type: inferColumnType(values), declared: false });
  }
  return out;
}

/** Columns to append when records introduce fields the schema never declared. */
export function columnsForNewFields(meta: TableMeta, fields: YamlMap): ColumnDef[] {
  const known = new Set(meta.columns.map((column) => column.key));
  const added: ColumnDef[] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (!isColumnKey(key) || known.has(key)) continue;
    if (value === null || value === undefined) continue;
    known.add(key);
    // Infer from the first value and freeze it: writing the type into
    // `_table.md` is what stops a column from changing shape later.
    added.push({ key, label: defaultLabel(key), type: inferColumnType([value]) });
  }
  return added;
}

/** Deletes one key from every record's frontmatter, keeping the files. */
export async function clearFieldValues(root: string, table: string, keys: readonly string[]): Promise<number> {
  const dir = tableDir(root, table);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let touched = 0;
  for (const name of names) {
    if (!name.endsWith('.md') || name.startsWith('_') || name.startsWith('.')) continue;
    const file = join(dir, name);
    let source: string;
    try {
      source = await readFile(file, 'utf-8');
    } catch {
      continue;
    }
    const parsed = parseFrontmatter(source);
    let changed = false;
    for (const key of keys) {
      if (key in parsed.data) {
        delete parsed.data[key];
        changed = true;
      }
    }
    if (!changed) continue;
    await atomicWrite(file, stringifyFrontmatter(parsed.data, parsed.body));
    touched += 1;
  }
  return touched;
}

export function normalizeView(input: unknown): ViewDef | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const id = typeof raw.id === 'string' && raw.id.trim() ? slugify(raw.id, 'view') : '';
  if (!id) return null;
  const view: ViewDef = { id, name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id };
  if (raw.filter && typeof raw.filter === 'object' && !Array.isArray(raw.filter)) view.filter = raw.filter as FilterSpec;
  if (Array.isArray(raw.sort)) {
    view.sort = raw.sort
      .filter((item): item is SortSpec => Boolean(item) && typeof item === 'object' && typeof (item as SortSpec).key === 'string')
      .map((item) => ({ key: item.key, dir: item.dir === 'desc' ? 'desc' : 'asc' }));
  }
  if (typeof raw.group === 'string' && raw.group.trim()) view.group = raw.group.trim();
  if (Array.isArray(raw.columns)) view.columns = raw.columns.map((item) => String(item));
  return view;
}

export async function listTableDirs(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort();
  } catch (err) {
    if (isMissing(err)) return [];
    throw err;
  }
}

export async function readTable(root: string, slug: string): Promise<TableMeta> {
  const dir = tableDir(root, slug);
  const file = join(dir, TABLE_FILE);
  let source: string;
  try {
    source = await readFile(file, 'utf-8');
  } catch (err) {
    if (isMissing(err)) {
      throw new Error(`Table "${slug}" not found at ${file}. Run action=list to see existing tables, or action=create to make one.`);
    }
    throw err;
  }
  const parsed = parseFrontmatter(source);
  const data = parsed.data;
  const columns = Array.isArray(data.columns)
    ? data.columns.map(normalizeColumn).filter((column): column is ColumnDef => column !== null)
    : [];
  const views = Array.isArray(data.views)
    ? data.views.map(normalizeView).filter((view): view is ViewDef => view !== null)
    : [];
  return {
    slug,
    dir,
    name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : slug,
    description: typeof data.description === 'string' ? data.description.trim() : '',
    columns,
    views,
    body: parsed.body,
  };
}

export async function writeTable(root: string, meta: TableMeta): Promise<void> {
  await ensureDir(tableDir(root, meta.slug));
  const data: YamlMap = {
    name: meta.name,
    columns: meta.columns.map((column) => {
      const out: YamlMap = { key: column.key };
      if (column.label) out.label = column.label;
      if (column.type) out.type = column.type;
      if (column.options?.length) out.options = [...column.options];
      if (column.hidden) out.hidden = true;
      return out;
    }),
    views: meta.views.map((view) => {
      const out: YamlMap = { id: view.id, name: view.name };
      if (view.filter) out.filter = view.filter as YamlMap;
      if (view.sort?.length) out.sort = view.sort.map((item) => ({ key: item.key, dir: item.dir ?? 'asc' }));
      if (view.group) out.group = view.group;
      if (view.columns?.length) out.columns = [...view.columns];
      return out;
    }),
  };
  if (meta.description) data.description = meta.description;
  await atomicWrite(join(tableDir(root, meta.slug), TABLE_FILE), stringifyFrontmatter(data, meta.body));
}

// ── Records ────────────────────────────────────────────────────────────────

function today(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function isoFromMs(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function contentRev(source: string): string {
  return createHash('sha1').update(source, 'utf-8').digest('hex');
}

export async function readRecord(root: string, table: string, id: string): Promise<RecordDetail> {
  const file = recordPath(root, table, id);
  let source: string;
  let stats;
  try {
    source = await readFile(file, 'utf-8');
    stats = await stat(file);
  } catch (err) {
    if (isMissing(err)) throw new Error(`Record "${id}" not found in table "${table}".`);
    throw err;
  }
  const parsed = parseFrontmatter(source);
  return {
    id,
    rev: contentRev(source),
    mtimeMs: stats.mtimeMs,
    size: stats.size,
    fields: parsed.data,
    body: parsed.body,
    inline: parseInlineFields(parsed.body),
  };
}

/** Field values as query rows see them: frontmatter + id + timestamps. */
export function toRow(entry: RecordEntry): Row {
  const row: Row = { id: entry.id };
  for (const [key, value] of Object.entries(entry.fields)) {
    if (RESERVED_KEYS.has(key)) continue;
    row[key] = value;
  }
  const stamp = isoFromMs(entry.mtimeMs);
  if (!row.created) row.created = stamp;
  if (!row.updated) row.updated = stamp;
  return row;
}

export interface UpsertInput {
  /** Merge patch: `null` deletes a key, `undefined` leaves it alone. */
  fields?: YamlMap;
  /** Replaces the body when provided; `undefined` keeps the existing body. */
  body?: string;
  /** Fill only missing fields on an existing record. */
  fill?: boolean;
}

export interface UpsertResult {
  id: string;
  rev: string;
  created: boolean;
  path: string;
  fields: YamlMap;
  body: string;
}

export async function upsertRecord(
  root: string,
  table: string,
  meta: TableMeta,
  id: string | undefined,
  input: UpsertInput,
  options: { expectedRev?: string; titleHint?: string } = {},
): Promise<UpsertResult> {
  const dir = tableDir(root, table);
  await ensureDir(dir);

  let targetId = id?.trim() ? assertSlug(id, 'record') : '';
  let existing: RecordDetail | undefined;
  if (targetId) {
    const file = recordPath(root, table, targetId);
    if (await pathExists(file)) existing = await readRecord(root, table, targetId);
  }
  if (existing && options.expectedRev && options.expectedRev !== existing.rev) {
    throw new ConflictError(existing);
  }
  if (!targetId) {
    const hint = options.titleHint ?? firstTextish(input.fields) ?? 'record';
    targetId = await uniqueSlug(dir, slugify(hint));
  }

  const now = today();
  const merged: YamlMap = existing ? { ...existing.fields } : {};
  let changed = false;
  for (const [key, value] of Object.entries(input.fields ?? {})) {
    if (value === undefined) continue;
    if (RESERVED_KEYS.has(key)) continue;
    if (input.fill && merged[key] !== undefined && merged[key] !== null && merged[key] !== '') continue;
    if (value === null || value === '') {
      if (key in merged) {
        delete merged[key];
        changed = true;
      }
      continue;
    }
    merged[key] = normalizeFieldValue(value, meta.columns.find((column) => column.key === key));
    changed = true;
  }
  if (!existing) {
    if (merged.created === undefined) merged.created = now;
  }
  if (!existing || changed || input.body !== undefined) {
    if (merged.updated === undefined || changed) merged.updated = now;
  }

  const body = input.body !== undefined ? input.body : existing?.body ?? '';
  const source = stringifyFrontmatter(merged, body);
  const file = join(dir, `${targetId}.md`);
  await atomicWrite(file, source);
  return {
    id: targetId,
    rev: contentRev(source),
    created: !existing,
    path: file,
    fields: merged,
    body,
  };
}

export class ConflictError extends Error {
  constructor(readonly current: RecordDetail) {
    super('conflict');
    this.name = 'ConflictError';
  }
}

function firstTextish(fields: YamlMap | undefined): string | undefined {
  if (!fields) return undefined;
  // Only a title-ish field names a record. Falling back to any string turned
  // a grid cell like "2026-12-31" into a file name.
  for (const key of ['title', 'name', 'label']) {
    const value = fields[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}

export function normalizeFieldValue(value: YamlValue, column: ColumnDef | undefined): YamlValue {
  if (!column) return value;
  switch (column.type) {
    case 'number': {
      if (typeof value === 'number') return value;
      const num = Number(String(value).trim());
      return Number.isFinite(num) && String(value).trim() !== '' ? num : value;
    }
    case 'bool': {
      if (typeof value === 'boolean') return value;
      const text = String(value).trim().toLowerCase();
      if (['true', 'yes', '1', '是'].includes(text)) return true;
      if (['false', 'no', '0', '否'].includes(text)) return false;
      return value;
    }
    default:
      return value;
  }
}

export async function deleteRecord(root: string, table: string, id: string): Promise<string> {
  const file = recordPath(root, table, id);
  if (!(await pathExists(file))) {
    throw new Error(`Record "${id}" not found in table "${table}" — nothing was moved to .trash.`);
  }
  const trashDir = join(root, TRASH_DIR, table);
  await ensureDir(trashDir);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = join(trashDir, `${id}-${stamp}.md`);
  await rename(file, target);
  return target;
}

export async function listTrash(root: string, table: string): Promise<string[]> {
  try {
    const entries = await readdir(join(root, TRASH_DIR, table));
    return entries.filter((name) => name.endsWith('.md')).sort();
  } catch (err) {
    if (isMissing(err)) return [];
    throw err;
  }
}

// ── Scanning & the index cache ─────────────────────────────────────────────

export interface ScanResult {
  records: Map<string, RecordEntry>;
  /** Files actually parsed this run (mtime/size cache misses). */
  parsed: number;
  /** Cache hits that were reused without reading the file. */
  reused: number;
  tookMs: number;
}

export async function scanTable(
  root: string,
  table: string,
  cache: Record<string, { mtimeMs: number; size: number; rev: string; fields: YamlMap }> | undefined,
): Promise<ScanResult> {
  const started = performance.now();
  const dir = tableDir(root, table);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    if (isMissing(err)) throw new Error(`Table "${table}" has no directory at ${dir}. Run action=list or action=create.`);
    throw err;
  }
  const records = new Map<string, RecordEntry>();
  let parsed = 0;
  let reused = 0;
  for (const name of names) {
    if (!name.endsWith('.md') || name.startsWith('_') || name.startsWith('.')) continue;
    const id = name.slice(0, -3);
    const file = join(dir, name);
    let stats;
    try {
      stats = await stat(file);
    } catch {
      continue; // raced with a delete
    }
    const cached = cache?.[id];
    if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
      records.set(id, { id, rev: cached.rev, mtimeMs: stats.mtimeMs, size: stats.size, fields: cached.fields });
      reused += 1;
      continue;
    }
    let source: string;
    try {
      source = await readFile(file, 'utf-8');
    } catch {
      continue;
    }
    const parsedDoc = parseFrontmatter(source);
    records.set(id, {
      id,
      rev: contentRev(source),
      mtimeMs: stats.mtimeMs,
      size: stats.size,
      fields: parsedDoc.data,
    });
    parsed += 1;
  }
  return { records, parsed, reused, tookMs: performance.now() - started };
}

export interface IndexState {
  tablesRoot: string;
  tables: Map<string, Map<string, RecordEntry>>;
  lastScan: { tookMs: number; parsed: number; reused: number; tables: number } | null;
}

export function createIndex(tablesRoot: string): IndexState {
  return { tablesRoot, tables: new Map(), lastScan: null };
}

export async function loadCache(storagePath: string): Promise<{ root: string; tables: CacheFile['tables'] } | null> {
  try {
    const raw = await readFile(join(storagePath, 'index-cache.json'), 'utf-8');
    const parsed = JSON.parse(raw) as CacheFile;
    if (parsed?.version !== 1 || typeof parsed.tablesRoot !== 'string' || typeof parsed.tables !== 'object') return null;
    return { root: parsed.tablesRoot, tables: parsed.tables };
  } catch {
    return null;
  }
}

export async function saveCache(storagePath: string, index: IndexState): Promise<void> {
  const tables: CacheFile['tables'] = {};
  for (const [slug, records] of index.tables) {
    const files: CacheFile['tables'][string] = {};
    for (const [id, entry] of records) {
      files[id] = { mtimeMs: entry.mtimeMs, size: entry.size, rev: entry.rev, fields: entry.fields };
    }
    tables[slug] = files;
  }
  const payload: CacheFile = { version: 1, tablesRoot: index.tablesRoot, tables };
  await ensureDir(storagePath);
  await atomicWrite(join(storagePath, 'index-cache.json'), JSON.stringify(payload));
}

/**
 * Home-page listing. Counts come from `readdir` and the newest timestamp from
 * the index cache, so opening the panel never parses a record: a table with
 * 3000 files used to mean 3000 reads just to draw one card.
 */
export async function listTables(
  root: string,
  cache?: Record<string, Record<string, { mtimeMs: number; fields?: YamlMap }>>,
): Promise<TableListing[]> {
  const dirs = await listTableDirs(root);
  const out: TableListing[] = [];
  for (const slug of dirs) {
    try {
      const meta = await readTable(root, slug);
      const dir = tableDir(root, slug);
      let recordCount = 0;
      try {
        const names = await readdir(dir);
        recordCount = names.filter((name) => name.endsWith('.md') && !name.startsWith('_') && !name.startsWith('.')).length;
      } catch {
        recordCount = 0;
      }
      const discovered = new Set(meta.columns.map((column) => column.key));
      let updatedAt = 0;
      for (const entry of Object.values(cache?.[slug] ?? {})) {
        updatedAt = Math.max(updatedAt, entry.mtimeMs);
        for (const key of Object.keys(entry.fields ?? {})) {
          if (isColumnKey(key)) discovered.add(key);
        }
      }
      try {
        updatedAt = Math.max(updatedAt, (await stat(join(dir, TABLE_FILE))).mtimeMs);
      } catch {
        // No `_table.md` mtime: keep whatever the cache knew.
      }
      out.push({
        slug,
        name: meta.name,
        description: meta.description,
        recordCount,
        columnCount: discovered.size,
        updatedAt,
      });
    } catch {
      // A directory without a readable `_table.md` is not a table.
    }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

// ── Helpers ────────────────────────────────────────────────────────────────

/**
 * Unique across processes *and* across calls in the same millisecond: parallel
 * tool calls used to build the same `tmp-<pid>-<ms>` name, and the first
 * rename stole the file from under the second one (ENOENT on `_table.md`).
 */
let tempSequence = 0;

async function atomicWrite(file: string, content: string): Promise<void> {
  await ensureDir(dirname(file));
  tempSequence += 1;
  const unique = `${process.pid}-${Date.now()}-${tempSequence}-${randomBytes(4).toString('hex')}`;
  const tmp = `${file}.tmp-${unique}`;
  await writeFile(tmp, content, 'utf-8');
  await rename(tmp, file);
}

/**
 * Per-key serialization for read-modify-write on one table's metadata.
 *
 * A record write has to read `_table.md`, merge the columns it discovered and
 * write it back. Two upserts doing that concurrently would each start from the
 * same snapshot, and the later write would silently drop the other's column.
 */
const tableLocks = new Map<string, Promise<void>>();

export function withTableLock<T>(key: string, run: () => Promise<T>): Promise<T> {
  const previous = tableLocks.get(key) ?? Promise.resolve();
  const result = previous.then(run, run);
  // Keep the chain alive even when a caller's write throws.
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  tableLocks.set(key, settled);
  void settled.then(() => {
    if (tableLocks.get(key) === settled) tableLocks.delete(key);
  });
  return result;
}

export function isMissing(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as NodeJS.ErrnoException).code === 'ENOENT');
}

