/**
 * RFC 4180 CSV, small and dependency-free.
 *
 * Round-tripping matters more than speed here: an export that Excel opens and
 * re-saves must import back to the same values, so quoting is conservative and
 * a lone `\r` never silently becomes a row break.
 */

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const source = text.replace(/\r\n?/g, '\n');
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
        continue;
      }
      field += ch;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      continue;
    }
    if (ch === ',') {
      row.push(field);
      field = '';
      continue;
    }
    if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      continue;
    }
    field += ch;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // Drop the trailing empty row an ending newline produces.
  return rows.filter((entry, index) => index < rows.length - 1 || entry.some((cell) => cell !== ''));
}

export function stringifyCsv(rows: readonly (readonly (string | number | boolean | null)[])[]): string {
  return `${rows.map((row) => row.map(formatCell).join(',')).join('\n')}\n`;
}

function formatCell(value: string | number | boolean | null): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (/[",\n\r]/.test(text) || /^\s|\s$/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/** CSV text → `{ header, rows }` with a stable, non-empty header. */
export function readCsvTable(text: string): { header: string[]; rows: string[][] } {
  const table = parseCsv(text);
  const header = (table.shift() ?? []).map((cell, index) => cell.trim() || `column${index + 1}`);
  return { header, rows: table };
}
