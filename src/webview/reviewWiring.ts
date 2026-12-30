/** Review panel/popover wiring for the webview. */
import type { Editor } from '@tiptap/core';
import type { ReviewThreadDto } from '../shared/protocol';
import { createReviewPanel, type ReviewPanelHandle } from './reviewPanel';
import { orderReviewThreads } from './review';
import { attachReviewPopover, revealReviewThread, type ReviewUiDeps } from './reviewUi';

export interface ReviewWiringOptions {
  getEditor: () => Editor | null | undefined;
  host: HTMLElement;
  getThreads: () => ReviewThreadDto[];
  postMessage: (message: unknown) => void;
  toast: (message: string, anchor?: { x: number; y: number }, ms?: number) => void;
  posAnchor: (pos: number) => { x: number; y: number } | null;
  sourceAnchors: () => number[] | null;
}

export interface ReviewWiring {
  uiDeps: ReviewUiDeps;
  panel: ReviewPanelHandle;
  reveal(id: string): void;
  attach(): void;
}

export function createReviewWiring(options: ReviewWiringOptions): ReviewWiring {
  const uiDeps: ReviewUiDeps = {
    getEditor: () => options.getEditor() ?? undefined,
    host: options.host,
    getThreads: options.getThreads,
    postMessage: options.postMessage,
    toast: options.toast,
    posAnchor: options.posAnchor,
    sourceAnchors: options.sourceAnchors,
  };
  const panel = createReviewPanel(
    () => {
      const editor = options.getEditor();
      const threads = options.getThreads();
      return editor ? orderReviewThreads(editor.state.doc, threads) : threads.slice();
    },
    {
      jump: id => revealReviewThread(uiDeps, id),
      reply: (id, body) => options.postMessage({ type: 'review.reply', id, body }),
      edit: (threadId, commentId, body) =>
        options.postMessage({ type: 'review.edit', threadId, commentId, body }),
      resolve: id => options.postMessage({ type: 'review.resolve', id }),
      remove: id => options.postMessage({ type: 'review.delete', id }),
    }
  );
  return {
    uiDeps,
    panel,
    reveal: id => revealReviewThread(uiDeps, id),
    attach: () => options.host.addEventListener('click', attachReviewPopover(uiDeps)),
  };
}
