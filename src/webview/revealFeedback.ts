/**
 * Transient highlight feedback shared by jump/reveal paths.
 *
 * Rendered as fixed-position overlays on document.body instead of mutating
 * classes on ProseMirror-managed DOM: changing attributes inside the editable
 * tree makes ProseMirror's DOM observer replace the node, which silently drops
 * the highlight. Overlays also give headings, paragraphs, images, tables and
 * diagram NodeViews the exact same visual geometry.
 *
 * Two roles, each with its own timer:
 *  - jump overlay (blue) for jump targets, one at a time;
 *  - change overlays (green) for undo/redo and external updates, many at once.
 */
const JUMP_CLASS = 'mle-jump-overlay';
const CHANGE_CLASS = 'mle-change-overlay';

interface Overlay {
  el: HTMLDivElement;
  target: HTMLElement;
  frame: number;
}

let activeJump: Overlay | null = null;
let jumpTimer: number | undefined;
let activeChanges: Overlay[] = [];
let changeTimer: number | undefined;

function place(overlay: Overlay): void {
  const { el, target } = overlay;
  if (!target.isConnected) {
    el.style.display = 'none';
    return;
  }
  const rect = target.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    el.style.display = 'none';
    return;
  }
  el.style.display = 'block';
  el.style.top = `${rect.top}px`;
  el.style.left = `${rect.left}px`;
  el.style.width = `${rect.width}px`;
  el.style.height = `${rect.height}px`;
}

function createOverlay(target: HTMLElement, className: string): Overlay {
  const el = document.createElement('div');
  el.className = className;
  el.setAttribute('aria-hidden', 'true');
  document.body.appendChild(el);
  const overlay: Overlay = { el, target, frame: 0 };
  place(overlay);
  const tick = (): void => {
    place(overlay);
    overlay.frame = requestAnimationFrame(tick);
  };
  overlay.frame = requestAnimationFrame(tick);
  return overlay;
}

function removeOverlay(overlay: Overlay): void {
  cancelAnimationFrame(overlay.frame);
  overlay.el.remove();
}

export function flashTarget(el: HTMLElement | null | undefined, ms = 2000): void {
  if (activeJump) removeOverlay(activeJump);
  activeJump = null;
  if (jumpTimer !== undefined) {
    window.clearTimeout(jumpTimer);
    jumpTimer = undefined;
  }
  if (!el) return;
  activeJump = createOverlay(el, JUMP_CLASS);
  jumpTimer = window.setTimeout(() => {
    if (activeJump) removeOverlay(activeJump);
    activeJump = null;
    jumpTimer = undefined;
  }, ms);
}

export function flashChange(elements: Iterable<HTMLElement | null | undefined>, ms = 2000): void {
  for (const overlay of activeChanges) removeOverlay(overlay);
  activeChanges = [];
  if (changeTimer !== undefined) {
    window.clearTimeout(changeTimer);
    changeTimer = undefined;
  }
  for (const el of elements) {
    if (!el) continue;
    activeChanges.push(createOverlay(el, CHANGE_CLASS));
  }
  if (activeChanges.length === 0) return;
  changeTimer = window.setTimeout(() => {
    for (const overlay of activeChanges) removeOverlay(overlay);
    activeChanges = [];
    changeTimer = undefined;
  }, ms);
}
