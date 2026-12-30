/** Undo/redo feedback: scroll the changed block to center and flash its changed range. */
import type { Editor } from '@tiptap/core';
import { blockPosAt, undoChangeFromTransaction, undoVisualTargets } from './undoHighlight';
import { setUndoFlash } from './extensions/searchHighlight';
import { flashChange } from './revealFeedback';
import { scrollBlockToCenter } from './scrollBlockToCenter';

export interface UndoFeedback {
  show(transaction: Parameters<typeof undoChangeFromTransaction>[0]): void;
}

export function createUndoFeedback(
  getEditor: () => Editor | null,
  host: HTMLElement,
  clearJumpFlash: () => void
): UndoFeedback {
  let timer: number | undefined;
  return {
    show(transaction) {
      const editor = getEditor();
      if (!editor) return;
      const change = undoChangeFromTransaction(transaction);
      if (!change) return;
      clearJumpFlash();
      setUndoFlash(editor.view, [change]);
      // Decoration transactions can replace node DOM: dispatch first, then query it.
      const blockPos = blockPosAt(editor.state.doc, change.from);
      const block = editor.view.nodeDOM(blockPos) as HTMLElement | null;
      const visualTargets = undoVisualTargets(editor.view, change.from, change.to);
      if (visualTargets.length > 0) flashChange(visualTargets, 2200);
      scrollBlockToCenter(host, block, 'auto');
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        const current = getEditor();
        if (current) setUndoFlash(current.view, []);
      }, 2200);
    },
  };
}
