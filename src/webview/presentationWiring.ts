/** Selection/scroll persistence, zoom state and table layout scheduling. */
import type { Editor } from '@tiptap/core';
import {
  clampSelection,
  isRestorable,
  makePresentationState,
  mergeState,
  parsePresentationState,
} from './presentationState';
import { createZoomController, type ZoomController } from './zoomController';
import { syncTableLayout } from './tableSticky';

export interface PresentationStorage {
  getState<T>(): T | undefined;
  setState<T>(state: T): void | Thenable<void>;
}

export interface PresentationWiringOptions {
  storage: PresentationStorage;
  host: HTMLElement;
  getEditor: () => Editor | null | undefined;
  getDocumentVersion: () => number;
  onZoomChange: () => void;
}

export interface PresentationWiring {
  zoom: ZoomController;
  persist(): void;
  flush(): void;
  restore(): void;
  scheduleTableLayout(): void;
}

export function createPresentationWiring(options: PresentationWiringOptions): PresentationWiring {
  const zoom = createZoomController({
    storage: options.storage,
    host: options.host,
    getEditor: () => options.getEditor() ?? undefined,
    onChange: options.onZoomChange,
  });

  let stateTimer: number | undefined;
  let lastStateWrite = 0;
  const STATE_PERSIST_INTERVAL_MS = 150;

  const write = (): void => {
    const editor = options.getEditor();
    if (!editor) return;
    const { from, to } = editor.state.selection;
    // Merge instead of replacing: spelling/toolbar/zoom share the same state bag.
    void options.storage.setState(
      mergeState(
        options.storage.getState<unknown>(),
        makePresentationState(options.getDocumentVersion(), { from, to }, options.host.scrollTop)
      )
    );
  };

  const persist = (): void => {
    const now = Date.now();
    const elapsed = now - lastStateWrite;
    if (elapsed >= STATE_PERSIST_INTERVAL_MS) {
      lastStateWrite = now;
      if (stateTimer !== undefined) {
        window.clearTimeout(stateTimer);
        stateTimer = undefined;
      }
      write();
      return;
    }
    if (stateTimer !== undefined) return;
    stateTimer = window.setTimeout(() => {
      stateTimer = undefined;
      lastStateWrite = Date.now();
      write();
    }, STATE_PERSIST_INTERVAL_MS - elapsed);
  };

  const flush = (): void => {
    if (stateTimer !== undefined) {
      window.clearTimeout(stateTimer);
      stateTimer = undefined;
    }
    lastStateWrite = Date.now();
    write();
  };

  const restore = (): void => {
    const parsed = parsePresentationState(options.storage.getState<unknown>());
    const editor = options.getEditor();
    if (!parsed || !editor) return;
    if (!isRestorable(parsed, options.getDocumentVersion())) return;
    editor.commands.setTextSelection(clampSelection(parsed.selection, editor.state.doc.content.size));
    // A second correction on the next frame: images/diagrams resize after layout.
    requestAnimationFrame(() => {
      options.host.scrollTop = parsed.scrollTop;
    });
    options.host.scrollTop = parsed.scrollTop;
  };

  options.host.addEventListener('scroll', persist, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flush();
  });
  window.addEventListener('pagehide', flush);

  let tableLayoutTimer: number | undefined;
  const scheduleTableLayout = (): void => {
    if (tableLayoutTimer !== undefined) return;
    tableLayoutTimer = window.setTimeout(() => {
      tableLayoutTimer = undefined;
      syncTableLayout(options.host);
    }, 120);
  };
  window.addEventListener('resize', scheduleTableLayout);

  return { zoom, persist, flush, restore, scheduleTableLayout };
}
