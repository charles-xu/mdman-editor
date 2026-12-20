/**
 * TipTap composition for the live Markdown view.
 *
 * Dependency policy (learned from concretios/markdown-for-humans): every direct
 * `@tiptap/*` package is pinned to ONE exact version and ProseMirror is only
 * ever imported through `@tiptap/pm/*`. Never mix families - serialization and
 * selection mapping break in ways that look like data loss.
 *
 * `buildExtensions()` is shared with `roundtripHarness.ts`, so the extension set
 * the tests measure can never drift away from the one that ships.
 */
import { Editor, type EditorOptions } from '@tiptap/core';
import { Fragment, Slice, type Node as PmNode } from '@tiptap/pm/model';
import { StarterKit } from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { TableKit } from '@tiptap/extension-table';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight';

import { Mermaid, configureMermaid } from './extensions/mermaid';
// 测试要断言「几张图正开着源码编辑」——那个计数在 mermaid 模块里，而测试只 import
// 这个入口（`dist/test/realEditor.js`）。从这里转出去，测试就不必再单独打一个 bundle。
export { editingMermaidCount } from './extensions/mermaid';
import { LiveImage } from './extensions/image';
import { PreservedHtml } from './extensions/preservedHtml';
import { PageBreak } from './extensions/pageBreak';
import { TaskListInput } from './extensions/taskListInput';
import { FootnoteDef, FootnoteRef, FootnoteSyntax } from './extensions/footnotes';
import { MermaidNormalize } from './extensions/mermaidNormalize';
import { TableHeaderNormalize } from './extensions/tableHeaderNormalize';
import { Spellcheck, DEFAULT_SPELL_STATE, type SpellState } from './extensions/spellcheck';
import { dispatchShortcut, type HostBridge, type ShortcutContext } from './shortcuts';
import { transformOfficeHtml } from './pasteNormalize';
import { TableControls } from './extensions/tableControls';
import { Toc } from './extensions/tableOfContents';
import { createSlashMenu } from './slashMenu';
import { createMathExtensions } from './extensions/math';
import { attachLowlightRefresh, deferredLowlight } from './extensions/deferredLowlight';
import { SearchHighlight } from './extensions/searchHighlight';
import { HeadingNumbering } from './extensions/headingNumbering';
import { AutoPair } from './extensions/autoPair';
import { handleSourceKey } from './sourcePanelKeys';

// 测试要断言「几张公式正开着源码面板」——那个计数在 math 模块里，而测试只 import
// 这个入口（`dist/test/realEditor.js`）。与 `editingMermaidCount` 同样从这里转出去。
export { editingMathCount } from './extensions/math';
export { refreshHeadingNumbers } from './extensions/headingNumbering';

export interface EditorSettings {
  mermaidTheme: string;
  mermaidLook: 'classic' | 'handDrawn' | 'neo';
  /** 标题自动编号开关（mdman.headingNumbering）；缺省 = 不显示。 */
  headingNumberingEnabled?: () => boolean;
  /** 自动配对括号与引号开关（mdman.autoPair）；缺省 = 开启。 */
  autoPairEnabled?: () => boolean;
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
  /** Something about pasted content the user should be told about. */
  onPasteWarning?: (warning: string) => void;
  /** Spelling-check state (ignored words). Defaults to empty; missing = no ignore list. */
  spellState?: () => SpellState;
  /**
   * Only the INLINE formula case reaches this: double-clicking one opens the
   * anchored prompt at the formula (see `anchoredPrompt.ts`). A BLOCK formula
   * expands its own in-place panel instead, exactly like a mermaid diagram, so
   * it needs nothing from the caller.
   */
  onMathEdit?: (kind: 'inline' | 'block', latex: string, pos: number) => void;
  /** Called before a whole-block delete, so Undo can restore the caret position. */
  onBeforeBlockDelete?: () => void;
}

