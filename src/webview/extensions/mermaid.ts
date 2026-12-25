/**
 * Mermaid fences as a first-class block.
 *
 * Shape borrowed from concretios/markdown-for-humans (MIT),
 * `src/webview/extensions/mermaid.ts`: a `block` node with `content: 'text*'`
 * and `code: true`, `priority: 200` so it claims the `code` token before
 * CodeBlock does, and `parseMarkdown` returning `[]` for every other fence so
 * ordinary code blocks stay with the stock serializer.
 *
 * The node keeps the diagram SOURCE as its text content, so serialization is a
 * plain fenced block and the round-trip cannot lose anything.
 */
import { Node, mergeAttributes, type Editor, type NodeViewRendererProps } from '@tiptap/core';
import { isMermaidLanguage } from './mermaidNormalize';
import { showDiagramViewer } from './diagramViewer';
import { sanitizeSvg } from './svgSanitize';
import {
  buildSourceBar,
  createSourcePanel,
  editingSourceCount,
  sourceEditEscapePlugin,
} from './sourceEdit';

export interface MermaidRenderOptions {
  theme: string;
  /**
   * Mermaid 12's `LOOKS` set, nothing else. `neobrutalism` / `redux` used to be
   * listed here and in the setting's enum - mermaid validates `look` against
   * that set and silently ignores anything else, so both values rendered
   * exactly like the default and the setting looked broken.
   */
  look: 'classic' | 'handDrawn' | 'neo';
}

let configured: string = '';
let mermaidPromise: Promise<MermaidModule> | null = null;

/**
 * mermaid 本体（含 elkjs / cytoscape / parser，实测约 5 MB）**不在启动路径上**。
 *
 * 2026-11-29 实测：整份 webview bundle 9.3MB，其中 mermaid 5.07MB；解析执行
 * 约 930ms，而正文渲染只要 45–300ms。这是**首次加载/冷启动**的成本：每个 webview
 * 的 origin 都是新的，V8 编译缓存命中不了。
 *
 * 改成动态 import 后 esbuild 把它拆成独立 chunk：只有文档里真的出现 mermaid
 * 块时才拉取。NodeView 在创建时就把 chunk 请求发出去，渲染要 250ms 防抖之后
 * 才用到它，通常到那时已经就位。
 */
type MermaidModule = { default: typeof import('mermaid').default };

async function loadMermaid(): Promise<MermaidModule> {
  mermaidPromise ??= import('mermaid') as Promise<MermaidModule>;
  return mermaidPromise;
}

/**
 * Baseline validated on this machine (see the mermaid notes in MEMORY.md):
 * `look: neo` + `theme: redux-color`, and `curve: stepAfter` so a build without
 * the ELK layout still draws right angles - with ELK present `curve` is ignored,
 * so setting both costs nothing either way.
 */
const initOptions = (options: MermaidRenderOptions) => ({
  startOnLoad: false,
  securityLevel: 'strict',
  theme: options.theme,
  look: options.look,
  layout: 'elk',
  /**
   * Render labels as SVG `<text>`, not HTML inside `<foreignObject>`.
   *
   * Mermaid defaults this to true (checked in its source: `htmlLabels ?? true`),
   * and the labels are what carry a diagram's words. `svgSanitize` removes
   * `foreignObject` outright - it is a full HTML document embedded in the SVG -
   * so with HTML labels every diagram came out as empty boxes. Pure SVG text
   * needs no such exception, and it renders identically for our diagrams.
   */
  htmlLabels: false,
  flowchart: { curve: 'stepAfter', htmlLabels: false },
} as never);

/**
 * Apply theme/look to the module. Synchronous by design: the chunk may not be
 * loaded yet, so initialisation happens in the background and the first render
 * awaits the same promise (`loadMermaid` is memoised).
 */
export function configureMermaid(options: MermaidRenderOptions): void {
  const signature = `${options.theme}|${options.look}`;
  if (signature === configured) return;
  configured = signature;
  const apply = (module: MermaidModule) => module.default.initialize(initOptions(options));
  void loadMermaid().then(apply).catch(() => { configured = ''; });
}

let counter = 0;

/**
 * NodeView-level render log. `mermaid.render()` succeeding while the view stays
 * blank is a different bug from mermaid failing, and it is invisible from the
 * outside - the preview element exists either way. So the view records what it
 * actually saw.
 */
