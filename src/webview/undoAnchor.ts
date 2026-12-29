/** Undo that returns to where the user was (parked caret + scroll position). */
import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';

interface Anchor {
  /** Document position of the caret before the delete. */
  pos: number;
  /** `scrollTop` of the editor's scroll container before the delete. */
  scrollTop: number;
}

let anchor: Anchor | null = null;

/** The scroll container: `.mle-host` in the real editor, absent in tests. */
function scrollContainer(): HTMLElement | null {
  return document.querySelector('.mle-host') as HTMLElement | null;
}

/** Remember caret + scroll position before a whole-block delete. */
export function rememberPreDeleteAnchor(editor: Editor | undefined): void {
  const selection = editor?.state.selection;
  if (!selection) return;
  anchor = { pos: selection.from, scrollTop: scrollContainer()?.scrollTop ?? 0 };
}

/** Drop any parked anchor (e.g. on external content replacement). */
export function clearPreDeleteAnchor(): void {
  anchor = null;
}

export function hasPreDeleteAnchor(): boolean {
  return anchor !== null;
}

/**
 * Restore the parked caret and scroll position after an undo.
 *
 * Returns true when the anchor was applied. Callers invoke this AFTER
 * ProseMirror has already undone the step (it handles the chord and calls
 * `preventDefault`), so this corrects the view rather than undoing twice.
 */
export function undoRestoringAnchor(editor: Editor | undefined): boolean {
  if (!editor || anchor === null) {
    anchor = null;
    return false;
  }
  const wanted = anchor;
  anchor = null;
  const { doc } = editor.state;

  // Scroll first: the undo already moved the container to the top, and a
  // selection dispatch does not move it back.
  const container = scrollContainer();
  if (container) container.scrollTop = wanted.scrollTop;

  // Then the caret. If the anchor does not fit the restored document (the undo
  // consumed some other step), leave history's own choice alone - clamping it
  // would park the caret at the start, the exact bug this module prevents.
  if (wanted.pos < 1 || wanted.pos > doc.content.size) return false;
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.near(doc.resolve(wanted.pos)))
  );
  // The dispatch above can trigger a scroll-into-view for the new selection;
  // restore the position once more so it cannot win.
  if (container) container.scrollTop = wanted.scrollTop;
  return true;
}