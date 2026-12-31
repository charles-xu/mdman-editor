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
import type { Editor } from '@tiptap/core';
import { isMermaidLanguage } from './mermaidNormalize';
import { createDiagramNode, insertDiagramNode, type DiagramNodeOptions } from './diagramNode';
import type { DiagramLogEntry } from './diagramNodeView';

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
let renderOptions: MermaidRenderOptions | null = null;
let initPromise: Promise<void> | null = null;
let mermaidPromise: Promise<MermaidModule> | null = null;

/**
 * mermaid 本体（含 elkjs / cytoscape / parser，约 5 MB）不在启动路径上：动态 import
 * 拆成独立 chunk，只有文档里真的出现 mermaid 块时才拉取。
 */
interface MermaidApi {
  initialize(options: unknown): void;
  render(id: string, source: string): Promise<{ svg: string }>;
}
type MermaidModule = { default: MermaidApi };

function vendorUrl(key: string, file: string): string {
  const fromDataset = document.getElementById('live-editor')?.dataset[key] ?? '';
  if (fromDataset) return fromDataset;
  try {
    return new URL(`../resources/document-pipeline/vendor/${file}`, import.meta.url).href;
  } catch {
    return '';
  }
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Mermaid 运行库加载失败'));
    document.head.appendChild(script);
  });
}

async function loadMermaid(): Promise<MermaidModule> {
  mermaidPromise ??= (async () => {
    if (!(globalThis as { mermaid?: MermaidApi }).mermaid) {
      const src = vendorUrl('mermaidLib', 'mermaid.min.js');
      if (!src) throw new Error('Mermaid 运行库路径缺失');
      await loadScript(src);
    }
    const api = (globalThis as { mermaid?: MermaidApi }).mermaid;
    if (!api) throw new Error('Mermaid 运行库未初始化');
    return { default: api };
  })();
  return mermaidPromise;
}

/**
 * Baseline validated in real Chromium:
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
 * Record theme/look without fetching the ~5 MB Mermaid bundle: documents
 * without a Mermaid block should not pay for it on open. The first render
 * initialises the engine lazily.
 */
export function configureMermaid(options: MermaidRenderOptions): void {
  const signature = `${options.theme}|${options.look}`;
  if (signature === configured) return;
  configured = signature;
  renderOptions = options;
  if (mermaidPromise) {
    initPromise = mermaidPromise
      .then(module => module.default.initialize(initOptions(options)))
      .catch(() => {
        configured = '';
        initPromise = null;
      });
  } else {
    initPromise = null;
  }
}

function ensureMermaidInitialized(): Promise<void> {
  if (!renderOptions) return Promise.resolve();
  if (!initPromise) {
    const options = renderOptions;
    initPromise = loadMermaid()
      .then(module => module.default.initialize(initOptions(options)))
      .catch(error => {
        configured = '';
        initPromise = null;
        throw error;
      });
  }
  return initPromise;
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

export interface MermaidOptions extends MermaidRenderOptions, DiagramNodeOptions {}

/** 插入一个带示例内容的 Mermaid 图块（工具栏、快捷键与 `/` 菜单共用）。 */
export function insertMermaid(editor: Editor): boolean {
  return insertDiagramNode(editor, 'mermaid', 'mermaid', 'graph LR\n  草稿 --> 评审 --> 发布');
}

export function insertMindmap(editor: Editor): boolean {
  return insertDiagramNode(editor, 'mermaid', 'mermaid', 'mindmap\n  root((中心主题))\n    分支一\n      子节点 A\n      子节点 B\n    分支二');
}

async function renderMermaidSvg(source: string, id: string): Promise<string> {
  await ensureMermaidInitialized();
  const module = await loadMermaid();
  const { svg } = await module.default.render(id, source);
  return svg;
}

export const Mermaid = createDiagramNode<MermaidOptions>({
  name: 'mermaid',
  priority: 200,
  defaultLanguage: 'mermaid',
  dataLanguages: ['mermaid'],
  isLanguage: isMermaidLanguage,
  fenceLanguage: () => 'mermaid',
  htmlClass: 'mle-mermaid',
  fixedDataLanguage: true,
  codeClass: () => 'language-mermaid',
  defaultOptions: { theme: 'redux-color', look: 'neo', debounce: 250, onRenderError: undefined },
  record: entry => renderLog.push(entry),
  nodeView: options => ({
    nodeName: 'mermaid',
    kind: 'mermaid',
    label: 'Mermaid',
    wrapClass: 'mle-diagram-wrap mle-mermaid-wrap',
    previewClass: 'mle-diagram-preview mle-mermaid-preview',
    sourceClass: 'mle-diagram-source mle-mermaid-source',
    loadingLabel: 'Mermaid 渲染中…',
    debounce: options.debounce,
    renderSvg: renderMermaidSvg,
    onRenderError: options.onRenderError,
    onBeforeDelete: options.onBeforeDelete,
    viewer: { label: 'Mermaid' },
  }),
});
