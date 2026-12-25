/**
 * 列编辑模式（Alt + 拖选）：跨上/下多行选中同一竖列的文字，然后整列删除或替换。
 *
 * 浏览器 / ProseMirror 的原生选区都是单一连续范围，表达不了「每行各选一段、
 * 彼此不相邻」的矩形选区；这里按字符的视觉矩形算出每一视觉行被选中的文字范围，
 * 用独立高亮层画出来（半透明底色 + 每行左缘光标线，不遮文字）。
 *
 * 交互：
 *   - 按住 Alt 拖出矩形，松手后在选区旁弹出就地输入条并自动聚焦；
 *   - 输入文字后按 Enter 或点「替换」：整列替换；输入框留空、点「删除」或空输入框
 *     按 Backspace：整列删除；
 *   - Esc /「取消」/ 普通点击：退出列编辑。
 *
 * 列位置按鼠标坐标而非字符下标计算：比例字体下同一字符下标并不在视觉同一列，
 * 视觉对齐才是「同列」的语义。
 */
import { Extension } from '@tiptap/core';
import { Plugin, TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface CharHit {
  from: number;
  to: number;
  rect: Rect;
}

export interface ColumnRange {
  from: number;
  to: number;
  rect?: Rect;
}

/**
 * 把命中的字符按视觉行分组合并成每行一段范围。
 *
 * 同一行的多个文本节点（比如粗体、普通文字混排）必须合并成一段，否则替换时
 * 会在一行里插入多次；不同行（上下段落、同一段的换行折行）各自成段。
 */
export function groupCharsIntoLines(chars: CharHit[]): ColumnRange[] {
  const lines: Array<{ top: number; bottom: number; centerY: number; chars: CharHit[] }> = [];
  for (const ch of chars) {
    const centerY = (ch.rect.top + ch.rect.bottom) / 2;
    const height = Math.max(1, ch.rect.bottom - ch.rect.top);
    const line = lines.find(
      l => Math.abs(l.centerY - centerY) <= Math.max(4, height / 2) ||
        (ch.rect.top < l.bottom && ch.rect.bottom > l.top)
    );
    if (line) {
      line.chars.push(ch);
      line.top = Math.min(line.top, ch.rect.top);
      line.bottom = Math.max(line.bottom, ch.rect.bottom);
      line.centerY = (line.top + line.bottom) / 2;
    } else {
      lines.push({ top: ch.rect.top, bottom: ch.rect.bottom, centerY, chars: [ch] });
    }
  }

  return lines
    .map(line => {
      const chars = [...line.chars].sort((a, b) => a.from - b.from);
      const first = chars[0];
      const left = Math.min(...chars.map(c => c.rect.left));
      const right = Math.max(...chars.map(c => c.rect.right));
      const top = Math.min(...chars.map(c => c.rect.top));
      const bottom = Math.max(...chars.map(c => c.rect.bottom));
      return {
        from: first.from,
        to: Math.max(...chars.map(c => c.to)),
        rect: { left, top, right, bottom },
      };
    })
    .sort((a, b) => a.from - b.from);
}

function dedupe(ranges: ColumnRange[]): ColumnRange[] {
  const seen = new Set<number>();
  const out: ColumnRange[] = [];
  for (const range of ranges.sort((a, b) => a.from - b.from)) {
    if (range.from === range.to) {
      if (seen.has(range.from)) continue;
      seen.add(range.from);
    }
    out.push(range);
  }
  return out;
}

/**
 * 把同一段文字同时替换到每个选区（text 为空即删除），返回每行折叠后的光标位置。
 * 自下而上修改，前面的位置不会因为后面的增删而偏移。
 */
export function replaceColumn(view: EditorView, ranges: ColumnRange[], text: string): ColumnRange[] {
  if (ranges.length === 0) return [];
  const state = view.state;
  const tr = state.tr;
  const ordered = [...ranges].sort((a, b) => b.from - a.from || b.to - a.to);
  const insert = text ? state.schema.text(text) : null;
  for (const range of ordered) {
    const from = Math.max(0, Math.min(range.from, state.doc.content.size));
    const to = Math.max(from, Math.min(range.to, state.doc.content.size));
    tr.replaceWith(from, to, insert ? [insert] : []);
  }
  const next = ranges.map(range => {
    const to = Math.max(0, Math.min(range.to, state.doc.content.size));
    // 用编辑前范围的末端映射：替换后落在插入文字之后，删除后落在删除点
    // （`from` 在替换事务里会映射到插入文字之前）。
    const pos = tr.mapping.map(to, 1);
    return { from: pos, to: pos };
  });
  view.dispatch(tr.scrollIntoView());
  return dedupe(next);
}

/** 矩形覆盖到的字符（按字符中心落在矩形内判断），按视觉行分组合并。 */
export function columnRangesInBox(view: EditorView, box: Rect): ColumnRange[] {
  const minX = Math.min(box.left, box.right);
  const maxX = Math.max(box.left, box.right);
  const minY = Math.min(box.top, box.bottom);
  const maxY = Math.max(box.top, box.bottom);
  if (maxX - minX < 1 || maxY - minY < 1) return [];

  const walker = document.createTreeWalker(view.dom, 4); // SHOW_TEXT
  const chars: CharHit[] = [];
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const text = node as Text;
    const data = text.data;
    if (!data) continue;
    const parent = text.parentElement;
    if (!parent || parent.closest('[contenteditable="false"]')) continue;

    const probe = document.createRange();
    probe.selectNodeContents(text);
    const nodeRects = Array.from(probe.getClientRects());
    if (!nodeRects.some(r => r.bottom >= minY && r.top <= maxY)) continue;

    let base: number;
    try {
      base = view.posAtDOM(text, 0);
    } catch {
      continue; // 装饰层 / 非文档 DOM 文本，不属于可编辑内容
    }

    for (let i = 0; i < data.length; i += 1) {
      if (data[i] === '\n' || data[i] === '\r') continue;
      probe.setStart(text, i);
      probe.setEnd(text, i + 1);
      const r = probe.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      const cx = (r.left + r.right) / 2;
      const cy = (r.top + r.bottom) / 2;
      if (cx < minX || cx > maxX || cy < minY || cy > maxY) continue;
      chars.push({
        from: base + i,
        to: base + i + 1,
        rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
      });
    }
  }
  return groupCharsIntoLines(chars);
}

