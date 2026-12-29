/** Anchored popover for clicking a review highlight. */
import { button, el } from './dom';
import type { ReviewThreadDto } from '../shared/protocol';

let active: { el: HTMLElement; cleanup: () => void } | null = null;

function close(): void {
  if (!active) return;
  active.cleanup();
  active.el.remove();
  active = null;
}

export function closeReviewPopover(): void {
  close();
}

export function isReviewPopoverOpen(): boolean {
  return active !== null;
}

export function showReviewPopover(
  thread: ReviewThreadDto,
  anchor: { x: number; y: number },
  actions: { reply(id: string): void; resolve(id: string): void; remove(id: string): void }
): void {
  close();
  const box = el('div', 'mle-review-popover');
  box.setAttribute('role', 'dialog');
  const head = el('div', 'mle-review-popover-head');
  head.append(el('span', 'mle-review-popover-title', thread.anchor.quote || '批注'));
  const closeBtn = button('mle-review-popover-close', '×', () => close());
  closeBtn.setAttribute('aria-label', '关闭批注');
  head.appendChild(closeBtn);
  box.appendChild(head);
  for (const comment of thread.comments) {
    const row = el('div', 'mle-review-comment');
    row.append(el('div', 'mle-review-comment-meta', `${comment.author} · ${comment.createdAt.slice(0, 10)}`));
    row.append(el('div', 'mle-review-comment-body', comment.body));
    box.appendChild(row);
  }
  const actionsRow = el('div', 'mle-review-popover-actions');
  actionsRow.append(
    button('mle-review-action', '回复', () => actions.reply(thread.id)),
    button('mle-review-action', thread.status === 'open' ? '解决' : '重新打开', () => actions.resolve(thread.id)),
    button('mle-review-action is-danger', '删除', () => actions.remove(thread.id))
  );
  box.appendChild(actionsRow);
  document.body.appendChild(box);
  const rect = box.getBoundingClientRect();
  const pad = 8;
  const left = Math.max(pad, Math.min(anchor.x, window.innerWidth - rect.width - pad));
  const top = anchor.y + 8 + rect.height <= window.innerHeight ? anchor.y + 8 : Math.max(pad, anchor.y - rect.height - 8);
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;
  const onDown = (event: MouseEvent): void => {
    if (box.contains(event.target as Node)) return;
    close();
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };
  document.addEventListener('mousedown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  const cleanup = (): void => {
    document.removeEventListener('mousedown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
  };
  active = { el: box, cleanup };
}
