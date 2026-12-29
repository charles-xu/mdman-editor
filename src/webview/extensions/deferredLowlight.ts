/** Syntax highlighting loaded on demand instead of living in the entry bundle. */
import type { Editor } from '@tiptap/core';

/**
 * Types only. The lowlight package is ~1.4 MB with the common grammars, so it
 * must never be imported at module scope - and its `common` export pulls in
 * highlight.js's full language registry. The grammars load on first code block.
 */
type LowlightFactory = typeof import('lowlight').createLowlight;

type RealLowlight = ReturnType<LowlightFactory>;

interface HighlightNode {
  type?: string;
  value?: string;
  children?: HighlightNode[];
  properties?: { className?: string[] };
}

let real: RealLowlight | null = null;
let loading: Promise<void> | null = null;
let onReady: Editor | null = null;

/** Tell the reducer which editor to refresh once grammars arrive. */
export function attachLowlightRefresh(editor: Editor): void {
  onReady = editor;
}

function loadLowlight(): Promise<void> {
  if (real) return Promise.resolve();
  loading ??= (import('lowlight') as Promise<{ createLowlight: typeof import('lowlight').createLowlight; common: unknown }>)
    .then(module => {
      real = module.createLowlight(module.common as never) as RealLowlight;
      // The lowlight plugin only recomputes when the DOC changes, so a
      // meta-only transaction would leave the code unhighlighted. Inserting and
      // removing an empty text change is what makes it re-run without touching
      // the user's content or the undo stack.
      const editor = onReady;
      if (editor && !editor.isDestroyed) {
        const { from } = editor.state.selection;
        editor.view.dispatch(
          editor.state.tr
            .insertText(' ', from)
            .delete(from, from + 1)
            .setMeta('addToHistory', false)
        );
      }
    })
    .catch(() => {
      loading = null;
    });
  return loading;
}

const noHighlights = (): HighlightNode[] => [];

/**
 * What `CodeBlockLowlight` is configured with. Until the module arrives it
 * reports "no languages, nothing highlighted", which renders plain code - the
 * document is still fully editable and serializes identically.
 */
export const deferredLowlight = {
  highlight(language: string, value: string): HighlightNode[] {
    if (!real) {
      void loadLowlight();
      return noHighlights();
    }
    return real.highlight(language, value).children as HighlightNode[];
  },
  highlightAuto(value: string): HighlightNode[] {
    if (!real) {
      void loadLowlight();
      return noHighlights();
    }
    return real.highlightAuto(value).children as HighlightNode[];
  },
  listLanguages(): string[] {
    return real ? real.listLanguages() : [];
  },
  registered(language: string): boolean {
    if (!real) return false;
    return Boolean(real.registered(language));
  },
};