/** Transient toast, caret anchors and host request helper. */
import type { Editor } from '@tiptap/core';
import type { HostRequestMessage } from '../shared/protocol';

export interface UiFeedbackOptions {
  getEditor: () => Editor | null;
  post: (message: unknown) => void;
}

export interface UiFeedback {
  toast(message: string, anchor?: { x: number; y: number }, ms?: number): void;
  caretAnchor(): { x: number; y: number } | null;
  posAnchor(pos: number): { x: number; y: number } | null;
  requestHost(request: HostRequestMessage['request'], line?: number): void;
}

export function createUiFeedback(options: UiFeedbackOptions): UiFeedback {
  let toastEl: HTMLDivElement | null = null;
  let toastTimer: number | undefined;

  const toast = (message: string, anchor?: { x: number; y: number }, ms = 1800): void => {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'mle-toast';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = message;
    toastEl.classList.add('is-visible');
    if (anchor) {
      const rect = toastEl.getBoundingClientRect();
      const pad = 8;
      const left = Math.max(pad, Math.min(anchor.x, window.innerWidth - rect.width - pad));
      const below = anchor.y + 8;
      const top = below + rect.height + pad <= window.innerHeight
        ? below
        : Math.max(pad, anchor.y - rect.height - 8);
      toastEl.classList.add('is-anchored');
      toastEl.style.left = `${left}px`;
      toastEl.style.top = `${top}px`;
      toastEl.style.transform = 'none';
      toastEl.style.bottom = 'auto';
    } else {
      toastEl.classList.remove('is-anchored');
      toastEl.style.left = '';
      toastEl.style.top = '';
      toastEl.style.transform = '';
      toastEl.style.bottom = '';
    }
    if (toastTimer !== undefined) clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl?.classList.remove('is-visible'), ms);
  };

  const posAnchor = (pos: number): { x: number; y: number } | null => {
    const editor = options.getEditor();
    if (!editor) return null;
    try {
      const coords = editor.view.coordsAtPos(pos);
      if (!coords || (coords.left === 0 && coords.top === 0 && coords.bottom === 0)) return null;
      return { x: coords.left, y: coords.bottom };
    } catch {
      return null;
    }
  };

  const caretAnchor = (): { x: number; y: number } | null => {
    const editor = options.getEditor();
    if (!editor) return null;
    return posAnchor(editor.state.selection.from);
  };

  const requestHost = (request: HostRequestMessage['request'], line?: number): void => {
    options.post(line === undefined
      ? { type: 'host.request', request }
      : { type: 'host.request', request, line });
  };

  return { toast, caretAnchor, posAnchor, requestHost };
}
