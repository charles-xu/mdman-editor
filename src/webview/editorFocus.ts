/** Focus mode active-block marking and typewriter scrolling. */
import type { Editor } from '@tiptap/core';

export interface EditorFocusModes {
  focus: boolean;
  typewriter: boolean;
}

export interface EditorFocusWiring {
  markActiveBlock(): void;
  typewriterScroll(): void;
}

export function createEditorFocus(options: {
  getEditor: () => Editor | null;
  host: HTMLElement;
  modes: EditorFocusModes;
}): EditorFocusWiring {
  const markActiveBlock = (): void => {
    const previous = options.host.querySelector('[data-mle-active]');
    previous?.removeAttribute('data-mle-active');
    if (!options.modes.focus) return;
    const editor = options.getEditor();
    if (!editor) return;
    const { $from } = editor.state.selection;
    if ($from.depth === 0) return;
    const dom = editor.view.nodeDOM($from.before(1)) as HTMLElement | null;
    if (dom?.nodeType === Node.ELEMENT_NODE) dom.setAttribute('data-mle-active', 'true');
  };

  const typewriterScroll = (): void => {
    if (!options.modes.typewriter) return;
    const editor = options.getEditor();
    if (!editor) return;
    const { $from } = editor.state.selection;
    const dom = editor.view.nodeDOM($from.before(1)) as HTMLElement | null;
    if (!dom || dom.nodeType !== Node.ELEMENT_NODE) return;
    const rect = (dom as HTMLElement).getBoundingClientRect();
    const container = options.host.getBoundingClientRect();
    const middle = container.top + container.height / 2;
    if (rect.top < middle - 40 || rect.bottom > middle + 40) {
      options.host.scrollTop += rect.top - middle + rect.height / 2;
    }
  };

  return { markActiveBlock, typewriterScroll };
}