export function buildExtensions(
  settings: EditorSettings,
  mermaidNode: unknown = Mermaid,
  callbacks: EditorCallbacks = { onDocumentChanged: () => {}, onLinkClick: () => {} }
): NonNullable<EditorOptions['extensions']> {
  return [
    StarterKit.configure({
      // CodeBlockLowlight replaces it; registering both corrupts serialization.
      codeBlock: false,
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
    // Raw HTML blocks keep their own source text, so `<video>`, `<details>`,
    // `<div align="center">` and HTML comments survive a save instead of
    // silently vanishing the way they do in most WYSIWYG markdown editors.
    // 手敲围栏时走的是 CodeBlock 输入规则，生成的是 codeBlock 节点，永远没有
    // 预览；这一层把它归一成 mermaid 节点。
    MermaidNormalize,
    TableHeaderNormalize,
    HeadingNumbering.configure({
      enabled: settings.headingNumberingEnabled ?? (() => false),
    }),
    AutoPair.configure({
      enabled: settings.autoPairEnabled ?? (() => true),
    }),
    PreservedHtml,
    // 分页符是自定义语法（Markdown 没有分页符）：独立一行的 `<!-- pagebreak -->`，
    // 标准阅读器忽略它，导出 DOCX 时转成 Word 分页符。`---` 仍然是分隔线。
    PageBreak,
    LiveImage,
    TableControls,
    Toc,
    createSlashMenu(),
    // 查找高亮：装饰而非 DOM 改动，所以既不进 Markdown 也不进撤销栈（与拼写
    // 波浪线同一条口径）。面板自己在 searchPanel.ts，这里只提供画高亮的能力。
    SearchHighlight,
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

/**
 * 剪掉剪贴板 HTML 里 `data-pm-slice` 的**表格祖先上下文**，其他上下文原样保留。
 *
 * ── 用户 2026-12-16 报的 ──
 *
 * 「在单元格里复制内容，复制到另一个单元格里，注意不是复制单元格，而是里面的内容，
 *  内容不能复制过去，并且会在表格后面添加一个表格，且复制内容是此表格的表头」
 *
 * 三条症状同源：
 *
 * 1. 在单元格里选中一段文字复制，ProseMirror 序列化时会写
 *    `data-pm-slice="1 1 [&quot;table&quot;,null,&quot;tableRow&quot;,null,&quot;tableCell&quot;,null]"`
 *    —— 括号里记的是这段文字的**祖先节点**，不是内容本身。
 * 2. 粘贴时 `parseFromClipboard` 里的 `addContext()` 照着这份上下文，用
 *    `table > tableRow > tableCell > p` 把那段文字重新包成一张完整的表。
 * 3. 于是 `handlePaste` 的「粘的是整张表 → 挪到表外」分支被触发，新表出现在表格
 *    后面，而它唯一那一行正是被包装出来的内容，落在表头的位置。
 *
 * 把 `table` / `tableRow` / `tableCell` 这几个带 `tableRole` 的祖先从上下文里去掉，
 * 剩下的（比如 `blockquote`、列表项）继续生效。去掉之后解析出的是普通段落，文字
 * 直接落进光标所在的那一格——正是用户要的。
 *
 * ── 为什么要区分「本来就有的 table」和「被包出来的 table」──
 *
 * 真正的整表复制，剪贴板 HTML 顶层就有 `<table>`，它的 `data-pm-slice` 上下文里
 * **不含** table/tableRow/tableCell（光标的祖先里没有别的表）。所以这条规则不会
 * 影响「复制一整张表贴进来」——那种情况必须继续走 `handlePaste` 的挪位分支。
 *
 * ── 为什么在这里改 HTML 而不是改 slice ──
 *
 * `addContext` 在 `parseFromClipboard` 内部执行，`transformPasted` 拿到 slice 时表
 * 已经包好了，无从分辨它本来是不是表。`transformPastedHTML` 是唯一能改到还没解析的
 * 输入的钩子。
 */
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
  // 上下文是 [[type, attrs], [type, attrs], …] 的扁平数组。
  const kept: unknown[] = [];
  let removed = 0;
  for (let index = 0; index + 1 < context.length; index += 2) {
    const name = context[index];
    if (typeof name === 'string' && tableRoles.has(name)) {
      removed += 1;
      continue;
    }
    kept.push(context[index], context[index + 1]);
  }
  if (removed === 0) return html;

  /**
   * 去掉祖先之后 openStart/openEnd 必须跟着收窄，否则 `closeSlice` 会试图从只剩
   * 段落的 slice 里再「打开」几层。每去掉一层祖先，就从对应一侧减一；两侧都按
   * `min` 收，且不低于 0。openIsolating 那一项（`-N`）整段丢弃——它只描述原来那几层
   * 隔离边界，跟随祖先一起没了。
   */
  const removedOpenStart = Math.min(Number(match[1]) || 0, removed);
  const openEndToken = match[2].split(' ')[0];
  const removedOpenEnd = Math.min(Number(openEndToken) || 0, removed);
  holder.setAttribute(
    'data-pm-slice',
    `${Number(match[1]) - removedOpenStart} ${Number(openEndToken) - removedOpenEnd} ${JSON.stringify(kept)}`
  );

  return `<body>${doc.body.innerHTML}</body>`;
}

export function createEditor(
  element: HTMLElement,
  settings: EditorSettings,
  callbacks: EditorCallbacks
): Editor {
  configureMermaid({ theme: settings.mermaidTheme, look: settings.mermaidLook });

  const noopHost: HostBridge = {
    editLink: () => {},
    insertImage: () => {},
    toggleSourceMode: () => {},
    focusOutline: () => {},
    toggleSidebar: () => {},
  };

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
        // 源码面板（mermaid / 公式）自己的按键先处理：那是**本扩展画的 UI**，
        // 与 Typora 键位开不开无关。Tab / Enter 在这里必须被认领 ——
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
        };
        return dispatchShortcut(event as KeyboardEvent, ctx);
      },
      /**
       * Word and Excel put HTML on the clipboard with no `<th>` at all, and GFM
       * requires a header row. Without this the paste produced an empty header
       * row above the real first row. Also flags merged cells, which GFM cannot
       * represent. See pasteNormalize.ts for the measurements.
       *
       * 另外顺手剪掉 `data-pm-slice` 里的表格祖先上下文，见 `dropTableSliceContext`。
       */
      transformPastedHTML: (html) => {
        const result = transformOfficeHtml(html);
        for (const warning of result.warnings) callbacks.onPasteWarning?.(warning);
        return dropTableSliceContext(result.untouched ? html : result.html);
      },
      /**
       * 把粘贴内容里的 `tableHeader` 降级成 `tableCell`。
       *
       * ── 为什么在 `transformPasted` 而不是 `handlePaste` ──
       *
       * 第一版写在 `handlePaste` 里：自己重建 slice、自己 `replaceSelection`、
       * 然后 `return true`。结果是**接管了插入过程**，把 ProseMirror 自己的
       * 粘贴语义（openStart/openEnd、部分选区替换）丢掉了。用户 2026-12-16 报的
       * 「选了四列一行复制到另一表格相同区域，没有完整覆盖，表格乱了」就是这么来的。
       *
       * `transformPasted` 是 ProseMirror 为「只想改 slice、不想改插入」提供的钩子：
       * 它在解析之后、插入之前运行，返回新的 slice，插入仍由 PM 完成。语义全对上了。
       *
       * ── 为什么要降级 ──
       *
       * GFM 的表格只有一个表头行。拖选表格里**一整行**（那一行可能是表头）粘进另一个
       * 表格时，`<th>` 会被原样插进去，外层表格就多了第二个表头——用户看到的
       * 「第二个表头在表格内部」。粘贴进来的内容是**数据**，不是新的表头。
       *
       * 只降级、不做别的：行的合并/替换语义留给 ProseMirror。
       */
      transformPasted: slice => {
        const headerType = slice.content.childCount > 0 ? findHeaderType(slice) : null;
        if (!headerType) return slice;
        return demoteTableHeaders(slice);
      },
      /**
       * 光标在表格里、而粘贴的是**整张表**时，先挪到表外再粘。
       *
       * 这个必须留在 `handlePaste`：它不是「改 slice」，而是「换一个落点」。
       * `replaceSelection(slice)` 把一个 table 插进另一个 table 的单元格时，外层表格
       * 会把粘贴的行展平进来（实测形状 `HHr`：一个表格两个表头）。挪到表外后得到的是
       * 两个独立表格，符合「再贴一张表进来」的意图。
       *
       * 注意只处理**整表**。行（`tableRow`）不在这里挪——用户要的是替换当前行，
       * 行本来就该合并进去；行粘贴的表头问题由上面的 `transformPasted` 解决。
       *
       * 副作用防线在别处：`dropTableSliceContext` 已经保证「从单元格里复制的一段
       * 文字」不会在解析阶段被包成表，所以这里看到的 table 都是**真的**表。
       */
      handlePaste: (view, _event, slice) => {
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
  // Code highlighting loads on first sight of a code block; the deferred
  // stand-in refreshes the decorations once the grammars arrive.
  attachLowlightRefresh(editor);
  return editor;
}
