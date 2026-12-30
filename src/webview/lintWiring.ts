/** Document health panel wiring and lint issue jump/highlight behavior. */
import type { Editor } from '@tiptap/core';
import type { LintIssue } from './lint';
import { runLint } from './lint';
import { createLintPanel, type LintPanelHandle } from './lintPanel';
import { blockPosAt } from './undoHighlight';
import { scrollBlockToCenter } from './scrollBlockToCenter';
import { flashTarget } from './revealFeedback';

export interface LintWiringOptions {
  getEditor: () => Editor | null;
  host: HTMLElement;
  flashJumpRange: (range: { from: number; to: number } | null) => void;
  postMessage: (message: unknown) => void;
  refreshToolbar: () => void;
}

export interface LintWiring {
  panel: LintPanelHandle;
  schedule(): void;
  resolvePaths(requestId: string, missing: string[]): void;
  getIssueCount(): number;
}

const BLOCK_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'TD', 'TH', 'TR', 'BLOCKQUOTE', 'PRE']);

function isBlockTarget(el: HTMLElement): boolean {
  return BLOCK_TAGS.has(el.tagName)
    || el.classList.contains('mle-diagram-wrap')
    || el.classList.contains('tableWrapper');
}

export function createLintWiring(options: LintWiringOptions): LintWiring {
  let issueCount = 0;
  let timer: number | undefined;
  const pathWaiters = new Map<string, (missing: string[]) => void>();

  const blockDomAt = (pos: number): HTMLElement | null => {
    const editor = options.getEditor();
    if (!editor) return null;
    try {
      const { node } = editor.view.domAtPos(pos);
      let el: HTMLElement | null = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
      while (el && el !== editor.view.dom) {
        if (isBlockTarget(el)) return el;
        el = el.parentElement;
      }
    } catch {
      // fall through to top-level fallback
    }
    const blockPos = blockPosAt(editor.state.doc, pos);
    return editor.view.nodeDOM(blockPos) as HTMLElement | null;
  };

  const jumpToIssue = (issue: LintIssue): void => {
    const editor = options.getEditor();
    if (!editor) return;
    const from = issue.from ?? issue.pos;
    const to = issue.to ?? from;
    if (issue.inline && to > from) options.flashJumpRange({ from, to });
    else options.flashJumpRange(null);
    let target: HTMLElement | null = null;
    if (!issue.inline) {
      const exactDom = editor.view.nodeDOM(from) as HTMLElement | null;
      if (exactDom && exactDom.nodeType === Node.ELEMENT_NODE && isBlockTarget(exactDom)) target = exactDom;
    }
    if (!target) target = blockDomAt(from);
    if (target && target.nodeType === Node.ELEMENT_NODE) {
      scrollBlockToCenter(options.host, target);
      flashTarget(target);
    }
  };

  const checkMissingPaths = (paths: string[]): Promise<string[]> => {
    return new Promise(resolve => {
      const id = `lint-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      pathWaiters.set(id, resolve);
      options.postMessage({ type: 'lint.checkPaths', requestId: id, paths });
      window.setTimeout(() => {
        if (pathWaiters.delete(id)) resolve([]);
      }, 3000);
    });
  };

  const panel = createLintPanel(options.getEditor, jumpToIssue, checkMissingPaths);

  return {
    panel,
    schedule() {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        const editor = options.getEditor();
        if (!editor) return;
        issueCount = runLint(editor).length;
        if (panel.isOpen()) panel.refresh();
        options.refreshToolbar();
      }, 500);
    },
    resolvePaths(requestId, missing) {
      const done = pathWaiters.get(requestId);
      if (!done) return;
      pathWaiters.delete(requestId);
      done(missing);
    },
    getIssueCount: () => issueCount,
  };
}
