/** TipTap composition for the live Markdown view. */
import { Editor, type EditorOptions } from '@tiptap/core';
import { Fragment, Slice, type Node as PmNode } from '@tiptap/pm/model';
import { StarterKit } from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { TableKit } from '@tiptap/extension-table';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight';

import { Mermaid, configureMermaid } from './extensions/mermaid';
import { Plantuml } from './extensions/plantuml';
// 测试要断言「几张图正开着源码编辑」——那个计数在 mermaid 模块里，而测试只 import
// 这个入口（`dist/test/realEditor.js`）。从这里转出去，测试就不必再单独打一个 bundle。
export { editingMermaidCount } from './extensions/mermaid';
export { editingPlantumlCount } from './extensions/plantuml';
import { LiveImage, ParagraphKeepingImages } from './extensions/image';
import { PreservedHtml } from './extensions/preservedHtml';
import { PageBreak } from './extensions/pageBreak';
import { TaskListInput } from './extensions/taskListInput';
import { FootnoteDef, FootnoteRef, FootnoteSyntax } from './extensions/footnotes';
import { MermaidNormalize } from './extensions/mermaidNormalize';
import { TableHeaderNormalize } from './extensions/tableHeaderNormalize';
import { Spellcheck, DEFAULT_SPELL_STATE, type SpellState } from './extensions/spellcheck';
import { dispatchShortcut, configureShortcuts, type HostBridge, type ShortcutContext } from './shortcuts';
import { transformOfficeHtml } from './pasteNormalize';
import { insertPlainText } from './plainPaste';
import { ColumnEdit } from './columnEdit';
import { TableControls } from './extensions/tableControls';
import { Toc } from './extensions/tableOfContents';
import { createSlashMenu } from './slashMenu';
import { createMathExtensions } from './extensions/math';
import { attachLowlightRefresh, deferredLowlight } from './extensions/deferredLowlight';
import { SearchHighlight } from './extensions/searchHighlight';
import { ReviewHighlight } from './review';
import { HeadingNumbering } from './extensions/headingNumbering';
import { AutoPair } from './extensions/autoPair';
import { HeadingFold } from './extensions/headingFold';
import { ReadOnlyGuard } from './extensions/readOnlyGuard';
import { handleSourceKey } from './sourcePanelKeys';
import { serializeWithBlockEscapes } from './markdownEscape';

// 测试要断言「几张公式正开着源码面板」——那个计数在 math 模块里，而测试只 import
// 这个入口（`dist/test/realEditor.js`）。与 `editingMermaidCount` 同样从这里转出去。
export { editingMathCount } from './extensions/math';
export { insertBlockMath, EXAMPLE_BLOCK_MATH } from './extensions/math';
export { refreshHeadingNumbers } from './extensions/headingNumbering';

export interface EditorSettings {
  mermaidTheme: string;
  mermaidLook: 'classic' | 'handDrawn' | 'neo';
  /** 标题自动编号开关（mdman.headingNumbering）；缺省 = 不显示。 */
  headingNumberingEnabled?: () => boolean;
  /** 自动配对括号与引号开关（mdman.autoPair）；缺省 = 开启。 */
  autoPairEnabled?: () => boolean;
  /** 自定义快捷键（mdman.shortcuts，动作 ID → 组合键）；缺省 = 全部默认。 */
  shortcuts?: Record<string, string>;
  /** 只读预览状态；开启时拒绝一切文档修改事务（外部内容替换除外）。 */
  readOnlyEnabled?: () => boolean;
}

export interface EditorCallbacks {
  onDocumentChanged: () => void;
  onLinkClick: (href: string) => void;
  /** A diagram failed to render. Surfaced to the host so it is not silent. */
  onRenderError?: (kind: string, source: string, message: string) => void;
  /** Host-side actions the shortcuts need but the renderer cannot do itself. */
  host?: HostBridge;
  toggleFocusMode?: () => void;
  toggleTypewriterMode?: () => void;
  toggleToolbar?: () => void;
  toggleReadOnly?: () => void;
  isReadOnly?: () => boolean;
  /** Something about pasted content the user should be told about. */
  onPasteWarning?: (warning: string) => void;
  /** Spelling-check state (ignored words). Defaults to empty; missing = no ignore list. */
  spellState?: () => SpellState;
  /** Only the inline formula case reaches this: open the anchored prompt. */
  onMathEdit?: (kind: 'inline' | 'block', latex: string, pos: number) => void;
  /** Called before a whole-block delete, so Undo can restore the caret position. */
  onBeforeBlockDelete?: () => void;
}

