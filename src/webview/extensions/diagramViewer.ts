/** Full-window viewer for a rendered Mermaid/PlantUML diagram (zoom, pan, copy, delete). */

import { copyDiagramImage } from './diagramCopy';
import { el as makeEl } from '../dom';

export interface ViewerHandle {
  close(): void;
}

let active: { close: () => void } | null = null;

const MIN_SCALE = 1;
const MAX_SCALE = 8;

/** Fraction of the window a diagram may occupy (0.92 leaves an 8% margin). */
const VIEWPORT_FILL = 0.92;

/** The size to draw the diagram at on open, from its viewBox or intrinsic size. */
function displaySize(svg: SVGSVGElement, clone: SVGSVGElement): { width: number; height: number } {
  const box = clone.viewBox?.baseVal;
  const naturalWidth = box && box.width > 0 ? box.width : Number(clone.getAttribute('width')) || 0;
  const naturalHeight = box && box.height > 0 ? box.height : Number(clone.getAttribute('height')) || 0;
  const ratio = naturalWidth > 0 && naturalHeight > 0 ? naturalHeight / naturalWidth : 0.6;

  const rendered = svg.getBoundingClientRect();
  const inlineWidth = rendered.width > 0 ? rendered.width : 0;

  // Never smaller than the editor's own rendering.
  let width = Math.max(inlineWidth, naturalWidth);
  if (width <= 0) width = 900; // no viewBox, no layout: a readable default.

  const maxWidth = window.innerWidth * VIEWPORT_FILL;
  const maxHeight = window.innerHeight * VIEWPORT_FILL;
  if (width > maxWidth) width = maxWidth;
  const heightFromRatio = width * ratio;
  if (heightFromRatio > maxHeight) width = maxHeight / ratio;

  return { width, height: width * ratio };
}

/** Return focus to the editor and restore the page scroll position. */
function restoreEditorFocus(host: HTMLElement | null, scrollTop: number): void {
  const content = document.querySelector('.mle-content') as HTMLElement | null;
  try {
    content?.focus?.({ preventScroll: true });
  } catch {
    content?.focus?.();
  }
  if (host && host.scrollTop !== scrollTop) host.scrollTop = scrollTop;
}

export interface ViewerOptions {
  /** Diagram kind shown in the dialog's accessible label (default: Mermaid). */
  label?: string;
  /** Deletes the diagram; the NodeView owns how (node + fence together). */
  onDelete?: () => void;
  /** 退出查看并回到该图的源码编辑态；由 NodeView 负责把面板展开、光标落进去。 */
  onEdit?: () => void;
}

/**
 * 查看层的按钮收在顶部居中的一条工具条里：编辑 / 复制 / 删除 / 退出排成一排，
 * 紧挨视线落点；删除用红色，退出放最右并加分隔线。
 */

