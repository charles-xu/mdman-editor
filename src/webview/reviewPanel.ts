/** Word-like right-side review pane: list, jump, reply, edit, resolve and delete threads. */
import { button, el } from './dom';
import type { ReviewThreadDto } from '../shared/protocol';

export interface ReviewPanelActions {
  jump(id: string): void;
  reply(id: string, body: string): void;
  edit(threadId: string, commentId: string, body: string): void;
  resolve(id: string): void;
  remove(id: string): void;
}

export interface ReviewPanelHandle {
  isOpen(): boolean;
  open(): void;
  close(): void;
  toggle(): void;
  refresh(): void;
}

export function createReviewPanel(
  getThreads: () => ReviewThreadDto[],
  actions: ReviewPanelActions
): ReviewPanelHandle {
  const root = el('div', 'mle-review-panel');
  root.hidden = true;
  const head = el('div', 'mle-review-panel-head');
  const title = el('span', 'mle-review-panel-title', '批注');
  const closeBtn = button('mle-review-panel-close', '×', () => close());
  closeBtn.setAttribute('aria-label', '关闭批注面板');
  head.append(title, closeBtn);
  const list = el('div', 'mle-review-panel-list');
  root.append(head, list);
  const host = document.getElementById('live-editor') ?? document.body;
  host.appendChild(root);
  let opened = false;

  const stop = (event: Event): void => { event.stopPropagation(); };

  const render = (): void => {
    const threads = getThreads().slice();
    const scrollTop = list.scrollTop;
    title.textContent = threads.length ? `批注（${threads.length}）` : '批注';
    list.replaceChildren();
    list.scrollTop = scrollTop;
    if (threads.length === 0) {
      list.appendChild(el('div', 'mle-review-panel-empty', '当前文档没有批注。选中文字后右键「添加批注…」。'));
      return;
    }
    for (const thread of threads) {
      const item = el('div', `mle-review-panel-item${thread.status === 'resolved' ? ' is-resolved' : ''}`);
      item.addEventListener('click', event => {
        const target = event.target as HTMLElement | null;
        if (target?.closest('button, input, textarea')) return;
        actions.jump(thread.id);
      });

      const headRow = el('div', 'mle-review-panel-meta');
      headRow.append(
        el('span', `mle-review-status${thread.status === 'resolved' ? ' is-resolved' : ''}`, thread.status === 'open' ? '未解决' : '已解决'),
        el('span', 'mle-review-author', thread.author)
      );
      const actionsRow = el('span', 'mle-review-panel-actions');
      const resolveBtn = button('mle-review-mini', thread.status === 'open' ? '解决' : '重新打开', event => {
        stop(event); actions.resolve(thread.id);
      });
      const deleteBtn = button('mle-review-mini is-danger', '删除', event => {
        stop(event); actions.remove(thread.id);
      });
      actionsRow.append(resolveBtn, deleteBtn);
      headRow.appendChild(actionsRow);
      item.appendChild(headRow);
      item.appendChild(el('div', 'mle-review-panel-quote', thread.anchor.quote || '（整块）'));

      for (const comment of thread.comments) {
        const row = el('div', 'mle-review-panel-comment');
        const commentHead = el('div', 'mle-review-comment-head');
        commentHead.append(
          el('span', 'mle-review-panel-author', comment.author),
          el('span', 'mle-review-comment-date', comment.createdAt.slice(0, 10))
        );
        const editBtn = button('mle-review-mini', '编辑', event => {
          stop(event);
          showEditor(row, comment.body, value => actions.edit(thread.id, comment.id, value));
        });
        commentHead.appendChild(editBtn);
        row.append(commentHead, el('div', 'mle-review-panel-body', comment.body));
        item.appendChild(row);
      }

      const replyRow = el('div', 'mle-review-reply');
      const input = el('input', 'mle-review-reply-input');
      input.type = 'text';
      input.placeholder = '回复…';
      const send = button('mle-review-mini', '发送', event => {
        stop(event);
        const value = input.value.trim();
        if (!value) return;
        actions.reply(thread.id, value);
        input.value = '';
      });
      input.addEventListener('keydown', event => {
        event.stopPropagation();
        if (event.isComposing) return;
        if (event.key === 'Enter') {
          event.preventDefault();
          send.click();
        }
      });
      replyRow.append(input, send);
      item.appendChild(replyRow);
      list.appendChild(item);
    }
  };

  function showEditor(row: HTMLElement, current: string, onSave: (value: string) => void): void {
    const editor = el('div', 'mle-review-edit');
    const area = el('textarea', 'mle-review-edit-area');
    area.value = current;
    area.rows = 3;
    const save = button('mle-review-mini', '保存', event => {
      event.stopPropagation();
      const value = area.value.trim();
      if (value) onSave(value);
    });
    const cancel = button('mle-review-mini', '取消', event => { event.stopPropagation(); render(); });
    area.addEventListener('keydown', event => event.stopPropagation());
    const actions = el('div', 'mle-review-edit-actions');
    actions.append(save, cancel);
    editor.append(area, actions);
    row.replaceChildren(editor);
    area.focus();
  }

  function open(): void {
    opened = true;
    root.hidden = false;
    host.classList.add('has-review-panel');
    render();
  }
  function close(): void {
    opened = false;
    root.hidden = true;
    host.classList.remove('has-review-panel');
  }

  return {
    isOpen: () => opened,
    open,
    close,
    toggle: () => (opened ? close() : open()),
    refresh: () => { if (opened) render(); },
  };
}
