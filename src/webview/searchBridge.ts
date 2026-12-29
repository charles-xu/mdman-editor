/**
 * Find / replace bridge (Ctrl+F / Ctrl+H) between the panel and the editor.
 *
 * The panel only draws and takes keys; document reads and writes live here and
 * all go through ProseMirror transactions, so replacement is undoable and the
 * serializer only ever sees the document itself. Extracted from `main.ts` so
 * the search wiring is readable on its own.
 */
import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { buildSearchIndex, docToOffset, rangeToDoc } from './searchIndex';
import { expandReplacement, type Match } from './searchQuery';
import { createSearchPanel, refreshSearchPanel } from './searchPanel';
import { setSearchHighlights } from './extensions/searchHighlight';
import { scrollToCenterY } from './scrollBlockToCenter';

export interface SearchBridge {
  openFind(): void;
  openReplace(): void;
  /** Recompute matches after a document change (no-op while the panel is closed). */
  refresh(): void;
}

export function createSearchBridge(getEditor: () => Editor, host: HTMLElement): SearchBridge {
  /** 搜索用的文档文本索引：按 ProseMirror doc 对象缓存（doc 不可变，变了才重建）。 */
  let cachedDoc: Editor['state']['doc'] | null = null;
  let cachedIndex: ReturnType<typeof buildSearchIndex> | null = null;
  const searchIndex = () => {
    const doc = getEditor().state.doc;
    if (doc !== cachedDoc || !cachedIndex) {
      cachedDoc = doc;
      cachedIndex = buildSearchIndex(doc);
    }
    return cachedIndex;
  };

  /** 文本区间 → 文档区间；跨块的命中在这里被丢掉（见 searchIndex.ts）。 */
  const docRange = (index: ReturnType<typeof buildSearchIndex>, match: Match) =>
    rangeToDoc(index, match.from, match.to);

  const panel = createSearchPanel({
    text: () => searchIndex().text,
    // 跨块的命中丢掉：那是「文档」接「内容」被当成一个短语的情况，替换它会把两段
    // 合成一段。索引本身看不出这件事（它只认字符偏移），所以过滤放在这里 —— 计数、
    // 高亮、替换全部于是走同一份清单，面板不会先报一个数、替换时又少改几个。
    validMatches: matches => {
      const index = searchIndex();
      return matches.filter(match => rangeToDoc(index, match.from, match.to) !== null);
    },
    selectionText: () => {
      const editor = getEditor();
      const { from, to } = editor.state.selection;
      if (from === to) return '';
      return editor.state.doc.textBetween(from, to, '\n', ' ');
    },
    caretOffset: () => {
      // 光标在文档里的位置换算成索引里的字符偏移：打开面板的人正在这里读，
      // 下一次命中应该在**他前面**，而不是文件开头。
      return docToOffset(searchIndex(), getEditor().state.selection.from);
    },
    highlight: (matches, current) => {
      const editor = getEditor();
      const index = searchIndex();
      // 传进来的命中都过了 validMatches，所以每个都一定画得出来；`map` 而不是
      // `filter` 是刻意的——过滤会让下标与 `current` 错位，高亮就跳到别的命中上。
      const ranges = matches.map(match => docRange(index, match)!);
      setSearchHighlights(editor.view, ranges, current);
    },
    reveal: match => {
      const editor = getEditor();
      const index = searchIndex();
      const range = docRange(index, match);
      if (!range) return;
      // 选区放进文档位置：面板关掉后光标就停在这一处，用户接着改就行。
      // **不**调 `commands.focus()`：那会把焦点从查找框抢走，用户就没法接着打字了。
      const tr = editor.state.tr.setSelection(TextSelection.create(editor.state.doc, range.from, range.to));
      tr.setMeta('addToHistory', false);
      editor.view.dispatch(tr);
      // 滚动自己算：面板持有焦点时 ProseMirror 不会同步 DOM 选区
      // （`editorOwnsSelection` 为 false），`scrollIntoView` 也就不会由它触发。
      //
      // 命中一律居中，而不是「快出屏了才挪一点」。原先的逻辑只在距边缘 40px 以内时
      // 滚动，于是「离边缘还差一点点」的命中完全不滚——用户在屏幕上看不到它，报的就
      // 是「有时候屏幕中找不到」。居中也比贴边更好找：眼睛自然落在屏幕中间。
      // 取 `from` 与 `to` 两端的中点，跨行命中也能落在正中。
      const start = editor.view.coordsAtPos(range.from);
      const end = editor.view.coordsAtPos(range.to);
      if (start && end) {
        scrollToCenterY(host, (start.top + end.bottom) / 2, 'auto');
      } else if (start) {
        scrollToCenterY(host, (start.top + start.bottom) / 2, 'auto');
      }
    },
    replace: (matches, replacement, flags) => {
      const editor = getEditor();
      const index = searchIndex();
      // 一次事务、从后往前替换：从后往前是仓库里既有的做法（见 MermaidNormalize），
      // 前面替换过的高位置不会让后面的低位置失效。一次事务 = 一次撤销。
      const tr = editor.state.tr;
      let applied = 0;
      for (let at = matches.length - 1; at >= 0; at -= 1) {
        const range = docRange(index, matches[at]);
        if (!range) continue;
        // `$1`/`$&` 只在正则模式展开；字面模式里替换文本就是字面文本。
        const text = expandReplacement(replacement, matches[at], flags);
        tr.insertText(text, range.from, range.to);
        applied += 1;
      }
      if (applied === 0) return;
      editor.view.dispatch(tr);
      // 焦点仍在查找框：替换完接着按回车找下一个，是查找替换的常态节奏。
      // 高亮由插件按 step map 重映射（见 extensions/searchHighlight.ts），
      // 不需要在这里重画；再画一次反而会与「替换后的文档」对不上。
    },
    focusEditor: () => getEditor()?.commands.focus(),
  });

  return {
    openFind: () => panel.openFind(),
    openReplace: () => panel.openReplace(),
    refresh: () => refreshSearchPanel(),
  };
}