export function buildExtensions(
  settings: EditorSettings,
  mermaidNode: unknown = Mermaid,
  callbacks: EditorCallbacks = { onDocumentChanged: () => {}, onLinkClick: () => {} },
  plantumlNode: unknown = Plantuml
): NonNullable<EditorOptions['extensions']> {
  return [
    StarterKit.configure({
      // CodeBlockLowlight replaces it; registering both corrupts serialization.
      codeBlock: false,
      // ParagraphKeepingImages replaces it: upstream unwraps a single-image
      // paragraph into a bare image node, which is invalid inside a blockquote
      // or list item now that the image is an inline node (see image.ts).
      paragraph: false,
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      link: {
        // The host owns navigation: window.open inside a webview is a dead end.
        openOnClick: false,
        autolink: true,
        defaultProtocol: 'https',
      },
    }),
    CodeBlockLowlight.configure({ lowlight: deferredLowlight, defaultLanguage: null }),
    TableKit.configure({ table: { resizable: false, handleWidth: 5, cellMinWidth: 40 } }),
    // StarterKit has no task lists. Without these, `- [ ] 待办` is silently
    // mangled on the first save - caught by test/roundtrip.realEditor.test.mjs.
    TaskList,
    // TipTap 自带的 taskItem input rule 包不出合法结构，见该文件注释。
    TaskListInput,
    TaskItem.configure({ nested: true }),
    // marked 17 没有脚注支持，两个节点与 tokenizer 都得自带。
    FootnoteRef,
    FootnoteDef,
    FootnoteSyntax,
    // Math nodes are local (see extensions/math.ts): KaTeX is loaded on first
    // formula instead of living in the entry bundle. Double-clicking a BLOCK
    // formula expands its own source panel (like mermaid); an INLINE one asks
    // the caller for the anchored prompt.
    ...createMathExtensions({
      katexOptions: { throwOnError: false, output: 'htmlAndMathml' },
      callbacks: {
        onEditRequest: callbacks.onMathEdit,
        onBeforeDelete: () => callbacks.onBeforeBlockDelete?.(),
      },
    }),
    (mermaidNode as typeof Mermaid).configure({
      theme: settings.mermaidTheme,
      look: settings.mermaidLook,
      debounce: 250,
      onRenderError: (source, message) => callbacks.onRenderError?.('mermaid', source, message),
      onBeforeDelete: () => callbacks.onBeforeBlockDelete?.(),
    }),
    (plantumlNode as typeof Plantuml).configure({
      debounce: 250,
      onRenderError: (source, message) => callbacks.onRenderError?.('plantuml', source, message),
      onBeforeDelete: () => callbacks.onBeforeBlockDelete?.(),
    }),
    // Raw HTML blocks keep their own source text, so `<video>`, `<details>`,
    // `<div align="center">` and HTML comments survive a save instead of
    // silently vanishing the way they do in most WYSIWYG markdown editors.
    // 手敲围栏时走的是 CodeBlock 输入规则，生成的是 codeBlock 节点，永远没有
    // 预览；这一层把它归一成 mermaid 节点。
    MermaidNormalize,
    TableHeaderNormalize,
    ColumnEdit,
    HeadingNumbering.configure({
      enabled: settings.headingNumberingEnabled ?? (() => false),
    }),
    AutoPair.configure({
      enabled: settings.autoPairEnabled ?? (() => true),
    }),
    HeadingFold.configure({
      enabled: settings.readOnlyEnabled ?? (() => false),
    }),
    ReadOnlyGuard.configure({
      enabled: settings.readOnlyEnabled ?? (() => false),
    }),
    PreservedHtml,
    // 分页符是自定义语法（Markdown 没有分页符）：独立一行的 `<!-- pagebreak -->`，
    // 标准阅读器忽略它，导出 DOCX 时转成 Word 分页符。`---` 仍然是分隔线。
    PageBreak,
    ParagraphKeepingImages,
    LiveImage,
    TableControls,
    Toc,
    createSlashMenu(),
    // 查找高亮：装饰而非 DOM 改动，所以既不进 Markdown 也不进撤销栈（与拼写
    // 波浪线同一条口径）。面板自己在 searchPanel.ts，这里只提供画高亮的能力。
    SearchHighlight,
    ReviewHighlight,
    Spellcheck.configure({
      getState: callbacks.spellState ?? (() => DEFAULT_SPELL_STATE),
    }),
    Markdown.configure({ indentation: { style: 'space', size: 2 } }),
  ];
}

