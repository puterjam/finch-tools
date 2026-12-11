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

function toggleMarker(view: EditorView, from: number): boolean {
  const marker = view.state.sliceDoc(from, from + 3);
  if (view.state.readOnly || !/^\[[ xX]\]$/.test(marker)) return false;
  view.dispatch({ changes: { from: from + 1, to: from + 2, insert: marker[1] === ' ' ? 'x' : ' ' }, userEvent: 'input.task' });
  return true;
}

class TaskCheckbox extends WidgetType {
  constructor(readonly checked: boolean, readonly markerOffset: number) { super(); }

  eq(other: TaskCheckbox): boolean {
    return this.checked === other.checked && this.markerOffset === other.markerOffset;
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'cm-note-task-box';
    box.checked = this.checked;
    box.disabled = view.state.readOnly;
    box.setAttribute('aria-label', taskCopy('toggle'));
    // A pointer toggle should not steal the text caret. Keyboard activation
    // still uses the native control's click and change behavior.
    box.addEventListener('mousedown', (event) => event.preventDefault());
    box.addEventListener('change', () => {
      const from = view.posAtDOM(box) + this.markerOffset;
      if (!toggleMarker(view, from)) box.checked = this.checked;
    });
    return box;
  }
}

const completed = Decoration.mark({ class: 'cm-note-task-completed' });
function decorate(view: EditorView) {
  const marks: Range<Decoration>[] = [];
  const checkboxes: Range<Decoration>[] = [];
  const seen = new Set<number>();
  const starts = new Set<number>();
  const tree = syntaxTree(view.state);
  for (const range of view.visibleRanges) {
    tree.iterate({ from: range.from, to: range.to, enter(ref) {
      if (ref.name !== 'TaskMarker' || seen.has(ref.from)) return;
      seen.add(ref.from);
      const task = ref.node.parent;
      const item = task?.parent;
      if (task?.name !== 'Task' || item?.name !== 'ListItem') return;
      const itemMark = item.getChild('ListMark');
      // In a bullet list the checkbox is the bullet. Ordered tasks keep
      // their number, and neither quoting nor nesting indentation is lost.
      const start = item.parent?.name === 'BulletList' && itemMark
        && view.state.doc.lineAt(itemMark.from).number === view.state.doc.lineAt(ref.from).number
        ? itemMark.from : ref.from;
      const checked = view.state.sliceDoc(ref.from + 1, ref.from + 2).toLowerCase() === 'x';
      starts.add(start);
      checkboxes.push(Decoration.replace({ widget: new TaskCheckbox(checked, ref.from - start) }).range(start, ref.to));
      if (checked && ref.to < task.to) marks.push(completed.range(ref.to, task.to));
    } });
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

function taskOnLine(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos);
  const tree = ensureSyntaxTree(state, Math.min(state.doc.length, line.to + 1), 50) ?? syntaxTree(state);
  let marker: SyntaxNode | undefined;
  let emptyStart: number | undefined;
  tree.iterate({ from: line.from, to: line.to, enter(ref) {
    if (ref.from < line.from || ref.to > line.to) return;
    if (ref.name === 'TaskMarker') marker = ref.node;
    // A marker without a trailing space may parse as a plain list. Accept
    // it only after a real ListMark, not inside a fence or ordinary prose.
    if (ref.name === 'ListMark' && /^[\t ]+\[[ xX]\][\t ]*$/.test(state.sliceDoc(ref.to, line.to))) {
      emptyStart = ref.from;
    }
  } });
  return { marker, emptyStart };
}

function continueTask(view: EditorView): boolean {
  const { state } = view;
  const cursor = state.selection.main;
  if (!cursor.empty || state.selection.ranges.length !== 1 || state.readOnly) return false;
  const line = state.doc.lineAt(cursor.head);
  const { marker, emptyStart } = taskOnLine(state, cursor.head);
  if (emptyStart !== undefined && cursor.head >= emptyStart) {
    view.dispatch({ changes: { from: emptyStart, to: line.to }, selection: { anchor: emptyStart }, userEvent: 'input' });
    return true;
  }
  if (!marker || cursor.head <= marker.to) return false;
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
      const { marker } = taskOnLine(view.state, view.state.selection.main.head);
      return !!marker && toggleMarker(view, marker.from);
    } },
  ])),
];
