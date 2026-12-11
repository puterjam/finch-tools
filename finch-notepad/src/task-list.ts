import { insertNewlineContinueMarkup } from '@codemirror/lang-markdown';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { Prec, type EditorState, type Range } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view';

export function taskCopy(key: 'list' | 'toggle'): string {
  const chinese = document.documentElement.lang.startsWith('zh');
  if (key === 'list') return chinese ? '待办清单' : 'Task list';
  return chinese ? '切换待办完成状态' : 'Toggle task completion';
}

type TaskState = 'open' | 'done' | 'cancelled';

const stateOf = (ch: string): TaskState => (ch === '-' ? 'cancelled' : ch === ' ' ? 'open' : 'done');
const markOf = (state: TaskState): string => (state === 'cancelled' ? '-' : state === 'done' ? 'x' : ' ');

function setState(view: EditorView, from: number, next: TaskState): boolean {
  const marker = view.state.sliceDoc(from, from + 3);
  if (view.state.readOnly || !/^\[[ xX-]\]$/.test(marker)) return false;
  view.dispatch({ changes: { from: from + 1, to: from + 2, insert: markOf(next) }, userEvent: 'input.task' });
  return true;
}

/** Clicking cycles open ↔ done; a cancelled task reopens on click. */
const nextOnClick = (state: TaskState): TaskState => (state === 'open' ? 'done' : 'open');
/** Mod-Enter cycles all three, so `[-]` is reachable without typing it. */
const nextOnCycle = (state: TaskState): TaskState =>
  (state === 'open' ? 'done' : state === 'done' ? 'cancelled' : 'open');

class TaskCheckbox extends WidgetType {
  constructor(readonly state: TaskState, readonly markerOffset: number) { super(); }

  eq(other: TaskCheckbox): boolean {
    return this.state === other.state && this.markerOffset === other.markerOffset;
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'cm-note-task-box';
    box.dataset.taskState = this.state;
    box.checked = this.state === 'done';
    // A cancelled task reads as "no longer planned": a dash inside the box,
    // which is the native indeterminate glyph, not a second check mark.
    box.indeterminate = this.state === 'cancelled';
    box.disabled = view.state.readOnly;
    box.setAttribute('aria-label', taskCopy('toggle'));
    // A pointer toggle should not steal the text caret. Keyboard activation
    // still uses the native control's click and change behavior.
    box.addEventListener('mousedown', (event) => event.preventDefault());
    box.addEventListener('change', () => {
      const from = view.posAtDOM(box) + this.markerOffset;
      if (!setState(view, from, nextOnClick(this.state))) {
        box.checked = this.state === 'done';
        box.indeterminate = this.state === 'cancelled';
      }
    });
    return box;
  }
}

interface TaskHit {
  /** Where the checkbox starts: the bullet/`-` of the list, else the marker. */
  start: number;
  markerFrom: number;
  markerTo: number;
  /** End of the task text, for the strike-through. */
  textTo: number;
  state: TaskState;
}

/** A marker that opens the line on its own: `[ ] buy milk`, no list dash. */
const BARE_TASK = /^[\t ]{0,4}\[([ xX-])\](?=[\t ]|$)/;

/** True for a line that starts with a bare task marker (no list dash). */
export function isBareTaskLine(text: string): boolean {
  return BARE_TASK.test(text);
}

/** True inside a fenced/indented code block, where `[ ]` is literal. */
function insideCode(state: EditorState, pos: number): boolean {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1);
  while (node) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return true;
    node = node.parent;
  }
  return false;
}

