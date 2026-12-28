/**
 * Tab / Shift+Tab / Enter inside a mermaid source panel.
 *
 * ── Why these keys must be claimed ───────────────────────────────────────
 *
 * `Tab` in a contenteditable means "move focus to the next focusable element",
 * and inside the mermaid panel that element is the 「完成」 button - measured
 * (`scripts/probe/search-panel.mjs`): after Tab, `activeElement` was
 * `mle-source-done` and the source text was untouched. So Tab had to be
 * claimed, and with it Shift+Tab (letting only one of the pair through would
 * move the focus out of the panel on the other).
 *
 * `Enter` has the opposite problem: ProseMirror's default `Enter` SPLITS the
 * textblock, so the mermaid node's content ended up as two blocks with the
 * second one falling outside the fence - the source text looked unchanged
 * while the diagram reported a syntax error. Measured.
 *
 * Leaving Enter to the browser instead (no `preventDefault`, no PM handler)
 * was tried and is worse: a contenteditable's native Enter splits the text
 * node and inserts a `<br>`, and ProseMirror's DOM observer then reads that
 * shape back as a document change. Measured result for a 22-character source
 * with the caret mid-line: the text came out as
 * `flowchart LR\n flowchart LR\n \n A --> B` - duplicated, with the `<br>`
 * turned into a blank line (child nodes `[14, BR, 23]`).
 *
 * So Enter is handled here, as a plain text insertion - which is exactly what the
 * source's newline IS. The node's content is `text*`, so nothing structural
 * happens and the caret simply moves. What is inserted is not a bare `\n` but
 * the newline plus the caret line's own indentation (`newlineIndentAt`):
 * 「回车换行时，继承上一行的缩进」. Without it every line of a diagram body costs
 * an Enter and then a Tab, and inside a `subgraph` / `loop` the indentation is
 * two levels deep, so "one level" would be the wrong amount anyway.
 *
 * ── Scope ────────────────────────────────────────────────────────────────
 *
 * Only a `mermaid` textblock is claimed. Everywhere else Tab keeps its meaning
 * - moving between table cells, sinking a list item, or leaving the editor -
 * because a Tab that silently inserts whitespace into a paragraph is a worse
 * surprise than one that moves the caret.
 *
 * The mermaid node's content is a single text node (`content: 'text*'`), so
 * character `k` of its `textContent` is document position `nodeStart + 1 + k`.
 * That one-to-one mapping is what makes an indentation patch expressible as a
 * plain document edit, and it is why this works on the whole node rather than
 * on a per-line walk.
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

/**
 * Where the selection sits, in character offsets into the block's text.
 *
 * A collapsed caret at a line start still indents that line, so the range is
 * widened to the line by the pure function; here it is only clamped into the
 * text.
 */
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

/**
 * Handle Tab / Shift+Tab / Enter when the selection is inside a mermaid source
 * panel.
 *
 * Returns true when the key was consumed, which is the contract
 * `editorProps.handleKeyDown` expects. Shift+Tab on a line that has nothing
 * left to remove is still consumed: falling through would move the focus out
 * of the panel, and "Shift+Tab threw me onto the toolbar" is the same bug as
 * the unshifted case.
 */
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
