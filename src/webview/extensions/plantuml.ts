/**
 * PlantUML fences rendered in the editor with the bundled browser engine
 * (`@plantuml/core`): preview by default, double click edits the source in
 * place, single click opens the full-window viewer.
 *
 * The engine is a TeaVM build of PlantUML's own layout (Smetana), so no JVM,
 * Graphviz binary or network access is needed. It lives in a lazy chunk and is
 * fetched only when a document actually contains a PlantUML block.
 */
import { Node, mergeAttributes, type Editor, type NodeViewRendererProps } from '@tiptap/core';
import { createDiagramNodeView } from './diagramNodeView';
import { editingSourceCount, sourceEditEscapePlugin } from './sourceEdit';

export const PLANTUML_LANGUAGES = ['plantuml', 'puml'];

export function isPlantumlLanguage(language: unknown): boolean {
  return PLANTUML_LANGUAGES.includes(String(language ?? '').trim().toLowerCase());
}

interface PlantumlRenderOptions {
  dark?: boolean;
  maxSvgSize?: number;
}

interface PlantumlCoreModule {
  renderToString(
    lines: string[],
    onSuccess: (svg: string) => void,
    onError: (message: string) => void,
    options?: PlantumlRenderOptions,
  ): void;
}

let plantumlPromise: Promise<PlantumlCoreModule> | null = null;

async function loadPlantuml(): Promise<PlantumlCoreModule> {
  plantumlPromise ??= (async () => {
    // Registers globalThis.PLANTUML_THEMES so `!theme ...` works offline.
    await import('@plantuml/core/themes.js');
    return import('@plantuml/core/plantuml.js') as Promise<PlantumlCoreModule>;
  })();
  return plantumlPromise;
}

function isDarkTheme(): boolean {
  const classes = document.body?.classList;
  if (classes) {
    if (classes.contains('vscode-dark') || classes.contains('vscode-high-contrast')) return true;
    if (classes.contains('vscode-light') || classes.contains('vscode-high-contrast-light')) return false;
  }
  return typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

async function renderPlantumlSvg(source: string): Promise<string> {
  const module = await loadPlantuml();
  const lines = source.split(/\r\n|\r|\n/);
  const dark = isDarkTheme();
  return await new Promise<string>((resolve, reject) => {
    module.renderToString(
      lines,
      svg => resolve(svg),
      message => reject(new Error(message || 'PlantUML 渲染失败')),
      { dark },
    );
  });
}

export function editingPlantumlCount(): number {
  return editingSourceCount('plantuml');
}

/** 插入一个带示例内容的 PlantUML 图块（工具栏、快捷键与 `/` 菜单共用）。 */
export function insertPlantuml(editor: Editor): boolean {
  return editor
    .chain()
    .focus()
    .insertContent({
      type: 'plantuml',
      attrs: { language: 'plantuml' },
      content: [{ type: 'text', text: '@startuml\nAlice -> Bob : 你好\n@enduml' }],
    })
    .run();
}

export interface PlantumlOptions {
  debounce: number;
  onRenderError?: (source: string, message: string) => void;
  onBeforeDelete?: () => void;
}

export const Plantuml = Node.create<PlantumlOptions>({
  name: 'plantuml',
  priority: 190,
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  isolating: true,

  addOptions() {
    return { debounce: 250, onRenderError: undefined };
  },

  addAttributes() {
    return {
      language: {
        default: 'plantuml',
        parseHTML: element => element.getAttribute('data-language'),
        renderHTML: attributes => ({ 'data-language': attributes.language }),
      },
    };
  },

  parseHTML() {
    return [
      { tag: 'pre[data-language="plantuml"]', preserveWhitespace: 'full' },
      { tag: 'pre[data-language="puml"]', preserveWhitespace: 'full' },
      {
        tag: 'pre',
        preserveWhitespace: 'full',
        getAttrs: (element: HTMLElement) => {
          const preLanguage = element.getAttribute('data-language');
          if (preLanguage && isPlantumlLanguage(preLanguage)) return {};
          const code = element.querySelector('code');
          if (!code) return false;
          if (code.classList.contains('language-plantuml') || code.classList.contains('language-puml')) return {};
          const codeLanguage = code.getAttribute('data-language');
          if (codeLanguage && isPlantumlLanguage(codeLanguage)) return {};
          return false;
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const language = String(HTMLAttributes['data-language'] ?? 'plantuml');
    return [
      'pre',
      mergeAttributes(HTMLAttributes, { class: 'mle-plantuml' }),
      ['code', { class: `language-${isPlantumlLanguage(language) ? language : 'plantuml'}` }, 0],
    ];
  },

  markdownTokenName: 'code',

  parseMarkdown: (token, helpers) => {
    const language = String(token.lang || '').trim().toLowerCase();
    const isPlantumlFence = token.type === 'code' && isPlantumlLanguage(language);
    if (!isPlantumlFence) return [];
    const text = token.text ?? '';
    return helpers.createNode('plantuml', { language }, text ? [helpers.createTextNode(text)] : []);
  },

  renderMarkdown: (node, helpers) => {
    const language = (node.attrs?.language as string) || 'plantuml';
    const body = helpers.renderChildren(node.content || [], '\n').replace(/\s+$/, '');
    return `\`\`\`${language}\n${body}\n\`\`\``;
  },

  addNodeView() {
    const debounce = this.options.debounce;
    const onRenderError = this.options.onRenderError;
    const onBeforeDelete = this.options.onBeforeDelete;
    return (props: NodeViewRendererProps) =>
      createDiagramNodeView(props, {
        nodeName: 'plantuml',
        kind: 'plantuml',
        label: 'PlantUML',
        wrapClass: 'mle-diagram-wrap mle-plantuml-wrap',
        previewClass: 'mle-diagram-preview mle-plantuml-preview',
        sourceClass: 'mle-diagram-source mle-plantuml-source',
        barClass: 'mle-plantuml-bar',
        hint: 'PlantUML 源码 · Esc 完成',
        loadingLabel: 'PlantUML 渲染中…',
        debounce,
        renderSvg: renderPlantumlSvg,
        onRenderError,
        onBeforeDelete,
        viewer: { label: 'PlantUML' },
      });
  },

  addProseMirrorPlugins() {
    return [sourceEditEscapePlugin()];
  },
});
