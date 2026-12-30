/** Global webview keyboard rules and undo/redo ownership for the editor. */
import type { Editor } from '@tiptap/core';
import type { DocumentSyncController } from './syncController';
import type { SearchWiring } from './searchWiring';
import { hasPreDeleteAnchor, undoRestoringAnchor } from './undoAnchor';

export interface GlobalKeyboardOptions {
  sync: DocumentSyncController;
  searchWiring: SearchWiring;
  runSpellingQuickFix: () => void;
  log: (message: string) => void;
}

export function attachGlobalKeyboard(options: GlobalKeyboardOptions): () => void {
  const handler = (event: KeyboardEvent): void => {
    // Ctrl+S: flush through the barrier, then let VS Code save natively.
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
      event.preventDefault();
      event.stopPropagation();
      options.sync.requestSave();
    }
    // Ctrl+F / Ctrl+H must win over ProseMirror's default keymap; see searchWiring.
    if (options.searchWiring.handleKeydown(event)) return;
    // Ctrl+. / Alt+. = spelling quick fix (fallback for webviews where the key arrives).
    if ((event.ctrlKey || event.metaKey || event.altKey) && (event.key === '.' || event.code === 'Period')) {
      event.preventDefault();
      event.stopPropagation();
      options.log('[quickfix] webview 直接收到 ' + (event.altKey ? 'alt+.' : 'ctrl+.'));
      options.runSpellingQuickFix();
    }
  };
  window.addEventListener('keydown', handler, true);
  return () => window.removeEventListener('keydown', handler, true);
}

function isUndoRedoShortcut(event: KeyboardEvent): boolean {
  const mod = event.ctrlKey || event.metaKey;
  if (!mod) return false;
  const key = event.key.toLowerCase();
  return key === 'z' || (key === 'y' && event.ctrlKey);
}

/** Keep undo/redo in ProseMirror history and restore the pre-delete caret anchor. */
export function attachEditorUndoKeys(editor: Editor): () => void {
  const handler = (event: KeyboardEvent): void => {
    if (!isUndoRedoShortcut(event)) return;
    if (event.defaultPrevented && hasPreDeleteAnchor()) {
      undoRestoringAnchor(editor);
    } else if (!event.defaultPrevented) {
      event.preventDefault();
    }
    event.stopPropagation();
  };
  editor.view.dom.addEventListener('keydown', handler);
  return () => editor.view.dom.removeEventListener('keydown', handler);
}
