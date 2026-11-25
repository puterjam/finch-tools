/**
 * A dependency-free YAML subset for Markdown frontmatter.
 *
 * Dataview's data model only needs a small, predictable slice of YAML:
 * mappings (nested), sequences (block or flow), flow mappings, quoted and
 * plain scalars, numbers, booleans and null. Anchors, tags, multi-document
 * streams and block scalars are intentionally out of scope — table files are
 * written by this mini tool or by a human, never by a general YAML dumper.
 *
 * `parseFrontmatter` and `stringifyFrontmatter` are exact inverses for every
 * value this module can produce, which is what keeps "edit a record" from
 * silently rewriting fields the caller never touched.
 */

export type YamlScalar = string | number | boolean | null;
export type YamlValue = YamlScalar | YamlValue[] | YamlMap;
export interface YamlMap {
  [key: string]: YamlValue;
}

export interface ParsedFrontmatter {
  /** False when the file has no `---` fence at all. */
  hasFrontmatter: boolean;
  data: YamlMap;
  /** Everything after the closing fence, with one leading blank line removed. */
  body: string;
}

interface SourceLine {
  indent: number;
  text: string;
}

const CLOSING_FENCE = /^(---|\.\.\.)\s*$/;

// ── Public API ──────────────────────────────────────────────────────────────

export function parseFrontmatter(source: string): ParsedFrontmatter {
  const normalized = source.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines[0]?.trim() !== '---') {
    return { hasFrontmatter: false, data: {}, body: normalized };
  }
  let close = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (CLOSING_FENCE.test(lines[i] ?? '')) {
      close = i;
      break;
    }
  }
  if (close === -1) {
    // An unterminated fence is not frontmatter; treat the whole file as body.
    return { hasFrontmatter: false, data: {}, body: normalized };
  }
  const yamlLines = tokenize(lines.slice(1, close));
  const { value } = parseBlock(yamlLines, 0, 0);
  const data = isMap(value) ? value : {};
  let body = lines.slice(close + 1).join('\n');
  if (body.startsWith('\n')) body = body.slice(1);
  return { hasFrontmatter: true, data, body };
}

export function stringifyFrontmatter(data: YamlMap, body: string): string {
  const keys = Object.keys(data).filter((key) => data[key] !== undefined);
  const normalizedBody = body.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  if (keys.length === 0) {
    return normalizedBody ? `${normalizedBody}\n` : '';
  }
  const out: string[] = ['---'];
  emitMap(data, 0, out);
  out.push('---');
  if (normalizedBody) {
    out.push('', normalizedBody);
  }
  return `${out.join('\n')}\n`;
}

export function isMap(value: YamlValue | undefined): value is YamlMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ── Tokenizer ──────────────────────────────────────────────────────────────

