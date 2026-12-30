/** Spelling quick-fix command (Ctrl+. / Alt+.). */
import type { Editor } from '@tiptap/core';
import {
  dictionaryLoaded,
  dispatchSpellRefresh,
  loadDictionary,
  misspellingAt,
  replaceMisspelling,
  type SpellState,
} from './extensions/spellcheck';
import type { ContextMenuItem } from './contextMenu';

export interface SpellQuickFixOptions {
  getEditor: () => Editor | null;
  spellState: SpellState;
  persistSpellState: () => void;
  refreshToolbar: () => void;
  toast: (message: string, anchor?: { x: number; y: number }, ms?: number) => void;
  caretAnchor: () => { x: number; y: number } | null;
  posAnchor: (pos: number) => { x: number; y: number } | null;
  log: (message: string) => void;
  showMenu: (x: number, y: number, items: ContextMenuItem[]) => void;
}

export interface SpellQuickFix {
  ensureDictionary(): Promise<boolean>;
  run(): void;
}

export function createSpellQuickFix(options: SpellQuickFixOptions): SpellQuickFix {
  const ensureDictionary = (): Promise<boolean> => {
    if (dictionaryLoaded()) return Promise.resolve(true);
    return loadDictionary().then(loaded => {
      if (!loaded) return false;
      options.spellState.enabled = true;
      options.persistSpellState();
      const editor = options.getEditor();
      if (editor) dispatchSpellRefresh(editor);
      options.refreshToolbar();
      return true;
    });
  };

  const run = (): void => {
    const editor = options.getEditor();
    if (!editor) return;
    if (!dictionaryLoaded()) {
      void ensureDictionary().then(loaded => {
        if (loaded) run();
        else options.toast('拼写词典加载失败');
      });
      return;
    }
    const anchor = editor.state.selection.from;
    const hit = misspellingAt(editor, anchor) ?? misspellingAt(editor, Math.max(0, anchor - 1));
    if (!hit) {
      options.toast('此处没有拼写错误（快捷键 Alt+.）', options.caretAnchor() ?? undefined);
      return;
    }
    const wordAnchor = options.posAnchor(hit.from) ?? options.caretAnchor() ?? undefined;
    if (hit.suggestions.length === 0) {
      options.toast(`「${hit.word}」没有候选建议，可右键忽略`, wordAnchor);
      return;
    }
    options.log(`[quickfix] ${hit.word} 候选=${hit.suggestions.join(', ')}`);
    const items: ContextMenuItem[] = hit.suggestions.map((suggestion, index) => ({
      id: `spell-qf-${index}`,
      label: suggestion,
      hint: index === 0 ? '推荐' : undefined,
      run: () => replaceMisspelling(editor, hit.from, hit.to, suggestion),
    }));
    items.push(
      { id: 'sep-qf', label: '', separator: true },
      {
        id: 'spell-ignore',
        label: `忽略「${hit.word}」`,
        run: () => {
          options.spellState.ignored[hit.word.toLowerCase()] = true;
          options.persistSpellState();
          dispatchSpellRefresh(editor);
        },
      },
    );
    const coords = editor.view.coordsAtPos(anchor) ?? editor.view.coordsAtPos(hit.from);
    if (coords) {
      options.showMenu(coords.left, coords.bottom + 4, items);
    } else {
      options.toast('无法定位光标，改用右键菜单');
    }
  };

  return { ensureDictionary, run };
}
