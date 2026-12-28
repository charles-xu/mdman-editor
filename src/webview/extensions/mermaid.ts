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
import { createDiagramNodeView, type DiagramLogEntry } from './diagramNodeView';
import { editingSourceCount, sourceEditEscapePlugin } from './sourceEdit';

export interface MermaidRenderOptions {
  theme: string;
  /**
   * Mermaid 12's `LOOKS` set, nothing else. `neobrutalism` / `redux` are not in
   * that set: mermaid validates `look` against it and silently ignores unknown
   * values, so they would render exactly like the default.
   */
  look: 'classic' | 'handDrawn' | 'neo';
}

let configured: string = '';
let initPromise: Promise<void> | null = null;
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
  initPromise = loadMermaid()
    .then(module => module.default.initialize(initOptions(options)))
    .catch(() => {
      configured = '';
      initPromise = null;
    });
}

/**
 * NodeView-level render log. `mermaid.render()` succeeding while the view stays
 * blank is a different bug from mermaid failing, and it is invisible from the
 * outside - the preview element exists either way. So the view records what it
 * actually saw.
 */
export const renderLog: DiagramLogEntry[] = [];

export function resetRenderLog(): void {
  renderLog.length = 0;
}

/**
 * 「正在编辑源码」的登记表在 `sourceEdit.ts`，公式节点共用同一份；这里只按
 * kind 过滤出 mermaid 的数量，测试据此断言开合状态。
 */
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

async function renderMermaidSvg(source: string, id: string): Promise<string> {
  if (initPromise) await initPromise;
  const module = await loadMermaid();
  const { svg } = await module.default.render(id, source);
  return svg;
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
    // 不要求非缩进：写在列表项里的围栏也是图。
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
    return (props: NodeViewRendererProps) =>
      createDiagramNodeView(props, {
        nodeName: 'mermaid',
        kind: 'mermaid',
        label: 'Mermaid',
        wrapClass: 'mle-diagram-wrap mle-mermaid-wrap',
        previewClass: 'mle-diagram-preview mle-mermaid-preview',
        sourceClass: 'mle-diagram-source mle-mermaid-source',
        barClass: 'mle-mermaid-bar',
        hint: 'Mermaid 源码 · Esc 完成',
        loadingLabel: 'Mermaid 渲染中…',
        debounce,
        renderSvg: renderMermaidSvg,
        onRenderError,
        onBeforeDelete,
        record: entry => renderLog.push(entry),
        viewer: { label: 'Mermaid' },
      });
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