export const renderLog: Array<{
  view: number;
  sawText: string;
  outcome: 'empty-source' | 'ok' | 'error' | 'stale';
  length: number;
  /** Right after innerHTML: is this preview still inside the live document? */
  attached: boolean;
  /** And one microtask later - PM's DOM observer may have wiped it. */
  stillThere: boolean;
  message?: string;
}> = [];

let viewCounter = 0;

export function resetRenderLog(): void {
  renderLog.length = 0;
}

/**
 * 「正在编辑源码」的登记表现在住在 `sourceEdit.ts` —— 公式节点用的是同一个，
 * 两处手势才不会各说各话。**不要**把 keydown 挂回 NodeView 自己的 dom 上：事件
 * 到不了那里（原因见该文件头部注释）。
 */

/** Test seam: how many diagrams are currently in source-edit mode. */
export function editingMermaidCount(): number {
  return editingSourceCount('mermaid');
}

export interface MermaidOptions extends MermaidRenderOptions {
  /** ms to wait after the last keystroke before re-rendering. */
  debounce: number;
  /**
   * Render failures must reach the host. Silently leaving the preview blank is
   * how "mermaid doesn't render" becomes undebuggable - the preview should show
   * a syntax error, and we additionally report it into diagnostics.
   */
  onRenderError?: (source: string, message: string) => void;
  /** Called just before the viewer's delete button removes the node. */
  onBeforeDelete?: () => void;
}

/** 插入一个带示例内容的 Mermaid 图块（工具栏、快捷键与 `/` 菜单共用）。 */
export function insertMermaid(editor: Editor): boolean {
  return editor
    .chain()
    .focus()
    .insertContent({
      type: 'mermaid',
      attrs: { language: 'mermaid' },
      content: [{ type: 'text', text: 'graph LR\n  草稿 --> 评审 --> 发布' }],
    })
    .run();
}

