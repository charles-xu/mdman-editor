/** Right-click context menu items; the menu itself is owned by contextMenu.ts. */
import type { Editor } from '@tiptap/core';
import type { ContextMenuItem } from './contextMenu';
import type { ReviewUiDeps } from './reviewUi';
import type { SpellState } from './extensions/spellcheck';
import type { ToolbarHandle } from './toolbar';
import {
  dispatchSpellRefresh,
  misspellingAt,
  replaceMisspelling,
} from './extensions/spellcheck';
import { foldAllHeadings, unfoldAllHeadings } from './extensions/headingFold';
import { selectTableCellAt, tableMenuItems } from './extensions/tableControls';
import { rememberPreDeleteAnchor } from './undoAnchor';
import { addReviewAtSelection } from './reviewUi';
import { exportDialogOpen } from './exportDialog';
import { openShortcutDialog } from './shortcutDialog';
import {
  blockNodeAt,
  copySelectionMarkdown,
  copySelectionRich,
  copySelectionText,
  pasteAsPlainText,
} from './clipboardWiring';

export interface ContextMenuWiringOptions {
  getEditor: () => Editor | null;
  isReadOnly: () => boolean;
  getToolbar: () => ToolbarHandle | undefined;
  reviewUiDeps: ReviewUiDeps;
  lintPanel: { open(): void };
  metaPanel: { open(): void };
  reviewPanel: { toggle(): void };
  toast: (message: string, anchor?: { x: number; y: number }, ms?: number) => void;
  requestHost: (request: 'docx.exportDialog' | 'docx.exportAgain' | 'export.html' | 'export.epub' | 'export.pdf' | 'toggleSourceMode' | 'diagnostics', line?: number) => void;
  topVisibleFileLine: () => number | undefined;
  toggleReadOnly: () => void;
  getSpellState: () => SpellState;
  persistSpellState: () => void;
  refreshToolbar: () => void;
  postShortcuts: (shortcuts: Record<string, string>) => void;
}