/**
 * 找出 slice 里第一个 `tableHeader` 的类型，没有就返回 null。
 *
 * 只用来做「要不要处理」的快速判定——真正的替换在 `demoteTableHeaders` 里。
 */
function findHeaderType(slice: Slice): PmNode['type'] | null {
  let found: PmNode['type'] | null = null;
  slice.content.descendants(node => {
    if (found) return false;
    if (node.type.name === 'tableHeader') found = node.type;
    return true;
  });
  return found;
}

/**
 * 把 slice 里所有 `tableHeader` 换成 `tableCell`，**其余一律不动**。
 *
 * `openStart` / `openEnd` 原样保留——它们决定了粘贴是「插在光标处」还是「替换
 * 选中的那部分」，ProseMirror 的合并语义全靠它们。第一版重建 slice 时丢了这两个
 * 值，结果「选四列复制到相同区域没完整覆盖、表格变乱」。
 */
function demoteTableHeaders(slice: Slice): Slice {
  const toCell = (node: PmNode): PmNode => {
    if (node.type.name === 'tableHeader') {
      const schema = node.type.schema;
      const cellType = schema.nodes.tableCell;
      return cellType ? cellType.create(node.attrs, node.content, node.marks) : node;
    }
    if (node.childCount === 0) return node;
    const children: PmNode[] = [];
    node.forEach(child => children.push(toCell(child)));
    return node.copy(Fragment.fromArray(children));
  };
  const content: PmNode[] = [];
  slice.content.forEach(child => content.push(toCell(child)));
  if (content.every((node, index) => node === slice.content.child(index))) return slice;
  return new Slice(Fragment.fromArray(content), slice.openStart, slice.openEnd);
}

/** 剪掉剪贴板 HTML 里 data-pm-slice 的表格祖先上下文，并处理单格表格外壳。 */
export function dropTableSliceContext(html: string): string {
  if (!html.includes('data-pm-slice')) return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const holder = doc.querySelector('[data-pm-slice]');
  if (!holder) return html;

  const raw = holder.getAttribute('data-pm-slice') ?? '';
  // 格式：`<openStart> <openEnd>[ -<openIsolating>] <JSON 祖先数组>`。
  const match = /^(\d+) (\d+(?: -\d+)?) (.*)$/.exec(raw);
  if (!match) return html;

  let context: unknown;
  try {
    context = JSON.parse(match[3]);
  } catch {
    return html; // 手改过的属性、或来自别的编辑器，原样放行
  }
  if (!Array.isArray(context)) return html;

  const tableRoles = new Set(['table', 'tableRow', 'tableCell', 'tableHeader']);
  const cellRoles = new Set(['tableRow', 'tableCell', 'tableHeader']);
  // 上下文是 [[type, attrs], [type, attrs], …] 的扁平数组。
  const kept: unknown[] = [];
  let removed = 0;
  let insideCell = false;
  for (let index = 0; index + 1 < context.length; index += 2) {
    const name = context[index];
    if (typeof name === 'string' && tableRoles.has(name)) {
      removed += 1;
      if (cellRoles.has(name)) insideCell = true;
      continue;
    }
    kept.push(context[index], context[index + 1]);
  }
  if (removed === 0) return html;

  if (insideCell) {
    const top = doc.body.children.length === 1 ? doc.body.firstElementChild : null;
    if (top && top.tagName === 'TABLE') {
      const table = top as HTMLTableElement;
      const rows = table.rows;
      if (rows.length === 1 && rows[0].cells.length === 1) {
        const cell = rows[0].cells[0];
        const colspan = Number(cell.getAttribute('colspan') ?? '1');
        const rowspan = Number(cell.getAttribute('rowspan') ?? '1');
        if (colspan <= 1 && rowspan <= 1) return cell.innerHTML;
      }
    }
  }

  // 去掉祖先之后 openStart/openEnd 同步收窄，否则 closeSlice 会试图从只剩段落的
  // slice 里再「打开」几层；两侧各减 min(removed, 原值)，不低于 0。
  const removedOpenStart = Math.min(Number(match[1]) || 0, removed);
  const openEndToken = match[2].split(' ')[0];
  const removedOpenEnd = Math.min(Number(openEndToken) || 0, removed);
  holder.setAttribute(
    'data-pm-slice',
    `${Number(match[1]) - removedOpenStart} ${Number(openEndToken) - removedOpenEnd} ${JSON.stringify(kept)}`
  );

  return `<body>${doc.body.innerHTML}</body>`;
}