export const Mermaid = Node.create<MermaidOptions>({
  name: 'mermaid',
  priority: 200,
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  isolating: true,

  addOptions() {
    return { theme: 'redux-color', look: 'neo', debounce: 250, onRenderError: undefined };
  },

  addAttributes() {
    return {
      language: {
        default: 'mermaid',
        parseHTML: element => element.getAttribute('data-language'),
        renderHTML: attributes => ({ 'data-language': attributes.language }),
      },
    };
  },

  parseHTML() {
    return [
      { tag: 'pre[data-language="mermaid"]', preserveWhitespace: 'full' },
      {
        tag: 'pre',
        preserveWhitespace: 'full',
        getAttrs: (element: HTMLElement) => {
          const code = element.querySelector('code');
          if (!code) return false;
          if (code.classList.contains('language-mermaid')) return {};
          if (code.getAttribute('data-language') === 'mermaid') return {};
          return false;
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'pre',
      mergeAttributes(HTMLAttributes, { 'data-language': 'mermaid', class: 'mle-mermaid' }),
      ['code', { class: 'language-mermaid' }, 0],
    ];
  },

  markdownTokenName: 'code',

  parseMarkdown: (token, helpers) => {
    const language = (token.lang || '').toLowerCase();
    // 不再要求非缩进：写在列表项里的围栏也是图，之前那一行让缩进的图永远停在代码框。
    const isMermaidFence = token.type === 'code' && isMermaidLanguage(language);
    if (!isMermaidFence) return [];
    const text = token.text ?? '';
    return helpers.createNode('mermaid', { language: 'mermaid' }, text ? [helpers.createTextNode(text)] : []);
  },

  renderMarkdown: (node, helpers) => {
    const language = (node.attrs?.language as string) || 'mermaid';
    const body = helpers.renderChildren(node.content || [], '\n').replace(/\s+$/, '');
    return `\`\`\`${language}\n${body}\n\`\`\``;
  },

  addNodeView() {
    const debounce = this.options.debounce;
    const onRenderError = this.options.onRenderError;
    const onBeforeDelete = this.options.onBeforeDelete;
    return (props: NodeViewRendererProps) => {
      const viewId = ++viewCounter;
      renderLog.push({
        view: viewId,
        sawText: props.node.textContent.slice(0, 40),
        outcome: 'ok',
        length: 0,
        attached: false,
        stillThere: false,
        message: 'NODEVIEW-CREATED',
      });
      const dom = document.createElement('div');
      // 默认只看图：图是内容，源码是细节，需要时才展开。
      dom.className = 'mle-mermaid-wrap is-preview';
      const preview = document.createElement('div');
      preview.className = 'mle-mermaid-preview';
      preview.title = '单击放大 · 双击编辑源码';

      const source = document.createElement('pre');
      source.className = 'mle-mermaid-source';
      /**
       * 行号列。放在 `contentDOM` **外面**：里面是 ProseMirror 管的文本，切碎
       * 它会打乱光标与选区；外面则由 `ignoreMutation: () => true` 放行。
       *
       * 为什么需要：mermaid 的语法错误报「第 N 行」，没有行号就得自己数。用户
       * 2026-12-15 要求「mermaid 编辑视图里加下行号，方便定位问题」。
       *
       * 行数取自当前源码的换行数——与用户看到的一致（源码区不折行，见
       * `theme.css` 里 `.mle-mermaid-source code` 的说明）。
       */
      const lines = document.createElement('div');
      lines.className = 'mle-source-lines';
      lines.setAttribute('aria-hidden', 'true');
      const code = document.createElement('code');

      let timer: number | undefined;
      let requestId = 0;
      let currentNode = props.node;

      /**
       * Delete from the SOURCE panel - the same action the full-window viewer's
       * delete button performs, offered where the user already is when they
       * decide the block is wrong.
       */
      const onDeleteFromSource = (): void => {
        const pos = props.getPos();
        if (typeof pos !== 'number') return;
        const node = props.editor.view.state.doc.nodeAt(pos);
        if (!node || node.type.name !== 'mermaid') return;
        onBeforeDelete?.();
        props.editor.view.dispatch(
          props.editor.view.state.tr.delete(pos, pos + node.nodeSize)
        );
      };

      const { bar, done } = buildSourceBar({
        className: 'mle-mermaid-bar',
        hint: 'Mermaid 源码 · Esc 完成',
        onDone: () => setMode(false),
        onDelete: onDeleteFromSource,
        deleteLabel: '删除图表',
      });
      source.append(bar, lines, code);
      dom.append(preview, source);

      /**
       * 面板的开合状态。开合、class 切换、登记表挂摘都交给 `createSourcePanel`，
       * 与公式面板共用同一份——两处各写一套时，「关闭时要先记下**旧**状态」这条
       * 约束在其中一处会被忘掉，于是 Esc 默默丢掉用户的修改。
       *
       * 行号跟着源码走。写在 `onEnter` 与 `update` 都会经过的地方，避免两处各
       * 自维护一份「什么时候该刷新」。
       *
       * 数的是**节点文本**而不是 `code.textContent`：`update` 在 ProseMirror
       * 把新内容写进 `contentDOM` **之前**调用，那一刻读 DOM 拿到的是上一轮的
       * 文本（实测：回车新增一行后源码已是 6 行，行号还停在 5）。节点文本总是
       * 新的，创建时也算得对（那时 `code` 还是空的）。
       *
       * 用 `textContent` 而不是逐行建元素：行号是派生内容，重建成一次字符串最
       * 省事；`white-space: pre` 保证它们一行一个，与 `code` 的行高对齐。
       */
      const refreshLineNumbers = (): void => {
        const count = Math.max(1, currentNode.textContent.split('\n').length);
        let out = '1';
        for (let n = 2; n <= count; n += 1) out += `\n${n}`;
        if (lines.textContent !== out) lines.textContent = out;
      };
      refreshLineNumbers();

      /**
       * 当前这个 NodeView 的面板。见 `sourceEdit.ts`：Esc 走登记表而不是挂在
       * `dom` 上，因为事件到不了 `dom`。
       */
      const panel = createSourcePanel({
        root: dom,
        kind: 'mermaid',
        view: props.editor.view,
        getPos: () => props.getPos(),
        nodeSize: () => currentNode.nodeSize,
        onEnter: (wasEditing, reason) => {
          // 展开时把行号对齐到**当前**源码（可能刚被外部改过）。
          refreshLineNumbers();
          // 查找临时露出源码（CSS `:has()`）**不是**编辑态。用户一旦在里面打字
          // 或点进去，会以 `promote` 调进来——此时绝不能碰光标：用户点/敲在哪个
          // 位置就是哪个位置，再搬一次就变成了「跳走」。
          if (reason === 'promote') return;
          // 只在**状态真的变了**的时候动光标。渲染失败的分支每敲一个字都会调
          // `open()`（见下面 catch 里那句「出错时自动展开源码」），而用户改源码
          // 的绝大多数中间状态都是语法非法的 —— 一律把光标搬到源码末尾，用户看到
          // 的就是「打一个字就跳到结尾」。实测（scripts/probe/search-panel.mjs）：
          // 在源码中间敲一个让图非法的字符，光标从 22 跳到 31（= 末尾）。
          if (wasEditing) return;
          // 双击后光标直接落在源码末尾，接着写就行。
          const pos = props.getPos();
          if (typeof pos === 'number') {
            props.editor.commands.setTextSelection(pos + currentNode.nodeSize - 1);
          }
          props.editor.commands.focus();
        },
      });
      const setMode = (editing: boolean): void => {
        if (editing) panel.open();
        else panel.close();
      };

      const sourceText = () => currentNode.textContent;

      const render = async (): Promise<void> => {
        const text = sourceText();
        const id = `mle-mermaid-${(counter += 1)}`;
        const mine = ++requestId;
        if (text.trim().length === 0) {
          preview.textContent = '';
          preview.classList.remove('is-error');
          renderLog.push({
            view: viewId, sawText: text, outcome: 'empty-source', length: 0,
            attached: document.contains(preview), stillThere: false,
          });
          return;
        }
        // 显示「正在加载」而不是空白：chunk 是首次遇到图时才拉的，冷启动那一下
        // 有几百毫秒。空白会被当成「图没了」。
        if (!preview.querySelector('svg') && !preview.classList.contains('is-loading')) {
          preview.classList.add('is-loading');
          preview.textContent = 'Mermaid 渲染中…';
        }
        try {
          // 先把 chunk 请求发出去（`render` 在 250ms 防抖之后才会跑到），再等。
          // 文档里出现 mermaid 块 = 这是一个必须加载它的信号，与「有没有图要渲染」
          // 无关；加载失败走下面同一个 catch，提示语不骗人。
          const module = await loadMermaid();
          const { svg } = await module.default.render(id, text);
          if (mine !== requestId) {
            renderLog.push({
              view: viewId, sawText: text, outcome: 'stale', length: svg.length,
              attached: document.contains(preview), stillThere: false,
            });
            return;
          }
          if (!svg || svg.length === 0) {
            preview.classList.add('is-error');
            preview.textContent = 'Mermaid: 渲染返回空结果';
            onRenderError?.(text, 'empty svg');
            renderLog.push({
              view: viewId, sawText: text, outcome: 'error', length: 0,
              attached: false, stillThere: false, message: 'empty svg',
            });
            return;
          }
          // `securityLevel: 'strict'` already blocks handlers in the source;
          // this is the belt-and-braces pass on the generated markup.
          preview.innerHTML = sanitizeSvg(svg);
          preview.classList.remove('is-error', 'is-loading');
          const attachedNow = document.contains(preview);
          const svgNow = !!preview.querySelector('svg');
          // One task later: has ProseMirror's DOM observer removed it?
          setTimeout(() => {
            renderLog.push({
              view: viewId, sawText: text.slice(0, 40), outcome: 'ok', length: svg.length,
              attached: attachedNow, stillThere: attachedNow && svgNow && !!preview.querySelector('svg'),
              message: svgNow ? 'svg-present' : 'no-svg-immediately',
            });
          }, 0);
          renderLog.push({
            view: viewId, sawText: text.slice(0, 40), outcome: 'ok', length: svg.length,
            attached: attachedNow, stillThere: svgNow,
            message: svgNow ? 'svg-present' : 'no-svg-immediately',
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (mine !== requestId) {
            renderLog.push({
              view: viewId, sawText: text, outcome: 'stale', length: 0,
              attached: document.contains(preview), stillThere: false, message,
            });
            return;
          }
          preview.classList.remove('is-loading');
          preview.classList.add('is-error');
          preview.textContent = `Mermaid: ${message}`;
          onRenderError?.(text, message);
          // 出错时自动展开源码，否则用户看不到可改的东西。
          setMode(true);
          renderLog.push({
            view: viewId, sawText: text, outcome: 'error', length: 0,
            attached: document.contains(preview), stillThere: false, message,
          });
        }
      };

      const schedule = (): void => {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => void render(), debounce);
      };

      /** Must exceed the platform's double-click window (~500 ms on Windows). */
      const DOUBLE_CLICK_WINDOW_MS = 300;
      let openTimer: number | undefined;

      const onDblClick = (event: MouseEvent): void => {
        event.preventDefault();
        // A double click must WIN over the single-click viewer: cancel the
        // pending open before it fires.
        if (openTimer !== undefined) {
          window.clearTimeout(openTimer);
          openTimer = undefined;
        }
        setMode(true);
        schedule();
      };
      /**
       * Clicking the diagram opens the full-window viewer; double-clicking
       * opens the source editor.
       *
       * Both gestures start with the same press, and the viewer is a
       * full-window overlay - if it opened on the first press, the second press
       * would land on the overlay and the `dblclick` would never reach this
       * node view. So the open is DEFERRED past the double-click window and
       * `onDblClick` cancels it. (Measured: opening immediately made
       * double-click look completely dead - "mermaid 编辑菜单调不出来".)
       */
      const onPreviewMouseDown = (event: MouseEvent): void => {
        if (event.button !== 0) return;
        // The second press of a double click only has to cancel the pending
        // open; `onDblClick` does the rest.
        if (event.detail > 1) {
          event.stopPropagation();
          return;
        }
        const rendered = preview.querySelector('svg');
        if (!rendered) return;
        // `stopPropagation` only: `preventDefault` here suppresses the
        // browser's own `dblclick` synthesis, which is how the source editor
        // opens.
        event.stopPropagation();
        // Do NOT touch the selection here. Dispatching a NodeSelection makes
        // ProseMirror scroll the node into view, so merely looking at a diagram
        // would move the page.
        const pos = props.getPos();
        if (typeof pos !== 'number') return;
        const view = props.editor.view;
        if (!view.state.doc.nodeAt(pos)) return;
        const source = rendered as SVGSVGElement;
        window.clearTimeout(openTimer);
        openTimer = window.setTimeout(() => {
          openTimer = undefined;
          showDiagramViewer(source, {
            // 编辑：退出放大层，回到这张图的源码编辑态（与双击图同一目的地）。
            onEdit: () => {
              setMode(true);
              schedule();
            },
            onDelete: () => {
              // Resolve the node at CLICK time. `pos` was captured when the
              // viewer opened, and anything the user did in the meantime (or an
              // external write) can make it point elsewhere; `nodeAt` returning
              // null is then the honest "already gone" answer instead of
              // deleting a neighbour.
              const current = props.getPos();
              if (typeof current !== 'number') return;
              const node = view.state.doc.nodeAt(current);
              if (!node || node.type.name !== 'mermaid') return;
              // Let the webview remember the caret so Undo returns to it.
              onBeforeDelete?.();
              // Delete WITHOUT `scrollIntoView()` / `focus()`: either would
              // scroll the editor to the deleted node.
              view.dispatch(view.state.tr.delete(current, current + node.nodeSize));
            },
          });
        }, DOUBLE_CLICK_WINDOW_MS);
      };
      const onDone = (): void => {
        setMode(false);
        schedule();
      };

      preview.addEventListener('mousedown', onPreviewMouseDown);
      preview.addEventListener('dblclick', onDblClick);
      source.addEventListener('dblclick', onDblClick);

      /**
       * 用户一碰源码区，就把「查找临时露出」提升成真正的编辑态。
       *
       * 用户 2026-12-15 报的：「搜索内容到了 mermaid 编辑区，修改，没修改完，但因为
       * 没匹配了，直接关了 mermaid 编辑器，都找不到刚才在那修的。」
       *
       * 根因是露出源码那条规则纯靠 CSS：`.is-preview:has(.mle-find-hit)`。改掉
       * 命中的词 → 装饰清空 → `:has()` 失效 → 源码区 `display: none`。DOM 还在，
       * 但用户眼睛丢了，光标也被踢出去（实测：只输进去一个字母）。
       *
       * 修法不是在 CSS 里加「还聚焦着就显示」——那会让面板的显隐依赖焦点，
       * 点一下别处就消失。而是让**第一次交互**就把状态升格：加了 `is-editing`
       * 之后，露出与否不再取决于查找结果，`Esc` / 「完成」才收。
       *
       * 用 `capture` 是为了赶在 ProseMirror 处理按键之前——否则那一次按键可能
       * 已经在面板被隐藏后落地了。`mousedown` 同理（点的那一下不是打字）。
       */
      const promoteOnInteraction = (): void => {
        panel.promote();
      };
      source.addEventListener('keydown', promoteOnInteraction, true);
      source.addEventListener('mousedown', promoteOnInteraction, true);
      source.addEventListener('focusin', promoteOnInteraction, true);
      // mousedown 不能抢走编辑器的选区。
      done.addEventListener('mousedown', event => event.preventDefault());
      done.addEventListener('click', onDone);
      // 没有 keydown 监听：事件到不了这个 dom（见 sourceEdit.ts 的注释），
      // Esc 走 addProseMirrorPlugins 里那个能收到事件的插件。
      render();

      return {
        dom,
        contentDOM: code,
        /**
         * ProseMirror's DOM observer treats any change inside a NodeView's `dom`
         * that it did not make itself as a document edit, and "repairs" it by
         * re-rendering the node - which destroys the NodeView. That repair loop is
         * exactly what made diagrams never appear: every successful render was
         * followed by a wipe and a new instance (measured: 3 instances for one
         * inserted diagram, the last one still blank). Ignoring our own mutations
         * is the documented escape hatch.
         */
        ignoreMutation: () => true,
        /**
         * 工具条上的点击不算编辑器输入，否则点「完成」会先把选区弄丢。
         *
         * **源码区里的按键也必须声明是我们自己的**（`stopEvent` 对 keydown 一律
         * 返回 true）：光标在源码中间时敲回车，ProseMirror 的默认 Enter 会把
         * 当前文本块**切开**，于是 mermaid 节点的内容被切成两块，第二块掉到围栏
         * 外面 —— 实测（scripts/probe/search-panel.mjs）在源码中间按 Enter，
         * 源码一个字没变、图还多了个错误。原生回车本来就会在文本节点里插入
         * `\n`，那正是源码里「换行」该有的语义，所以这里要挡住 PM 的默认处理。
         */
        stopEvent: event => {
          // `Node` in this file is the ProseMirror node class, so name the DOM
          // interface explicitly instead of relying on the shadowed global.
          const target = event.target as globalThis.Node | null;
          if (!target) return false;
          if (bar.contains(target)) return true;
          // `keydown` only: the caret's own text insertion goes through
          // `beforeinput`/`input`, and claiming those would swallow the very
          // keystrokes the source editor exists to accept.
          return event.type === 'keydown' && code.contains(target);
        },
        update: updated => {
          if (updated.type.name !== 'mermaid') return false;
          currentNode = updated;
          // 用户每敲一个字都会走到这里；行号必须跟着增减，否则按「第 N 行」
          // 报错时数出来的位置是错的。
          refreshLineNumbers();
          schedule();
          return true;
        },
        destroy: () => {
          window.clearTimeout(timer);
          requestId += 1;
          // 登记项必须一起摘掉：NodeView 没了却留在表里，Esc 会去关一个已经不存在的
          // 图（`getPos()` 返回 undefined、`close()` 改的是脱离文档的 DOM），
          // 从用户的角度就是「按 Esc 没反应」。
          panel.destroy();
          preview.removeEventListener('mousedown', onPreviewMouseDown);
          preview.removeEventListener('dblclick', onDblClick);
          source.removeEventListener('dblclick', onDblClick);
          source.removeEventListener('keydown', promoteOnInteraction, true);
          source.removeEventListener('mousedown', promoteOnInteraction, true);
          source.removeEventListener('focusin', promoteOnInteraction, true);
          done.removeEventListener('click', onDone);
        },
      };
    };
  },

  /**
   * Esc = 完成编辑。挂在**插件**上，因为 NodeView 自己的 dom 收不到这个事件
   * （原因见 `sourceEdit.ts` 头部注释）。公式节点注册的是**同一个**插件，两处
   * 共用一张登记表，所以一次 Esc 只会关掉一个面板，不会两个都关。
   */
  addProseMirrorPlugins() {
    return [sourceEditEscapePlugin()];
  },
});
