/** Picker for inserting `{{图:标题}}` / `{{表:标题}}` references. */
import type { Editor } from '@tiptap/core';
import { collectDocFigures } from './extensions/figureNumbering';

let closeActive: (() => void) | null = null;

export function openFigureRefPicker(editor: Editor): void {
  closeActive?.();
  const entries = collectDocFigures(editor.state.doc).filter(entry => entry.caption);
  const root = document.createElement('div');
  root.className = 'mle-ref-picker';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', '插入图表引用');

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'mle-ref-picker-input';
  input.placeholder = entries.length ? '搜索图/表标题…' : '先给图/表添加标题';
  const list = document.createElement('div');
  list.className = 'mle-ref-picker-list';
  root.append(input, list);

  let filtered = entries;
  let active = 0;

  const insert = (kind: 'figure' | 'table', title: string): void => {
    close();
    editor.chain().focus().insertContent({ type: 'figureRef', attrs: { kind, title } }).run();
  };

  const render = (): void => {
    list.replaceChildren();
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'mle-ref-picker-empty';
      empty.textContent = entries.length ? '没有匹配的图表' : '先点击图表编号旁的「＋标题」添加标题';
      list.appendChild(empty);
      return;
    }
    filtered.forEach((entry, index) => {
      const row = document.createElement('div');
      row.className = `mle-ref-picker-item${index === active ? ' is-active' : ''}`;
      row.textContent = `${entry.kind === 'figure' ? '图' : '表'} ${entry.index} · ${entry.caption ?? entry.detail}`;
      row.addEventListener('mousedown', event => event.preventDefault());
      row.addEventListener('click', () => insert(entry.kind, entry.caption ?? ''));
      list.appendChild(row);
    });
  };

  const applyFilter = (): void => {
    const needle = input.value.trim().toLowerCase();
    filtered = entries.filter(entry => {
      if (!needle) return true;
      const text = `${entry.kind === 'figure' ? '图' : '表'} ${entry.index} ${entry.caption ?? ''} ${entry.detail}`.toLowerCase();
      return text.includes(needle);
    });
    active = 0;
    render();
  };

  input.addEventListener('input', applyFilter);
  input.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      editor.commands.focus();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      active = Math.min(filtered.length - 1, active + 1);
      render();
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      active = Math.max(0, active - 1);
      render();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const entry = filtered[active];
      if (entry && entry.caption) insert(entry.kind, entry.caption);
    }
  });

  const onDocMouseDown = (event: MouseEvent): void => {
    if (!root.contains(event.target as Node)) close();
  };
  const onDocKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && !root.contains(event.target as Node)) close();
  };

  function close(): void {
    root.remove();
    document.removeEventListener('mousedown', onDocMouseDown, true);
    document.removeEventListener('keydown', onDocKey, true);
    if (closeActive === close) closeActive = null;
  }

  document.body.appendChild(root);
  document.addEventListener('mousedown', onDocMouseDown, true);
  document.addEventListener('keydown', onDocKey, true);
  closeActive = close;

  try {
    const coords = editor.view.coordsAtPos(editor.state.selection.from);
    const left = Math.max(8, Math.min(window.innerWidth - 300, coords.left));
    const top = Math.min(window.innerHeight - 220, coords.bottom + 4);
    root.style.left = `${left}px`;
    root.style.top = `${Math.max(8, top)}px`;
  } catch {
    root.style.left = '80px';
    root.style.top = '80px';
  }

  render();
  input.focus();
}
