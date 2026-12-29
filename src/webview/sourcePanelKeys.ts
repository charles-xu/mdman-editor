/**
 * Tab / Shift+Tab / Enter inside a mermaid source panel: indent with spaces,
 * unindent one level, and insert a newline carrying the current line's indent.
 * Indent width comes from indentWidthFor; Tab and Shift+Tab share it.
 */
import type { EditorView } from '@tiptap/pm/view';
import { TextSelection } from '@tiptap/pm/state';
import { indentLines, indentWidthFor, newlineIndentAt, outdentLines, type LinePatch } from './sourceIndent';

/** The diagram textblock holding the selection, or null. */
function diagramBlockAt(view: EditorView): { start: number; text: string } | null {
  const { $from } = view.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);
    if (node.type.name !== 'mermaid' && node.type.name !== 'plantuml') continue;
    return { start: $from.start(depth), text: node.textContent };
  }
  return null;
}

/** Where the selection sits, in character offsets into the block's text. */
function textOffsets(view: EditorView, start: number, length: number): { from: number; to: number } {
  const { from, to } = view.state.selection;
  return {
    from: Math.max(0, Math.min(length, from - start)),
    to: Math.max(0, Math.min(length, to - start)),
  };
}

function applyPatch(view: EditorView, start: number, patch: LinePatch): void {
  const tr = view.state.tr.insertText(
    patch.replacement,
    start + patch.sliceFrom,
    start + patch.sliceTo
  );
  // `TextSelection.create` rather than a chainable command: the caret must land
  // inside the SAME block, and `Selection.near` would happily jump to a
  // neighbouring block when the patch emptied this one.
  tr.setSelection(TextSelection.create(tr.doc, start + patch.from, start + patch.to));
  view.dispatch(tr);
  view.focus();
}

/** Handle Tab / Shift+Tab / Enter inside a mermaid source panel; false falls through. */
export function handleSourceKey(view: EditorView, event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  // An IME is mid-composition: Enter and Tab there belong to the input method
  // (Enter confirms a Chinese candidate, Tab picks one), not to the source panel.
  // Ours would insert a newline or indentation INTO the text being composed, and
  // the IME would then write its candidate over it - 「回车」 on this machine is
  // both "confirm the candidate" and "new line", and only one of them is wanted.
  //
  // Both signals are read. `event.isComposing` is on the key event itself;
  // `view.composing` is ProseMirror's own flag, set by `compositionstart`, and
  // it is the one PM gates its own key handling on (`dispatchKey` returns false
  // while composing). Reading both means this handler stays silent in exactly
  // the situations PM does - measured: with `compositionstart` dispatched, this
  // returns false, PM handles nothing, and the source is byte-identical; with a
  // bare event carrying `isComposing` and PM unaware, PM's Enter still splits
  // the block, so the two flags really do have to be checked together.
  if (event.isComposing || view.composing) return false;
  const block = diagramBlockAt(view);
  if (!block) return false;

  if (event.key === 'Enter' && !event.shiftKey) {
    // A plain text newline, inserted by us. See the module comment for why the
    // browser's own Enter cannot be allowed to do it: PM's default splits the
    // block, and the native path garbles the text through the DOM observer.
    //
    // The newline carries the caret's line indentation with it
    // (`newlineIndentAt`): 「回车换行时，继承上一行的缩进」. Without it, writing a
    // diagram means pressing Enter and then Tab on every single line - and in a
    // `subgraph` / `loop` body the indentation is two levels deep, so "one
    // level" would be the wrong amount anyway.
    const { from, to } = view.state.selection;
    const insert = newlineIndentAt(block.text, from - block.start);
    const tr = view.state.tr.insertText(insert, from, to);
    tr.setSelection(TextSelection.create(tr.doc, from + insert.length));
    view.dispatch(tr);
    view.focus();
    event.preventDefault();
    return true;
  }

  if (event.key !== 'Tab') return false;

  const { from, to } = textOffsets(view, block.start, block.text.length);
  // Width from the diagram's own OTHER lines (`indentWidthFor`), so a 1-space or
  // 4-space diagram keeps its own width, while a diagram whose only indented line
  // is the one being edited falls back to the default 2. Computed once so Tab and
  // Shift+Tab cannot disagree.
  const width = indentWidthFor(block.text, from, to);
  const patch = event.shiftKey
    ? outdentLines(block.text, from, to, width)
    : indentLines(block.text, from, to, width);
  // Nothing to remove: consumed, but no edit and no caret move. Dispatching an
  // empty transaction would still push a history step.
  if (patch.text === block.text) {
    event.preventDefault();
    return true;
  }
  applyPatch(view, block.start, patch);
  event.preventDefault();
  return true;
}