export function createContextMenuWiring(options: ContextMenuWiringOptions): { items(x: number, y: number): ContextMenuItem[] } {
  const items = (x: number, y: number): ContextMenuItem[] => {
    const editor = options.getEditor();
    const readOnly = options.isReadOnly();
    const toolbar = options.getToolbar();
    const list: ContextMenuItem[] = [];
    const pushSeparator = (id: string): void => {
      if (list.length === 0 || list[list.length - 1].separator) return;
      list.push({ id, label: '', separator: true });
    };

    let inTable = false;
    try {
      const hit = editor?.view.posAtCoords({ left: x, top: y })?.pos;
      if (hit !== undefined && editor) inTable = selectTableCellAt(editor, hit);
    } catch {
      inTable = false;
    }
    if (!readOnly && inTable && editor) {
      list.push({ id: 'table-menu', label: '表格', children: tableMenuItems(editor) });
      pushSeparator('sep-table');
    }

    const block = blockNodeAt(editor, x, y);
    if (!readOnly && block) {
      list.push({
        id: `delete-${block.kind}`,
        label: `删除${block.kind === 'blockMath' ? '公式' : '图表'}`,
        hint: 'Del',
        danger: true,
        run: () => {
          if (!editor) return;
          rememberPreDeleteAnchor(editor);
          editor.chain().focus().deleteSelection().run();
        },
      });
      pushSeparator('sep-block');
    }

    if (toolbar && !toolbar.isVisible()) {
      list.push({
        id: 'toolbar-show',
        label: '显示编辑工具栏',
        hint: '加粗 / 斜体 / 标题…',
        run: () => toolbar.show(),
      });
      pushSeparator('sep-toolbar');
    }

    let spell: ReturnType<typeof misspellingAt> | null = null;
    try {
      const withPoint = document as Document & {
        caretRangeFromPoint?: (x: number, y: number) => Range | null;
      };
      const range = withPoint.caretRangeFromPoint?.call(document, x, y);
      if (range && editor) {
        const pos = editor.view.posAtDOM(range.startContainer, range.startOffset);
        spell = misspellingAt(editor, pos);
      }
    } catch {
      spell = null;
    }
    if (!readOnly && spell && spell.suggestions.length > 0) {
      const suggestions: ContextMenuItem[] = spell.suggestions.map(suggestion => ({
        id: `spell-${suggestion}`,
        label: suggestion,
        hint: '替换',
        run: () => replaceMisspelling(editor!, spell!.from, spell!.to, suggestion),
      }));
      suggestions.push({ id: 'sep-spell-ignore', label: '', separator: true });
      suggestions.push({
        id: 'spell-ignore',
        label: `忽略「${spell.word}」`,
        run: () => {
          options.getSpellState().ignored[spell!.word.toLowerCase()] = true;
          options.persistSpellState();
          if (editor) dispatchSpellRefresh(editor);
        },
      });
      list.push({ id: 'spell-menu', label: `拼写建议：${spell.word}`, children: suggestions });
      pushSeparator('sep-spell');
    }

    const beforeClipboard = list.length;
    if (editor && !editor.state.selection.empty) {
      list.push({ id: 'copy', label: '复制', hint: 'Ctrl+C', run: () => copySelectionRich(editor) });
      list.push({
        id: 'copy-as',
        label: '复制为',
        children: [
          { id: 'copy-as-text', label: '纯文本', run: () => copySelectionText(editor) },
          { id: 'copy-as-markdown', label: 'Markdown', run: () => copySelectionMarkdown(editor) },
        ],
      });
    }
    if (!readOnly) {
      list.push({
        id: 'paste-plain',
        label: '粘贴为纯文本',
        hint: 'Ctrl+Shift+V',
        run: () => { void pasteAsPlainText(editor, options.toast); },
      });
    }
    if (list.length > beforeClipboard) pushSeparator('sep-clip');

    if (!readOnly && editor) {
      list.push({ id: 'review-add', label: '添加批注…', run: () => addReviewAtSelection(options.reviewUiDeps, x, y) });
    }

    list.push({
      id: 'export-menu',
      label: '导出',
      children: [
        {
          id: 'export',
          label: '导出为 Word…',
          hint: '模板 / 章节号 / 位置',
          disabled: exportDialogOpen(),
          run: () => options.requestHost('docx.exportDialog'),
        },
        {
          id: 'export-again',
          label: '再导出（用上次的设置）',
          disabled: exportDialogOpen(),
          run: () => options.requestHost('docx.exportAgain'),
        },
        { id: 'sep-export-formats', label: '', separator: true },
        { id: 'export-html', label: '导出为 HTML…', run: () => options.requestHost('export.html') },
        { id: 'export-epub', label: '导出为 EPUB…', run: () => options.requestHost('export.epub') },
        { id: 'export-pdf', label: '导出为 PDF…', run: () => options.requestHost('export.pdf') },
      ],
    });

    if (readOnly) {
      list.push({
        id: 'fold-menu',
        label: '折叠',
        children: [
          { id: 'fold-all', label: '折叠全部章节', run: () => { if (editor) foldAllHeadings(editor); } },
          { id: 'unfold-all', label: '展开全部章节', run: () => { if (editor) unfoldAllHeadings(editor); } },
        ],
      });
    }

    list.push({
      id: 'readonly',
      label: readOnly ? '退出只读预览' : '只读预览',
      hint: 'Ctrl+Alt+R',
      run: () => options.toggleReadOnly(),
    });

    const more: ContextMenuItem[] = [
      { id: 'source', label: '打开/关闭原始源码', hint: '并排', run: () => options.requestHost('toggleSourceMode', options.topVisibleFileLine()) },
      { id: 'lint', label: '文档体检', run: () => { options.lintPanel.open(); options.refreshToolbar(); } },
      { id: 'meta', label: '文档属性…', run: () => { options.metaPanel.open(); options.refreshToolbar(); } },
      { id: 'review-panel', label: '批注面板', run: () => { options.reviewPanel.toggle(); options.refreshToolbar(); } },
    ];
    more.push(
      {
        id: 'shortcuts',
        label: '快捷键设置…',
        hint: '自定义全部快捷键',
        run: () => {
          openShortcutDialog(shortcuts => options.postShortcuts(shortcuts));
        },
      },
      { id: 'diagnostics', label: '显示诊断', run: () => options.requestHost('diagnostics') }
    );
    list.push({ id: 'more', label: '更多', children: more });
    return list;
  };
  return { items };
}
