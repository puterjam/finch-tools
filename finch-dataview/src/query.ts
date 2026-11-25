/**
 * The query DSL shared by the panel's filter bar and the `dataview` tool.
 *
 * One JSON shape means a view saved by a human in the panel is byte-identical
 * to what the AI writes, and a query the AI ran can be saved as a view without
 * translation — which is the whole point of "views are queries".
 *
 * Supported operators in v0.1.0: eq (default), ne, contains, gt, gte, lt, lte,
 * in, empty. Anything else is rejected loudly rather than silently ignored,
 * because a filter that quietly matches everything looks like a data bug.
 */

export type FilterOperator = 'eq' | 'ne' | 'contains' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'empty';

const OPERATORS: readonly FilterOperator[] = ['eq', 'ne', 'contains', 'gt', 'gte', 'lt', 'lte', 'in', 'empty'];

export type FilterCondition = unknown;
export type FilterSpec = Record<string, FilterCondition>;

export interface SortSpec {
  key: string;
  dir?: 'asc' | 'desc';
}

export interface QuerySpec {
  filter?: FilterSpec;
  sort?: SortSpec[];
  group?: string;
  /** Projection: which fields to return (`id` is always included). */
  columns?: string[];
}

export interface Row {
  id: string;
  [key: string]: unknown;
}

export interface QueryResult {
  rows: Row[];
  /** Present only when `query.group` is set. */
  groups?: { key: string; rows: Row[] }[];
}

export class QueryError extends Error {}

export function validateQuery(query: QuerySpec): void {
  if (query.filter !== undefined && (query.filter === null || typeof query.filter !== 'object' || Array.isArray(query.filter))) {
    throw new QueryError('filter must be an object of { field: value } conditions.');
  }
  if (query.sort !== undefined) {
    if (!Array.isArray(query.sort)) throw new QueryError('sort must be an array of { key, dir }.');
    for (const item of query.sort) {
      if (!item || typeof item !== 'object' || typeof item.key !== 'string' || !item.key) {
        throw new QueryError('each sort entry needs a key, e.g. { "key": "updated", "dir": "desc" }.');
      }
      if (item.dir !== undefined && item.dir !== 'asc' && item.dir !== 'desc') {
        throw new QueryError(`sort dir must be "asc" or "desc", got "${String(item.dir)}".`);
      }
    }
  }
  if (query.columns !== undefined && (!Array.isArray(query.columns) || query.columns.some((key) => typeof key !== 'string'))) {
    throw new QueryError('columns must be an array of field names.');
  }
  for (const [key, condition] of Object.entries(query.filter ?? {})) {
    if (condition === null || typeof condition !== 'object' || Array.isArray(condition)) continue;
    for (const op of Object.keys(condition)) {
      if (!OPERATORS.includes(op as FilterOperator)) {
        throw new QueryError(
          `Unknown operator "${op}" on "${key}". Supported: ${OPERATORS.join(', ')}.`,
        );
      }
    }
  }
}

export function applyQuery(rows: readonly Row[], query: QuerySpec = {}): QueryResult {
  validateQuery(query);
  let result = rows.filter((row) => matchesFilter(row, query.filter));
  const sort = query.sort ?? [];
  if (sort.length) {
    result = [...result].sort((a, b) => compareRows(a, b, sort));
  }
  const projected = query.columns?.length
    ? result.map((row) => project(row, query.columns as string[]))
    : result.map((row) => ({ ...row }));
  if (!query.group) return { rows: projected };
  // Group keys come from the unprojected row, so a projection that omits the
  // group field still buckets correctly.
  const groups = new Map<string, Row[]>();
  result.forEach((row, index) => {
    const raw = row[query.group as string];
    const key = raw === null || raw === undefined || raw === '' ? '' : String(Array.isArray(raw) ? raw.join(', ') : raw);
    const list = groups.get(key) ?? [];
    list.push(projected[index] as Row);
    groups.set(key, list);
  });
  return { rows: projected, groups: [...groups.entries()].map(([key, groupRows]) => ({ key, rows: groupRows })) };
}