function tokenize(lines: string[]): SourceLine[] {
  const out: SourceLine[] = [];
  for (const raw of lines) {
    if (/^\s*$/.test(raw)) continue;
    if (/^\s*#/.test(raw)) continue;
    const indent = raw.length - raw.trimStart().length;
    out.push({ indent, text: raw.trim() });
  }
  return out;
}

// ── Parser ────────────────────────────────────────────────────────────────

function parseBlock(lines: SourceLine[], index: number, indent: number): { value: YamlValue; index: number } {
  if (index >= lines.length) return { value: null, index };
  const line = lines[index] as SourceLine;
  if (line.indent < indent) return { value: null, index };
  if (isSequenceItem(line.text)) {
    return parseSequence(lines, index, line.indent);
  }
  return parseMapping(lines, index, line.indent);
}

function isSequenceItem(text: string): boolean {
  return text === '-' || text.startsWith('- ');
}

function parseSequence(lines: SourceLine[], index: number, indent: number): { value: YamlValue[]; index: number } {
  const out: YamlValue[] = [];
  let i = index;
  while (i < lines.length) {
    const line = lines[i] as SourceLine;
    if (line.indent !== indent || !isSequenceItem(line.text)) break;
    const rest = line.text === '-' ? '' : line.text.slice(2).trim();
    i += 1;
    if (rest === '') {
      if (i < lines.length && (lines[i] as SourceLine).indent > indent) {
        const nested = parseBlock(lines, i, (lines[i] as SourceLine).indent);
        out.push(nested.value);
        i = nested.index;
      } else {
        out.push(null);
      }
      continue;
    }
    const pair = splitKeyValue(rest);
    if (pair) {
      // `- key: value` starts a mapping whose remaining keys sit one level in.
      const map: YamlMap = {};
      const first = resolveValue(pair.value, lines, i, indent);
      map[pair.key] = first.value;
      i = first.index;
      if (i < lines.length && (lines[i] as SourceLine).indent > indent && !isSequenceItem((lines[i] as SourceLine).text)) {
        const nested = parseMapping(lines, i, (lines[i] as SourceLine).indent);
        Object.assign(map, nested.value);
        i = nested.index;
      }
      out.push(map);
      continue;
    }
    // A multi-line flow collection can follow the dash too.
    const value = resolveValue(rest, lines, i, indent);
    out.push(value.value);
    i = value.index;
  }
  return { value: out, index: i };
}

function parseMapping(lines: SourceLine[], index: number, indent: number): { value: YamlMap; index: number } {
  const out: YamlMap = {};
  let i = index;
  while (i < lines.length) {
    const line = lines[i] as SourceLine;
    if (line.indent < indent) break;
    if (line.indent > indent) {
      // A stray deeper line belongs to a scalar we already consumed.
      i += 1;
      continue;
    }
    if (isSequenceItem(line.text)) break;
    const pair = splitKeyValue(line.text);
    i += 1;
    if (!pair) continue;
    const resolved = resolveValue(pair.value, lines, i, indent);
    out[pair.key] = resolved.value;
    i = resolved.index;
  }
  return { value: out, index: i };
}

/** Resolves the value after `key:`. Empty means "nested block or null". */
function resolveValue(raw: string, lines: SourceLine[], index: number, parentIndent: number): { value: YamlValue; index: number } {
  let i = index;
  if (raw === '') {
    if (i < lines.length && (lines[i] as SourceLine).indent > parentIndent) {
      const nested = parseBlock(lines, i, (lines[i] as SourceLine).indent);
      return { value: nested.value, index: nested.index };
    }
    return { value: null, index: i };
  }
  if (raw === '|' || raw === '>' || raw === '|-' || raw === '>-') {
    const collected: string[] = [];
    while (i < lines.length && (lines[i] as SourceLine).indent > parentIndent) {
      collected.push((lines[i] as SourceLine).text);
      i += 1;
    }
    return { value: raw.startsWith('|') ? collected.join('\n') : collected.join(' '), index: i };
  }
  // A flow collection may continue onto more indented lines.
  if (raw.startsWith('[') || raw.startsWith('{')) {
    let text = raw;
    while (!flowBalanced(text) && i < lines.length) {
      text += ` ${(lines[i] as SourceLine).text}`;
      i += 1;
    }
    const cursor = { i: 0 };
    const value = parseFlow(text, cursor);
    return { value, index: i };
  }
  return { value: parseScalar(raw), index: i };
}

function flowBalanced(text: string): boolean {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (quote) {
      if (ch === '\\' && quote === '"') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[' || ch === '{') depth += 1;
    else if (ch === ']' || ch === '}') depth -= 1;
  }
  return depth <= 0;
}

// ── Key/value splitting ───────────────────────────────────────────────────

/**
 * Splits `key: value` at the first colon that is followed by a space/end and
 * is not inside quotes or a flow collection — so `https://example.com`,
 * `12:30` and `"a: b": c` all keep working.
 */
export function splitKeyValue(text: string): { key: string; value: string } | null {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (quote) {
      if (ch === '\\' && quote === '"') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[' || ch === '{') {
      depth += 1;
      continue;
    }
    if (ch === ']' || ch === '}') {
      depth -= 1;
      continue;
    }
    if (ch !== ':' || depth !== 0) continue;
    const next = text[i + 1];
    if (next !== undefined && next !== ' ') continue;
    const rawKey = text.slice(0, i).trim();
    if (!rawKey) return null;
    return { key: unquoteKey(rawKey), value: text.slice(i + 1).trim() };
  }
  return null;
}

function unquoteKey(key: string): string {
  const value = parseScalar(key);
  return typeof value === 'string' ? value : String(value);
}

// ── Scalars & flow collections ────────────────────────────────────────────

function parseFlow(text: string, cursor: { i: number }): YamlValue {
  skipSpaces(text, cursor);
  const ch = text[cursor.i];
  if (ch === '[') return parseFlowSequence(text, cursor);
  if (ch === '{') return parseFlowMap(text, cursor);
  return parseScalar(readPlainToken(text, cursor));
}

function skipSpaces(text: string, cursor: { i: number }): void {
  while (cursor.i < text.length && /\s/.test(text[cursor.i] as string)) cursor.i += 1;
}

function parseFlowSequence(text: string, cursor: { i: number }): YamlValue[] {
  const out: YamlValue[] = [];
  cursor.i += 1; // [
  for (;;) {
    skipSpaces(text, cursor);
    if (cursor.i >= text.length) break;
    if (text[cursor.i] === ']') {
      cursor.i += 1;
      break;
    }
    out.push(parseFlow(text, cursor));
    skipSpaces(text, cursor);
    if (text[cursor.i] === ',') {
      cursor.i += 1;
      continue;
    }
    if (text[cursor.i] === ']') {
      cursor.i += 1;
      break;
    }
    if (cursor.i >= text.length) break;
  }
  return out;
}

function parseFlowMap(text: string, cursor: { i: number }): YamlMap {
  const out: YamlMap = {};
  cursor.i += 1; // {
  for (;;) {
    skipSpaces(text, cursor);
    if (cursor.i >= text.length) break;
    if (text[cursor.i] === '}') {
      cursor.i += 1;
      break;
    }
    const keyToken = readPlainToken(text, cursor, true);
    skipSpaces(text, cursor);
    let value: YamlValue = null;
    if (text[cursor.i] === ':') {
      cursor.i += 1;
      skipSpaces(text, cursor);
      value = parseFlow(text, cursor);
    }
    out[unquoteKey(keyToken)] = value;
    skipSpaces(text, cursor);
    if (text[cursor.i] === ',') {
      cursor.i += 1;
      continue;
    }
    if (text[cursor.i] === '}') {
      cursor.i += 1;
      break;
    }
    if (cursor.i >= text.length) break;
  }
  return out;
}

/** Reads up to the next `,`, `]` or `}` at the current nesting level. */
function readPlainToken(text: string, cursor: { i: number }, stopAtColon = false): string {
  const start = cursor.i;
  let quote: string | null = null;
  let depth = 0;
  while (cursor.i < text.length) {
    const ch = text[cursor.i] as string;
    if (quote) {
      if (ch === '\\' && quote === '"') cursor.i += 1;
      else if (ch === quote) quote = null;
      cursor.i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cursor.i += 1;
      continue;
    }
    if (ch === '[' || ch === '{') depth += 1;
    if (ch === ']' || ch === '}') {
      if (depth === 0) break;
      depth -= 1;
    }
    if (ch === ',' && depth === 0) break;
    if (stopAtColon && ch === ':' && depth === 0) break;
    cursor.i += 1;
  }
  return text.slice(start, cursor.i).trim();
}

export function parseScalar(text: string): YamlScalar {
  const trimmed = stripComment(text.trim());
  if (trimmed === '') return null;
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (first === '"' && last === '"') return unescapeDouble(trimmed.slice(1, -1));
    if (first === "'" && last === "'") return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  const lowered = trimmed.toLowerCase();
  if (lowered === 'null' || trimmed === '~') return null;
  if (lowered === 'true') return true;
  if (lowered === 'false') return false;
  if (/^[+-]?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/.test(trimmed) && !/^0\d/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  return trimmed;
}

/** Drops a trailing ` # comment` that is not inside quotes. */
function stripComment(text: string): string {
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (quote) {
      if (ch === '\\' && quote === '"') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(text[i - 1] as string))) {
      return text.slice(0, i).trimEnd();
    }
  }
  return text;
}

function unescapeDouble(text: string): string {
  return text.replace(/\\(["\\/nrt])/g, (_match, ch: string) => {
    switch (ch) {
      case 'n':
        return '\n';
      case 'r':
        return '\r';
      case 't':
        return '\t';
      default:
        return ch;
    }
  });
}

// ── Writer ────────────────────────────────────────────────────────────────

function pad(indent: number): string {
  return ' '.repeat(indent);
}

function emitMap(map: YamlMap, indent: number, out: string[]): void {
  for (const [key, value] of Object.entries(map)) {
    if (value === undefined) continue;
    emitEntry(key, value, indent, out);
  }
}

function emitEntry(key: string, value: YamlValue, indent: number, out: string[]): void {
  const label = `${pad(indent)}${formatKey(key)}:`;
  if (Array.isArray(value)) {
    if (value.length === 0) {
      out.push(`${label} []`);
      return;
    }
    if (value.every((item) => !Array.isArray(item) && !isMap(item))) {
      out.push(`${label} [${value.map((item) => formatScalar(item as YamlScalar)).join(', ')}]`);
      return;
    }
    out.push(label);
    emitSequence(value, indent + 2, out);
    return;
  }
  if (isMap(value)) {
    if (Object.keys(value).length === 0) {
      out.push(`${label} {}`);
      return;
    }
    out.push(label);
    emitMap(value, indent + 2, out);
    return;
  }
  out.push(`${label} ${formatScalar(value)}`);
}

function emitSequence(items: YamlValue[], indent: number, out: string[]): void {
  for (const item of items) {
    if (isMap(item)) {
      const keys = Object.keys(item).filter((key) => item[key] !== undefined);
      if (keys.length === 0) {
        out.push(`${pad(indent)}- {}`);
        continue;
      }
      const [firstKey, ...restKeys] = keys as [string, ...string[]];
      const firstValue = item[firstKey] as YamlValue;
      if (!Array.isArray(firstValue) && !isMap(firstValue)) {
        out.push(`${pad(indent)}- ${formatKey(firstKey)}: ${formatScalar(firstValue)}`);
      } else {
        out.push(`${pad(indent)}- ${formatKey(firstKey)}:`);
        emitValueBody(firstValue, indent + 2, out);
      }
      for (const key of restKeys) {
        emitEntry(key, item[key] as YamlValue, indent + 2, out);
      }
      continue;
    }
    if (Array.isArray(item)) {
      out.push(`${pad(indent)}-`);
      emitSequence(item, indent + 2, out);
      continue;
    }
    out.push(`${pad(indent)}- ${formatScalar(item)}`);
  }
}

function emitValueBody(value: YamlValue, indent: number, out: string[]): void {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      out.push(`${pad(indent)}[]`);
      return;
    }
    emitSequence(value, indent, out);
    return;
  }
  if (isMap(value)) {
    emitMap(value, indent, out);
    return;
  }
  out.push(`${pad(indent)}${formatScalar(value)}`);
}

function formatKey(key: string): string {
  return needsQuotes(key) ? quote(key) : key;
}

function formatScalar(value: YamlScalar): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  return needsQuotes(value) ? quote(value) : value;
}

function needsQuotes(text: string): boolean {
  if (text === '') return true;
  if (/^\s|\s$/.test(text)) return true;
  if (/[\n\r\t]/.test(text)) return true;
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(text)) return true;
  if (text.includes(': ') || text.includes(' #') || text.endsWith(':')) return true;
  const lowered = text.toLowerCase();
  if (lowered === 'true' || lowered === 'false' || lowered === 'null' || text === '~') return true;
  if (/^[+-]?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/.test(text)) return true;
  return false;
}

function quote(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`;
}