function collectTasks(view: EditorView): TaskHit[] {
  const hits: TaskHit[] = [];
  const seen = new Set<number>();
  const tree = syntaxTree(view.state);
  const push = (hit: TaskHit) => {
    if (seen.has(hit.markerFrom)) return;
    seen.add(hit.markerFrom);
    hits.push(hit);
  };
  for (const range of view.visibleRanges) {
    tree.iterate({ from: range.from, to: range.to, enter: (ref) => {
      const line = view.state.doc.lineAt(ref.from);
      const item = ref.node.parent;
      if (ref.name === 'ListMark') {
        // GFM only knows `[ ]` and `[x]`, so `- [-]` parses as a plain
        // paragraph. Recognise it from a real ListMark instead — never from a
        // regex over the raw line, which would also match inside a fence.
        if (item?.name !== 'ListItem') return;
        const rest = view.state.sliceDoc(ref.to, line.to);
        const cancelled = /^[\t ]\[-\](?=[\t ]|$)/.exec(rest);
        if (!cancelled) return;
        const markerFrom = ref.to + cancelled[0].length - 3;
        push({ start: ref.from, markerFrom, markerTo: markerFrom + 3, textTo: Math.min(item.to, line.to), state: 'cancelled' });
        return;
      }
      if (ref.name !== 'TaskMarker') return;
      const task = item;
      const listItem = task?.parent;
      if (task?.name !== 'Task' || listItem?.name !== 'ListItem') return;
      const itemMark = listItem.getChild('ListMark');
      // In a bullet list the checkbox is the bullet. Ordered tasks keep their
      // number, and neither quoting nor nesting indentation is lost.
      const start = listItem.parent?.name === 'BulletList' && itemMark
        && view.state.doc.lineAt(itemMark.from).number === line.number
        ? itemMark.from : ref.from;
      const state = stateOf(view.state.sliceDoc(ref.from + 1, ref.from + 2).toLowerCase());
      // Strike only the marker's own line. A list item swallows the lines
      // below it as lazy continuation, so `task.to` would also strike the
      // next, independent tasks written without a blank line between them.
      push({ start, markerFrom: ref.from, markerTo: ref.to, textTo: Math.min(task.to, line.to), state });
    } });
  }
  // Bare markers: quick notes are often written as `[ ] something` without
  // turning the line into a Markdown list, so accept that shape too.
  for (const range of view.visibleRanges) {
    const first = view.state.doc.lineAt(range.from).number;
    const last = view.state.doc.lineAt(range.to).number;
    for (let number = first; number <= last; number++) {
      const line = view.state.doc.line(number);
      const match = BARE_TASK.exec(line.text);
      if (!match) continue;
      const markerFrom = line.from + match[0].length - 3;
      if (seen.has(markerFrom) || insideCode(view.state, markerFrom)) continue;
      push({ start: markerFrom, markerFrom, markerTo: markerFrom + 3, textTo: line.to, state: stateOf(match[1].toLowerCase()) });
    }
  }
  return hits;
}

const completed = Decoration.mark({ class: 'cm-note-task-completed' });
const cancelled = Decoration.mark({ class: 'cm-note-task-cancelled' });

function decorate(view: EditorView) {
  const marks: Range<Decoration>[] = [];
  const checkboxes: Range<Decoration>[] = [];
  const starts = new Set<number>();
  for (const hit of collectTasks(view)) {
    starts.add(hit.start);
    checkboxes.push(Decoration.replace({
      widget: new TaskCheckbox(hit.state, hit.markerFrom - hit.start),
    }).range(hit.start, hit.markerTo));
    if (hit.state !== 'open' && hit.markerTo < hit.textTo) {
      marks.push((hit.state === 'cancelled' ? cancelled : completed).range(hit.markerTo, hit.textTo));
    }
  }
  return { all: Decoration.set([...checkboxes, ...marks], true), atomic: Decoration.set(checkboxes, true), starts };
}

const taskWidgets = ViewPlugin.fromClass(class {
  ranges;
  constructor(view: EditorView) { this.ranges = decorate(view); }
  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.ranges = decorate(update.view);
    }
  }
}, { decorations: (plugin) => plugin.ranges.all });

export function hasTaskCheckboxAt(view: EditorView, pos: number): boolean {
  return view.plugin(taskWidgets)?.ranges.starts.has(pos) ?? false;
}

interface LineTask { markerFrom?: number; markerTo?: number; emptyStart?: number; bare?: boolean }

