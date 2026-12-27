// Terminal output sanitizing so link text looks the same as in a system
// terminal:
// 1. xterm.js forces every OSC 8 hyperlink to the DASHED underline style
//    (`ExtendedAttrs.underlineStyle` returns DASHED whenever a cell carries a
//    urlId), while system terminals draw a solid underline. CLIs such as agy
//    wrap clickable paths in OSC 8 links, so the whole terminal looked dotted.
//    Strip OSC 8 sequences — Finch's own link handling (Ctrl/Cmd + click) takes
//    over from the visible text.
// 2. xterm.js also draws SGR styled underlines faithfully (4:3 curly, 4:4
//    dotted, 4:5 dashed) that system terminals ignore in favor of a solid line.
//    Rewrite those to a plain single underline.

const STYLED_UNDERLINE = /^4:([0-9]+)(?::.*)?$/;
// OSC 8 syntax: ESC ] 8 ; params ; URI (BEL or ESC \). Params/URI never contain
// ESC or BEL, so the body can be matched greedily up to the terminator.
const OSC8_HYPERLINK = /\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)/g;

export function stripOsc8Hyperlinks(text: string): string {
  if (!text.includes('\x1b]8;')) return text;
  return text.replace(OSC8_HYPERLINK, '');
}

export function rewriteUnderlineStyles(text: string): string {
  if (!text.includes(':')) return text;
  return text.replace(/\x1b\[([0-9;:]*)m/g, (sequence, params: string) => {
    if (!params.includes(':')) return sequence;
    let changed = false;
    const rewritten = params.split(';').map((param) => {
      const match = STYLED_UNDERLINE.exec(param);
      if (!match || match[1] === '0') return param;
      changed = true;
      return '4';
    });
    return changed ? `\x1b[${rewritten.join(';')}m` : sequence;
  });
}

export function sanitizeTerminalOutput(text: string): string {
  return rewriteUnderlineStyles(stripOsc8Hyperlinks(text));
}

// Whether `tail` (text starting at the last ESC) is an incomplete escape
// sequence that must wait for the next chunk before it can be processed.
function isIncompleteEscape(tail: string): boolean {
  if (tail === '\x1b') return true;
  if (/^\x1b\[[0-9;:]*$/.test(tail)) return true;
  if (tail.startsWith('\x1b]')) {
    const rest = tail.slice(2);
    // OSC terminates with BEL or ST (ESC \).
    return !rest.includes('\x07') && !rest.includes('\x1b\\');
  }
  return false;
}

// PTY output arrives in arbitrary chunks, so an escape sequence can be split
// across two writes. Hold the incomplete tail until the rest arrives.
export class UnderlineNormalizer {
  private carry = '';
  private readonly flush: (text: string) => void;

  constructor(flush: (text: string) => void) {
    this.flush = flush;
  }

  push(chunk: string): void {
    const data = this.carry + chunk;
    this.carry = '';
    const escapeAt = data.lastIndexOf('\x1b');
    if (escapeAt !== -1) {
      const tail = data.slice(escapeAt);
      if (isIncompleteEscape(tail)) {
        this.carry = tail;
        this.write(data.slice(0, escapeAt));
        return;
      }
    }
    this.write(data);
  }

  // Flush a dangling escape sequence when the stream pauses on it.
  drain(): void {
    if (!this.carry) return;
    const carry = this.carry;
    this.carry = '';
    this.flush(carry);
  }

  private write(text: string): void {
    if (text) this.flush(sanitizeTerminalOutput(text));
  }
}