export function matchesFilter(row: Row, filter: FilterSpec | undefined): boolean {
  if (!filter) return true;
  for (const [key, condition] of Object.entries(filter)) {
    if (!matchesCondition(row[key], condition)) return false;
  }
  return true;
}

function matchesCondition(value: unknown, condition: FilterCondition): boolean {
  // `{ "status": ["a", "b"] }` is shorthand for `in`.
  if (Array.isArray(condition)) return condition.some((item) => looseEqual(value, item));
  if (condition === null || typeof condition !== 'object') return looseEqual(value, condition);

  const spec = condition as Record<string, unknown>;
  const ops = Object.keys(spec);
  if (ops.length === 0) return looseEqual(value, null);
  return ops.every((op) => applies(op as FilterOperator, value, spec[op]));
}

function applies(op: FilterOperator, value: unknown, expected: unknown): boolean {
  switch (op) {
    case 'eq':
      return looseEqual(value, expected);
    case 'ne':
      return !looseEqual(value, expected);
    case 'contains':
      return contains(value, expected);
    case 'gt':
      return compare(value, expected) > 0;
    case 'gte':
      return compare(value, expected) >= 0;
    case 'lt':
      return compare(value, expected) < 0;
    case 'lte':
      return compare(value, expected) <= 0;
    case 'in':
      return Array.isArray(expected) ? expected.some((item) => looseEqual(value, item)) : false;
    case 'empty':
      return expected === false ? !isEmptyValue(value) : isEmptyValue(value);
    default:
      return false;
  }
}

export function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function looseEqual(a: unknown, b: unknown): boolean {
  if (isEmptyValue(a) && isEmptyValue(b)) return true;
  if (Array.isArray(a)) return a.some((item) => looseEqual(item, b));
  if (typeof a === 'number' || typeof b === 'number' || typeof a === 'boolean' || typeof b === 'boolean') {
    const na = toNumber(a);
    const nb = toNumber(b);
    if (na !== null && nb !== null) return na === nb;
  }
  return String(a ?? '') === String(b ?? '');
}

function contains(value: unknown, expected: unknown): boolean {
  if (Array.isArray(value)) return value.some((item) => looseEqual(item, expected));
  if (value === null || value === undefined) return false;
  const haystack = String(value).toLowerCase();
  const needle = String(expected ?? '').toLowerCase();
  if (!needle) return false;
  return haystack.includes(needle);
}

/** Numbers, booleans and ISO dates compare numerically; everything else as text. */
function compare(a: unknown, b: unknown): number {
  const na = toNumber(a);
  const nb = toNumber(b);
  if (na !== null && nb !== null) return na === nb ? 0 : na < nb ? -1 : 1;
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  return sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' });
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(trimmed)) return Number(trimmed);
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
      const time = Date.parse(trimmed);
      if (Number.isFinite(time)) return time;
    }
  }
  return null;
}

function compareRows(a: Row, b: Row, sort: readonly SortSpec[]): number {
  for (const spec of sort) {
    const dir = spec.dir === 'desc' ? -1 : 1;
    const av = a[spec.key];
    const bv = b[spec.key];
    const aEmpty = isEmptyValue(av);
    const bEmpty = isEmptyValue(bv);
    // Empty cells sink to the bottom in both directions.
    if (aEmpty && bEmpty) continue;
    if (aEmpty) return 1;
    if (bEmpty) return -1;
    const result = compare(av, bv) * dir;
    if (result !== 0) return result;
  }
  return 0;
}

function project(row: Row, columns: readonly string[]): Row {
  const out: Row = { id: row.id };
  for (const key of columns) {
    if (key === 'id') continue;
    out[key] = row[key] ?? null;
  }
  return out;
}