function taskOnLine(state: EditorState, pos: number): LineTask {
  const line = state.doc.lineAt(pos);
  const tree = ensureSyntaxTree(state, Math.min(state.doc.length, line.to + 1), 50) ?? syntaxTree(state);
  const found: LineTask = {};
  tree.iterate({ from: line.from, to: line.to, enter(ref) {
    if (ref.from < line.from || ref.to > line.to) return;
    if (ref.name === 'TaskMarker') {
      found.markerFrom = ref.from;
      found.markerTo = ref.to;
    }
    if (ref.name !== 'ListMark') return;
    const rest = state.sliceDoc(ref.to, line.to);
    // Same recognition as the renderer: `[-]` after a real ListMark.
    const cancelled = /^[\t ]\[-\](?=[\t ]|$)/.exec(rest);
    if (cancelled) {
      found.markerFrom = ref.to + cancelled[0].length - 3;
      found.markerTo = found.markerFrom + 3;
    }
    // A marker with no task text may parse as a plain list. Accept it only
    // after a real ListMark, not inside a fence or ordinary prose.
    if (/^[\t ]\[[ xX-]\][\t ]*$/.test(rest)) found.emptyStart = ref.from;
  } });
  if (found.markerFrom !== undefined) return found;
  const bare = BARE_TASK.exec(line.text);
  if (!bare || insideCode(state, line.from)) return found;
  found.markerFrom = line.from + bare[0].length - 3;
  found.markerTo = found.markerFrom + 3;
  found.bare = true;
  if (/^\[[ xX-]\][\t ]*$/.test(line.text)) found.emptyStart = found.markerFrom;
  return found;
}

function continueTask(view: EditorView): boolean {
  const { state } = view;
  const cursor = state.selection.main;
  if (!cursor.empty || state.selection.ranges.length !== 1 || state.readOnly) return false;
  const line = state.doc.lineAt(cursor.head);
  const { markerFrom, markerTo, emptyStart, bare } = taskOnLine(state, cursor.head);
  if (emptyStart !== undefined && cursor.head >= emptyStart) {
    view.dispatch({ changes: { from: emptyStart, to: line.to }, selection: { anchor: emptyStart }, userEvent: 'input' });
    return true;
  }
  if (markerFrom === undefined || markerTo === undefined || cursor.head <= markerTo) return false;
  if (bare) {
    // No list markup to continue, so open the next line with the same shape.
    const insert = `\n[ ] `;
    view.dispatch({
      changes: { from: cursor.head, insert },
      selection: { anchor: cursor.head + insert.length },
      scrollIntoView: true,
      userEvent: 'input',
    });
    return true;
  }
  return insertNewlineContinueMarkup({ state, dispatch(tr) {
    const pos = tr.newSelection.main.head;
    const prefix = tr.newDoc.sliceString(tr.newDoc.lineAt(pos).from, pos);
    // CodeMirror already continues most bullet tasks, but ordered tasks
    // get only the number. Add the marker in the same undo transaction.
    if (/\[ \][\t ]+$/.test(prefix)) {
      view.dispatch(tr);
    } else {
      const markerText = '[ ] ';
      view.dispatch(state.update({ changes: tr.changes, selection: tr.selection, effects: tr.effects }, {
        changes: { from: pos, insert: markerText }, selection: { anchor: pos + markerText.length },
        sequential: true, scrollIntoView: true, userEvent: 'input',
      }));
    }
  } });
}

export const markdownTaskList = [
  taskWidgets,
  EditorView.atomicRanges.of((view) => view.plugin(taskWidgets)?.ranges.atomic ?? Decoration.none),
  // Match the Markdown keymap's precedence and register ours first.
  // Autocomplete remains higher so Enter can still accept slash commands.
  Prec.high(keymap.of([
    { key: 'Enter', run: continueTask },
    { key: 'Mod-Enter', run: (view) => {
      const { markerFrom } = taskOnLine(view.state, view.state.selection.main.head);
      if (markerFrom === undefined) return false;
      const state = stateOf(view.state.sliceDoc(markerFrom + 1, markerFrom + 2).toLowerCase());
      return setState(view, markerFrom, nextOnCycle(state));
    } },
  ])),
];