/**
 * 顶层段落以 `#`、`- `、`1. `、`|` 开头时，转义在解析时已被吃掉，序列化会把它
 * 重新写成块语法（Word 导入保留的 `\# license_policy.yaml` 一保存就变标题）。
 * 在序列化出口补回反斜杠；改的是副本，不进文档历史。
 */
export function installBlockEscapes(editor: Editor): void {
  const base = editor.getMarkdown.bind(editor);
  editor.getMarkdown = () => {
    // getMarkdown() 内部忽略参数、总是序列化 editor.getJSON()；要改副本得直接走
    // markdown manager 的 serialize。
    const manager = (editor as unknown as { markdown?: { serialize?: (json: unknown) => string } }).markdown;
    if (!manager || typeof manager.serialize !== 'function') return base();
    return serializeWithBlockEscapes(editor.getJSON(), (json) => (manager.serialize as (j: unknown) => string).call(manager, json));
  };
}

/** Markdown for the current selection (context menu "copy as"). */
export function markdownForSelection(editor: Editor): string {
  const { from, to } = editor.state.selection;
  if (from >= to) return '';
  const slice = editor.state.doc.slice(from, to);
  const nodes: unknown[] = [];
  let inline: unknown[] = [];
  const flushInline = (): void => {
    if (inline.length === 0) return;
    nodes.push({ type: 'paragraph', content: inline });
    inline = [];
  };
  slice.content.forEach(node => {
    if (node.isInline) {
      inline.push(node.toJSON());
    } else {
      flushInline();
      nodes.push(node.toJSON());
    }
  });
  flushInline();

  const manager = (editor as unknown as { markdown?: { serialize?: (json: unknown) => string } }).markdown;
  if (manager && typeof manager.serialize === 'function' && nodes.length > 0) {
    try {
      const out = serializeWithBlockEscapes(
        { type: 'doc', content: nodes } as never,
        json => (manager.serialize as (j: unknown) => string).call(manager, json)
      );
      if (out.trim().length > 0) return out.replace(/\s+$/, '');
    } catch {
      // Fall back to plain text below.
    }
  }
  return editor.state.doc.textBetween(from, to, '\n');
}

