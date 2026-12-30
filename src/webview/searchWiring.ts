/** Search/replace wiring: bridge lifecycle plus the webview-level Ctrl+F / Ctrl+H shortcut. */
import type { Editor } from '@tiptap/core';
import { createSearchBridge } from './searchBridge';

export interface SearchWiring {
  refresh(): void;
  openFind(): void;
  openReplace(): void;
  /** Return true when the event was consumed as a search shortcut. */
  handleKeydown(event: KeyboardEvent): boolean;
}

export function createSearchWiring(getEditor: () => Editor, host: HTMLElement): SearchWiring {
  const bridge = createSearchBridge(getEditor, host);
  return {
    refresh: () => bridge.refresh(),
    openFind: () => bridge.openFind(),
    openReplace: () => bridge.openReplace(),
    handleKeydown(event) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return false;
      const key = event.key.toLowerCase();
      if (key !== 'f' && key !== 'h') return false;
      event.preventDefault();
      event.stopPropagation();
      if (key === 'h') bridge.openReplace();
      else bridge.openFind();
      return true;
    },
  };
}
