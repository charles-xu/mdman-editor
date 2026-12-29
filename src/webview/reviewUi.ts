/** Review interactions anchored to the editor: add, reveal and open the highlight popover. */
import type { Editor } from '@tiptap/core';
import type { ReviewThreadDto } from '../shared/protocol';
import { showPrompt } from './anchoredPrompt';
import { flashTarget } from './revealFeedback';
import { showReviewPopover } from './reviewPopover';
import { scrollBlockToCenter } from './scrollBlockToCenter';

export interface ReviewUiDeps {
  getEditor(): Editor | undefined;
  host: HTMLElement;
  getThreads(): ReviewThreadDto[];
  postMessage(message: unknown): void;
  toast(message: string): void;
  posAnchor(pos: number): { x: number; y: number } | null;
  sourceAnchors(): number[] | null;
}

export function addReviewAtSelection(deps: ReviewUiDeps, x: number, y: number): void {
  const editor = deps.getEditor();
  if (!editor) return;
  const { from, to } = editor.state.selection;
  if (from === to) {
    deps.toast('请先选中要批注的文字');
    return;
  }
  const start = from;
  const end = to;
  const quote = editor.state.doc.textBetween(start, end, '\n').trim();
  if (!quote) {
    deps.toast('请先选中要批注的文字');
    return;
  }
  const prefix = editor.state.doc.textBetween(Math.max(1, start - 24), start, ' ', ' ').slice(-24);
  const suffix = editor.state.doc.textBetween(end, Math.min(editor.state.doc.content.size, end + 24), ' ', ' ').slice(0, 24);
  let blockIndex = 0;
  editor.state.doc.forEach((_node, offset) => { if (offset < start) blockIndex += 1; });
  const lines = deps.sourceAnchors();
  const line = lines && lines[blockIndex] !== undefined ? lines[blockIndex] - 1 : undefined;
  const anchor = deps.posAnchor(start) ?? { x, y };
  showPrompt({
    x: anchor.x,
    y: anchor.y,
    label: '添加批注',
    placeholder: '输入评审意见',
    okLabel: '添加',
    onSubmit: body => {
      if (!body.trim()) return;
      deps.postMessage({
        type: 'review.add',
        quote,
        blockIndex,
        ...(line !== undefined ? { line } : {}),
        ...(prefix ? { prefix } : {}),
        ...(suffix ? { suffix } : {}),
        body,
      });
    },
    onCancel: () => deps.getEditor()?.commands.focus(),
  });
}

export function revealReviewThread(deps: ReviewUiDeps, id: string): void {
  const editor = deps.getEditor();
  if (!editor) return;
  const thread = deps.getThreads().find(item => item.id === id);
  if (!thread) return;
  const hit = editor.view.dom.querySelector(`.mle-review-hit[data-review-id="${CSS.escape(id)}"]`) as HTMLElement | null;
  if (hit) {
    scrollBlockToCenter(deps.host, hit);
    flashTarget(hit);
    return;
  }
  deps.toast(`未在当前文档中找到批注引用：${thread.anchor.quote.slice(0, 24)}`);
}

/** Attach the click handler that opens the anchored review popover. */
export function attachReviewPopover(deps: ReviewUiDeps): (event: MouseEvent) => void {
  return event => {
    const target = event.target as HTMLElement | null;
    const hit = target?.closest?.('.mle-review-hit') as HTMLElement | null;
    const editor = deps.getEditor();
    if (!hit || !editor) return;
    const id = hit.getAttribute('data-review-id') ?? '';
    const thread = deps.getThreads().find(item => item.id === id);
    if (!thread) return;
    const rect = hit.getBoundingClientRect();
    showReviewPopover(thread, { x: rect.left, y: rect.bottom }, {
      reply: threadId => {
        const anchor = deps.posAnchor(editor.state.selection.from) ?? { x: rect.left, y: rect.bottom };
        showPrompt({
          x: anchor.x,
          y: anchor.y,
          label: '回复批注',
          placeholder: '输入回复内容',
          okLabel: '回复',
          onSubmit: body => {
            if (body.trim()) deps.postMessage({ type: 'review.reply', id: threadId, body });
          },
          onCancel: () => deps.getEditor()?.commands.focus(),
        });
      },
      resolve: threadId => deps.postMessage({ type: 'review.resolve', id: threadId }),
      remove: threadId => deps.postMessage({ type: 'review.delete', id: threadId }),
    });
  };
}
