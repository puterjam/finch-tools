// Link detection for terminal output. Shared by the panel (to draw hover
// underlines and dispatch clicks) and by the Node-side smoke test (so the
// heuristics can be exercised without a browser).

export type LinkTarget =
  | { kind: 'url'; value: string }
  | { kind: 'path'; value: string };

export interface LinkMatch {
  start: number;
  end: number;
  target: LinkTarget;
}

// Plain web URLs, with or without a scheme. The trailing punctuation cleanup
// below is what keeps a sentence's ".", ")" or "," out of the address.
const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s<>"'`\u0000-\u001f]{2,}/g;
const TRAILING_PUNCTUATION = /[.,;:!?'"]+$/;
const BRACKET_PAIRS: ReadonlyArray<readonly [string, string]> = [['(', ')'], ['[', ']'], ['{', '}']];

// Paths may only contain characters that do not need shell quoting. Anything
// with whitespace is left alone rather than guessing where it ends.
const PATH_SEGMENT = String.raw`[A-Za-z0-9_@%+=.,~-]+`;
const WINDOWS_PATH = String.raw`[A-Za-z]:[\\/][^\s"'\x60<>|*?\u0000-\u001f]+`;
const UNIX_PATH = String.raw`(?:~|\.{1,2})?(?:\/${PATH_SEGMENT})+\/?`;
const RELATIVE_PATH = String.raw`[A-Za-z0-9_@%+=~-][A-Za-z0-9_@%+=.,~-]*(?:\/${PATH_SEGMENT})+\/?`;
const PATH_PATTERN = new RegExp(`${WINDOWS_PATH}|${UNIX_PATH}|${RELATIVE_PATH}`, 'g');
// A trailing ":line" or ":line:column" is editor notation, not part of the path.
const POSITION_SUFFIX = /:\d+(?::\d+)?$/;

function occurrences(text: string, character: string): number {
  let count = 0;
  for (const char of text) if (char === character) count += 1;
  return count;
}

// Shells and log lines love to wrap or follow a URL/path with punctuation, and
// that trailing noise is almost never part of the address.
export function tidyLink(raw: string): string {
  let value = raw.replace(TRAILING_PUNCTUATION, '');
  let trimming = true;
  while (trimming) {
    trimming = false;
    for (const [open, close] of BRACKET_PAIRS) {
      if (value.endsWith(close) && occurrences(value, open) < occurrences(value, close)) {
        value = value.slice(0, -1).replace(TRAILING_PUNCTUATION, '');
        trimming = true;
      }
    }
  }
  return value;
}

function isPlausiblePath(value: string): boolean {
  if (!value) return false;
  const absolute = value.startsWith('/')
    || value.startsWith('~/')
    || value.startsWith('./')
    || value.startsWith('../')
    || /^[A-Za-z]:[\\/]/.test(value)
    || value.startsWith('\\\\');
  if (absolute) return value.length > 1;
  const withoutPosition = value.replace(POSITION_SUFFIX, '');
  if (!withoutPosition.includes('/') && !withoutPosition.includes('\\')) return false;
  if (withoutPosition.endsWith('/') || withoutPosition.endsWith('\\')) return true;
  const last = withoutPosition.split(/[\\/]/).pop() ?? '';
  // Bare "a/b" is too ambiguous (units, ratios); require a file extension.
  return /\.[A-Za-z][A-Za-z0-9_-]{0,15}$/.test(last);
}

export function findLinks(text: string): LinkMatch[] {
  const matches: LinkMatch[] = [];
  const urlRanges: Array<readonly [number, number]> = [];
  for (const match of text.matchAll(URL_PATTERN)) {
    if (typeof match.index !== 'number') continue;
    const url = tidyLink(match[0]);
    if (url.length < 5) continue;
    const start = match.index;
    const end = start + url.length;
    urlRanges.push([start, end]);
    matches.push({
      start,
      end,
      target: { kind: 'url', value: /^www\./i.test(url) ? `https://${url}` : url },
    });
  }
  for (const match of text.matchAll(PATH_PATTERN)) {
    if (typeof match.index !== 'number') continue;
    const start = match.index;
    const value = tidyLink(match[0]);
    if (!value) continue;
    const end = start + value.length;
    if (urlRanges.some(([from, to]) => start < to && end > from)) continue;
    if (!isPlausiblePath(value)) continue;
    matches.push({ start, end, target: { kind: 'path', value } });
  }
  matches.sort((a, b) => a.start - b.start);
  return matches;
}