export function createEditor(
  element: HTMLElement,
  settings: EditorSettings,
  callbacks: EditorCallbacks
): Editor {
  configureMermaid({ theme: settings.mermaidTheme, look: settings.mermaidLook });
  configureShortcuts(settings.shortcuts);

  const noopHost: HostBridge = {
    editLink: () => {},
    insertImage: () => {},
    toggleSourceMode: () => {},
    toggleSidebar: () => {},
  };

  /** 下一次 paste 事件是否走「粘贴为纯文本」。 */
  let plainPastePending = false;

  const editor = new Editor({
    element,
    // Content is always pushed through setContent() so the markdown parser is
    // the single entry point; an empty doc beats a guessed one.
    content: '',
    extensions: buildExtensions(settings, Mermaid, callbacks),
    editorProps: {
      attributes: {
        class: 'mle-content',
        spellcheck: 'false',
        autocorrect: 'off',
        'aria-label': 'Markdown live editor',
      },
      handleKeyDown: (view, event) => {
        // Ctrl+Shift+V：只打标记、放行原生 paste 事件（见 plainPastePending）。
        const key = event.key.toLowerCase();
        if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && key === 'v') {
          plainPastePending = true;
          return false;
        }
        // 别的键先清掉上一次没等到 paste 的标记，避免下一次普通粘贴被误判。
        plainPastePending = false;
        // 源码面板（mermaid / 公式）自己的按键先处理：那是**本扩展画的 UI**，
        // 与快捷键方案无关。Tab / Enter 在这里必须被认领 ——
        // contenteditable 的两个默认行为都会把源码编辑弄坏：
        //   - Tab 把焦点移到下一个可聚焦元素（也就是「完成」按钮）；
        //   - Enter 让 ProseMirror 切开当前文本块（图被切成两块，第二块掉到围栏外）。
        // 两者都有实测，见 sourcePanelKeys.ts 的头部注释。
        if (handleSourceKey(view, event as KeyboardEvent)) return true;
        const ctx: ShortcutContext = {
          editor,
          host: callbacks.host ?? noopHost,
          toggleFocusMode: callbacks.toggleFocusMode ?? (() => {}),
          toggleTypewriterMode: callbacks.toggleTypewriterMode ?? (() => {}),
          toggleToolbar: callbacks.toggleToolbar ?? (() => {}),
          toggleReadOnly: callbacks.toggleReadOnly ?? (() => {}),
          isReadOnly: callbacks.isReadOnly ?? (() => false),
        };
        return dispatchShortcut(event as KeyboardEvent, ctx);
      },
      /** Word/Excel paste HTML without <th>; promote the first row to header for GFM. */
      transformPastedHTML: (html) => {
        const result = transformOfficeHtml(html);
        for (const warning of result.warnings) callbacks.onPasteWarning?.(warning);
        return dropTableSliceContext(result.untouched ? html : result.html);
      },
      /** 把粘贴内容里的 tableHeader 降级成 tableCell。 */
      transformPasted: slice => {
        const headerType = slice.content.childCount > 0 ? findHeaderType(slice) : null;
        if (!headerType) return slice;
        return demoteTableHeaders(slice);
      },
      /** 光标在表格里而粘贴整张表时，先挪到表外再粘，避免被外层表格展平。 */
      handlePaste: (view, event, slice) => {
        if (plainPastePending) {
          plainPastePending = false;
          event.preventDefault();
          const text = event.clipboardData?.getData('text/plain') ?? '';
          if (text) insertPlainText(view, text);
          return true;
        }
        let hasWholeTable = false;
        slice.content.descendants(node => {
          if (node.type.name === 'table') hasWholeTable = true;
        });
        if (!hasWholeTable) return false;

        const { $from } = view.state.selection;
        let tableDepth = -1;
        for (let depth = $from.depth; depth > 0; depth -= 1) {
          if ($from.node(depth).type.name === 'table') {
            tableDepth = depth;
            break;
          }
        }
        if (tableDepth < 0) return false;

        const after = $from.after(tableDepth);
        if (after > view.state.doc.content.size) return false;

        const insertAt = Math.min(after, view.state.doc.content.size);
        const tr = view.state.tr.replaceWith(insertAt, insertAt, slice.content).scrollIntoView();
        view.dispatch(tr);
        return true;
      },
      handleDOMEvents: {
        click: (_view, event) => {
          const target = event.target as HTMLElement | null;
          const anchor = target?.closest?.('a');
          if (!anchor) return false;
          if (!(event.ctrlKey || event.metaKey)) return false;
          const href = anchor.getAttribute('href');
          if (href) callbacks.onLinkClick(href);
          event.preventDefault();
          return true;
        },
      },
    },
  });

  editor.on('update', () => callbacks.onDocumentChanged());
  installBlockEscapes(editor);
  // Code highlighting loads on first sight of a code block; the deferred
  // stand-in refreshes the decorations once the grammars arrive.
  attachLowlightRefresh(editor);
  return editor;
}
