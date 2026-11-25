/**
 * Dataview's inline field syntax — `Key:: Value` inside the note body.
 *
 * v0.1.0 reads these and shows them in the record detail (a separate
 * read-only section); editing them is deferred because rewriting prose is
 * riskier than rewriting frontmatter. Parsing therefore never mutates the
 * body — it only reports what it found, with line numbers so the panel can
 * point at the exact line.
 */

export interface InlineField {
  /** Field name as written (trimmed, case preserved). */
  key: string;
  /** Raw value text after `::`, trimmed. */
  value: string;
  /** 1-based line number within the body (not the whole file). */
  line: number;
}

/** `Key:: Value`, `- Key:: Value`, `- [ ] Key:: Value` — the forms Dataview reads. */
const INLINE_FIELD = /^\s*(?:[-*+]\s+)?(?:\[[^\]]{0,4}\]\s+)?([^:\n]+?)::(?!:)\s*(.*)$/;

export function parseInlineFields(body: string): InlineField[] {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const out: InlineField[] = [];
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] as string;
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = (fenceMatch[1] as string)[0] as string;
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const match = INLINE_FIELD.exec(line);
    if (!match) continue;
    const key = (match[1] as string).trim();
    if (!key || /[`*_[\]]/.test(key)) continue;
    out.push({ key, value: (match[2] as string).trim(), line: i + 1 });
  }
  return out;
}

/** Inline fields as a plain map, last one wins (Dataview semantics). */
export function inlineFieldMap(fields: readonly InlineField[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of fields) out[field.key] = field.value;
  return out;
}