function columnEditPlugin(): Plugin {
  return new Plugin({
    view(view) {
      let active = false;
      let dragging = false;
      let startX = 0;
      let startY = 0;
      let ranges: ColumnRange[] = [];

      const overlay = document.createElement('div');
      overlay.className = 'mle-col-overlay';
      overlay.style.display = 'none';
      document.body.appendChild(overlay);

      // 就地输入条：光标在输入框里清晰可见，输入法/粘贴都由原生输入框处理。
      const editorBar = document.createElement('div');
      editorBar.className = 'mle-col-editor';
      editorBar.style.display = 'none';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'mle-col-input';
      input.placeholder = '输入替换文字，Enter 确认';
      input.setAttribute('aria-label', '列编辑替换文字');
      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'mle-col-apply';
      applyBtn.textContent = '替换';
      applyBtn.tabIndex = -1;
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'mle-col-delete';
      removeBtn.textContent = '删除';
      removeBtn.tabIndex = -1;
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'mle-col-cancel';
      cancelBtn.textContent = '取消';
      cancelBtn.tabIndex = -1;
      editorBar.append(input, applyBtn, removeBtn, cancelBtn);
      document.body.appendChild(editorBar);

      const render = (): void => {
        overlay.replaceChildren();
        if (ranges.length === 0) {
          overlay.style.display = 'none';
          return;
        }
        overlay.style.display = 'block';
        for (const range of ranges) {
          if (!range.rect) continue;
          const rect = range.rect;
          const box = document.createElement('div');
          box.className = 'mle-col-rect';
          box.style.left = `${rect.left}px`;
          box.style.top = `${rect.top}px`;
          box.style.width = `${Math.max(1, rect.right - rect.left)}px`;
          box.style.height = `${Math.max(1, rect.bottom - rect.top)}px`;
          overlay.appendChild(box);
        }
      };

      const positionBar = (): void => {
        const rect = ranges[0]?.rect;
        const width = editorBar.offsetWidth || 360;
        const height = editorBar.offsetHeight || 32;
        const vw = window.innerWidth || 1024;
        const vh = window.innerHeight || 768;
        const left = rect ? Math.max(8, Math.min(rect.left, vw - width - 8)) : 8;
        const below = rect ? rect.bottom + 6 : 8;
        const above = rect ? rect.top - height - 6 : 8;
        const top = below + height <= vh - 8 ? below : Math.max(8, above);
        editorBar.style.left = `${left}px`;
        editorBar.style.top = `${top}px`;
      };

      const clear = (): void => {
        active = false;
        dragging = false;
        ranges = [];
        overlay.style.display = 'none';
        overlay.replaceChildren();
        editorBar.style.display = 'none';
        window.removeEventListener('mousemove', onMouseMove, true);
        window.removeEventListener('mouseup', onMouseUp, true);
      };

      const close = (focusEditor: boolean): void => {
        clear();
        if (focusEditor) view.focus();
      };

      const finish = (next: ColumnRange[]): void => {
        clear();
        view.focus();
        if (next[0]) {
          const pos = Math.max(0, Math.min(next[0].from, view.state.doc.content.size));
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
        }
      };

      const applyReplace = (): void => {
        if (ranges.length === 0) return;
        const text = input.value;
        const next = replaceColumn(view, ranges, text);
        finish(next);
      };

      const applyDelete = (): void => {
        if (ranges.length === 0) return;
        const next = replaceColumn(view, ranges, '');
        finish(next);
      };

      const onMouseMove = (event: MouseEvent): void => {
        if (!dragging) return;
        event.preventDefault();
        ranges = columnRangesInBox(view, {
          left: Math.min(startX, event.clientX),
          right: Math.max(startX, event.clientX),
          top: Math.min(startY, event.clientY),
          bottom: Math.max(startY, event.clientY),
        });
        render();
      };

      const onMouseUp = (event: MouseEvent): void => {
        if (!dragging) return;
        event.preventDefault();
        event.stopPropagation();
        dragging = false;
        window.removeEventListener('mousemove', onMouseMove, true);
        window.removeEventListener('mouseup', onMouseUp, true);
        if (ranges.length === 0) {
          clear();
          return;
        }
        active = true;
        render();
        input.value = '';
        positionBar();
        editorBar.style.display = 'flex';
        input.focus({ preventScroll: true });
        input.select();
        // 松开 Alt 时浏览器/菜单可能把焦点抢走：下一拍再确认一次焦点在输入框。
        window.setTimeout(() => {
          if (active && document.activeElement !== input) {
            input.focus({ preventScroll: true });
          }
        }, 0);
      };

      const onMouseDown = (event: MouseEvent): void => {
        if (event.button !== 0) return;
        const target = event.target as Element | null;
        // 点在自己的输入条上不算「点击别处」。
        if (target?.closest?.('.mle-col-editor')) return;
        if (target?.closest?.('[contenteditable="false"]')) return;
        if (!event.altKey) {
          if (active) close(false);
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        clear();
        dragging = true;
        startX = event.clientX;
        startY = event.clientY;
        window.addEventListener('mousemove', onMouseMove, true);
        window.addEventListener('mouseup', onMouseUp, true);
      };

      /** 松开 Alt（尤其「先松鼠标再松 Alt」）时菜单可能抢焦点：多拍确认光标在输入框。 */
      const refocusInput = (): void => {
        if (active && document.activeElement !== input) {
          input.focus({ preventScroll: true });
        }
      };

      const onKeyUp = (event: KeyboardEvent): void => {
        if (event.key !== 'Alt' || !active) return;
        event.preventDefault();
        event.stopPropagation();
        refocusInput();
        window.setTimeout(refocusInput, 0);
        window.setTimeout(refocusInput, 60);
        window.setTimeout(refocusInput, 150);
      };

      input.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          applyReplace();
          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close(true);
          return;
        }
        if ((event.key === 'Backspace' || event.key === 'Delete') && input.value === '') {
          event.preventDefault();
          event.stopPropagation();
          applyDelete();
        }
      });
      applyBtn.addEventListener('click', () => applyReplace());
      removeBtn.addEventListener('click', () => applyDelete());
      cancelBtn.addEventListener('click', () => close(true));

      // 焦点被系统菜单/窗口抢走（blur）时，只要列编辑还开着就把焦点拉回输入框。
      input.addEventListener('blur', () => {
        if (!active) return;
        window.setTimeout(() => {
          if (!active) return;
          if (editorBar.contains(document.activeElement)) return;
          refocusInput();
        }, 0);
      });

      /** 点输入条与编辑器之外的地方：退出列编辑（不再抢焦点）。 */
      const onDocumentMouseDown = (event: MouseEvent): void => {
        if (!active) return;
        const target = event.target as Element | null;
        if (target?.closest?.('.mle-col-editor')) return;
        if (target && view.dom.contains(target)) return;
        close(false);
      };

      view.dom.addEventListener('mousedown', onMouseDown, true);
      document.addEventListener('mousedown', onDocumentMouseDown, true);
      window.addEventListener('keyup', onKeyUp, true);

      return {
        update(): void {
          if (active && !dragging) render();
        },
        destroy(): void {
          clear();
          view.dom.removeEventListener('mousedown', onMouseDown, true);
          document.removeEventListener('mousedown', onDocumentMouseDown, true);
          window.removeEventListener('keyup', onKeyUp, true);
          overlay.remove();
          editorBar.remove();
        },
      };
    },
  });
}

export const ColumnEdit = Extension.create({
  name: 'columnEdit',
  addProseMirrorPlugins() {
    return [columnEditPlugin()];
  },
});