/** Show `svg` centred in a full-window overlay; the passed SVG is cloned. */
export function showDiagramViewer(svg: SVGSVGElement, options: ViewerOptions = {}): ViewerHandle {
  active?.close();

  // Freeze the page before anything is added: opening a fixed overlay can make
  // the browser scroll the document to reveal what was focused, and any scroll
  // that happens while the overlay is up is invisible until it closes - which
  // is exactly how "the view moved while I was looking at the diagram" happens.
  const host = document.querySelector('.mle-host') as HTMLElement | null;
  const scrollTopBeforeOpen = host?.scrollTop ?? 0;

  const overlay = makeEl('div', 'mle-diagram-viewer');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', `${options.label ?? 'Mermaid'} 图`);

  const stage = makeEl('div', 'mle-diagram-stage');

  const clone = svg.cloneNode(true) as SVGSVGElement;
  // Mermaid emits `width="100%"` plus a pixel `max-width` in an inline style.
  // Both are meaningless in a full-window stage: a percentage has no container
  // to resolve against (the stage is sized BY its content) and the inline style
  // caps the diagram at the editor's width - which is exactly the "smaller than
  // in the editor" the user reported. Drop them and drive the size from the
  // viewBox instead.
  clone.removeAttribute('style');
  clone.removeAttribute('width');
  clone.removeAttribute('height');
  const size = displaySize(svg, clone);
  // Explicit pixel size, so the starting scale of 1 means "the size chosen
  // here" - not "whatever a percentage happens to resolve to".
  clone.setAttribute('width', String(Math.round(size.width)));
  clone.setAttribute('height', String(Math.round(size.height)));
  stage.appendChild(clone);

  const hint = makeEl('div', 'mle-diagram-hint', '滚轮缩放 · 拖动平移 · 双击复位 · Esc 关闭');

  const closeButton = makeEl('button', 'mle-diagram-close', '退出');
  closeButton.type = 'button';
  closeButton.title = '退出查看 (Esc)';
  closeButton.setAttribute('aria-label', '退出查看');

  /**
   * 顶部居中工具条里的按钮。每颗都用同一个 `mle-diagram-btn` 基础样式，
   * 只有动作语义不同（编辑 / 复制普通色，删除危险红，退出带左边分隔线）。
   */
  const button = (className: string, label: string, title: string): HTMLButtonElement => {
    const node = makeEl('button', `mle-diagram-btn ${className}`, label);
    node.type = 'button';
    node.title = title;
    return node;
  };

  /** 编辑：退出查看并回到源码编辑（与双击图同一目的地，只是入口可见）。 */
  let editButton: HTMLButtonElement | null = null;
  if (options.onEdit) {
    editButton = button('mle-diagram-edit', '编辑', '退出查看并编辑图源码（等同双击图）');
    editButton.setAttribute('aria-label', '编辑图源码');
    editButton.addEventListener('click', () => {
      options.onEdit?.();
      close();
    });
  }

  // 复制：把当前图（PNG 优先、SVG 文本兜底）写进剪贴板。复制期间按钮禁用，
  // 完成后在按钮上就地反馈——不在屏幕角落弹提示，用户的眼睛本来就在这。
  const copyButton = button('mle-diagram-copy', '复制', '复制图片到剪贴板');
  copyButton.setAttribute('aria-label', '复制图片');
  let copyResetTimer: number | undefined;
  copyButton.addEventListener('click', () => {
    if (copyButton.disabled) return;
    copyButton.disabled = true;
    copyButton.textContent = '复制中…';
    void copyDiagramImage(clone).then(outcome => {
      copyButton.textContent = outcome === 'png' ? '已复制' : outcome === 'svg' ? '已复制 SVG' : '复制失败';
      copyButton.title = outcome === 'failed'
        ? '浏览器没有允许写剪贴板，可改用「导出 Word」或截图'
        : '复制图片到剪贴板';
      window.clearTimeout(copyResetTimer);
      copyResetTimer = window.setTimeout(() => {
        copyResetTimer = undefined;
        if (copyButton.isConnected) {
          copyButton.disabled = false;
          copyButton.textContent = '复制';
          copyButton.title = '复制图片到剪贴板';
        }
      }, 1600);
    });
  });

  // Deleting from the viewer: the diagram is the thing being looked at, so the
  // action belongs here rather than only on the right-click menu behind it.
  let deleteButton: HTMLButtonElement | null = null;
  if (options.onDelete) {
    deleteButton = button('mle-diagram-delete', '删除', '删除这张图（含 ``` 围栏）');
    deleteButton.setAttribute('aria-label', '删除图表');
    deleteButton.dataset.danger = 'true';
    deleteButton.addEventListener('click', () => {
      options.onDelete?.();
      close();
    });
  }

  /** Viewer chrome: presses here belong to the buttons, not to "click outside". */
  const chrome = makeEl('div', 'mle-diagram-chrome');
  chrome.setAttribute('role', 'toolbar');
  chrome.setAttribute('aria-label', '查看工具');
  if (editButton) chrome.appendChild(editButton);
  chrome.appendChild(copyButton);
  if (deleteButton) chrome.appendChild(deleteButton);
  chrome.appendChild(closeButton);
  overlay.append(stage, hint, chrome);
  document.body.appendChild(overlay);

  let scale = 1;
  let offsetX = 0;
  let offsetY = 0;

  const apply = (): void => {
    stage.style.transform = `translate(${offsetX}px, ${offsetY}px) scale(${scale})`;
    // The cursor says what the NEXT click does, so it follows the state.
    overlay.classList.toggle('is-zoomed', scale > MIN_SCALE);
  };

  const reset = (): void => {
    scale = 1;
    offsetX = 0;
    offsetY = 0;
    apply();
  };

  const zoomAt = (clientX: number, clientY: number, factor: number): void => {
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * factor));
    if (next === scale) return;
    const ratio = next / scale;
    // The stage scales about its own centre, so the point under the pointer
    // drifts by `(pointer - centre) * (1 - ratio)`. Shifting the translation by
    // exactly that keeps the diagram under the pointer from moving - which is
    // the whole reason to zoom toward a point instead of the middle.
    const rect = stage.getBoundingClientRect();
    const centreX = rect.left + rect.width / 2;
    const centreY = rect.top + rect.height / 2;
    offsetX += (clientX - centreX) * (1 - ratio);
    offsetY += (clientY - centreY) * (1 - ratio);
    scale = next;
    if (scale === MIN_SCALE) {
      offsetX = 0;
      offsetY = 0;
    }
    apply();
  };

  let dragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let originX = 0;
  let originY = 0;

  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    // A trackpad reports small deltas; a mouse wheel ~100 per notch. Normalise
    // to "one notch = 1.15x" so both feel the same.
    const steps = event.deltaY > 0 ? -1 : 1;
    zoomAt(event.clientX, event.clientY, steps > 0 ? 1.15 : 1 / 1.15);
  };

  const onMouseDown = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    const target = event.target as Node;
    // 工具条上的按下必须交给按钮自己的 click 处理，不能关闭查看层。
    if (chrome.contains(target)) return;
    // stage 内（含图周围留白）都算图本身，只有 backdrop 才关闭查看层。
    if (!stage.contains(target)) {
      close();
      return;
    }
    event.preventDefault();
    dragging = true;
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    originX = offsetX;
    originY = offsetY;
    overlay.classList.add('is-dragging');
  };

  const onMouseMove = (event: MouseEvent): void => {
    if (!dragging) return;
    offsetX = originX + (event.clientX - dragStartX);
    offsetY = originY + (event.clientY - dragStartY);
    apply();
  };

  const endDrag = (): void => {
    dragging = false;
    overlay.classList.remove('is-dragging');
  };

  /** Double-click resets to fit (including after a drag). */
  const onDoubleClick = (event: MouseEvent): void => {
    event.preventDefault();
    reset();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    // Keep every other key out of the editor behind the overlay.
    event.stopPropagation();
  };

  let done = false;
  const close = (): void => {
    if (done) return;
    done = true;
    // 复制按钮的「已复制 / 复制失败」自动复位定时器：查看层关了就不用再跑。
    if (copyResetTimer !== undefined) {
      window.clearTimeout(copyResetTimer);
      copyResetTimer = undefined;
    }
    overlay.removeEventListener('wheel', onWheel);
    overlay.removeEventListener('mousedown', onMouseDown);
    overlay.removeEventListener('dblclick', onDoubleClick);
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', endDrag);
    document.removeEventListener('keydown', onKeyDown, true);
    closeButton.removeEventListener('click', close);
    overlay.remove();
    if (active?.close === close) active = null;
    // The user expects to come back exactly where they were: return focus and
    // undo any scroll the browser did along the way.
    restoreEditorFocus(host, scrollTopBeforeOpen);
  };

  overlay.addEventListener('wheel', onWheel, { passive: false });
  overlay.addEventListener('mousedown', onMouseDown);
  overlay.addEventListener('dblclick', onDoubleClick);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', endDrag);
  // Capture phase: Esc must win over the editor's own handlers.
  document.addEventListener('keydown', onKeyDown, true);
  closeButton.addEventListener('click', close);

  reset();
  active = { close };
  // Focus the close button so its keydown handling works, without letting that
  // focus scroll the editor underneath.
  try {
    closeButton.focus({ preventScroll: true });
  } catch {
    closeButton.focus();
  }
  if (host && host.scrollTop !== scrollTopBeforeOpen) host.scrollTop = scrollTopBeforeOpen;

  return { close };
}