/**
 * Shared TipTap node for fenced diagram blocks (Mermaid / PlantUML).
 *
 * Both nodes keep the diagram source as their text content, claim the `code`
 * markdown token for their own fence languages, and delegate rendering to the
 * shared `createDiagramNodeView`. Only the language matching, classes and
 * renderer differ, so those arrive through `DiagramNodeConfig`.
 */
import { Node, mergeAttributes, type Editor, type NodeViewRendererProps } from '@tiptap/core';
import { createDiagramNodeView, type DiagramLogEntry, type DiagramNodeViewConfig } from './diagramNodeView';
import { sourceEditEscapePlugin } from './sourceEdit';

export interface DiagramNodeOptions {
  /** ms to wait after the last keystroke before re-rendering. */
  debounce: number;
  /** Render failures reach the host through this callback. */
  onRenderError?: (source: string, message: string) => void;
  /** Called just before the viewer's delete button removes the node. */
  onBeforeDelete?: () => void;
}

export interface DiagramNodeConfig<O extends DiagramNodeOptions> {
  name: string;
  priority: number;
  defaultLanguage: string;
  /** `pre[data-language="…"]` tags accepted as this node. */
  dataLanguages: string[];
  isLanguage: (language: unknown) => boolean;
  /** Language attribute stored when parsing a fence; defaults to the fence language. */
  fenceLanguage?: (language: string) => string;
  /** Also accept `pre[data-language]` via the generic `getAttrs` branch. */
  checkPreLanguage?: boolean;
  htmlClass: string;
  /** Always render `data-language` as `defaultLanguage` (Mermaid normalizes `flowchart`). */
  fixedDataLanguage?: boolean;
  codeClass: (language: string) => string;
  defaultOptions: O;
  nodeView: (options: O) => Omit<DiagramNodeViewConfig, 'record'>;
  record?: (entry: DiagramLogEntry) => void;
}

export function createDiagramNode<O extends DiagramNodeOptions>(config: DiagramNodeConfig<O>) {
  return Node.create<O>({
    name: config.name,
    priority: config.priority,
    group: 'block',
    content: 'text*',
    marks: '',
    code: true,
    defining: true,
    isolating: true,

    addOptions() {
      return config.defaultOptions;
    },

    addAttributes() {
      return {
        language: {
          default: config.defaultLanguage,
          parseHTML: element => element.getAttribute('data-language'),
          renderHTML: attributes => ({ 'data-language': attributes.language }),
        },
      };
    },

    parseHTML() {
      return [
        ...config.dataLanguages.map(language => ({
          tag: `pre[data-language="${language}"]`,
          preserveWhitespace: 'full' as const,
        })),
        {
          tag: 'pre',
          preserveWhitespace: 'full',
          getAttrs: (element: HTMLElement) => {
            if (config.checkPreLanguage) {
              const preLanguage = element.getAttribute('data-language');
              if (preLanguage && config.isLanguage(preLanguage)) return {};
            }
            const code = element.querySelector('code');
            if (!code) return false;
            for (const cls of code.classList) {
              if (cls.startsWith('language-') && config.isLanguage(cls.slice('language-'.length))) return {};
            }
            const codeLanguage = code.getAttribute('data-language');
            if (codeLanguage && config.isLanguage(codeLanguage)) return {};
            return false;
          },
        },
      ];
    },

    renderHTML({ HTMLAttributes }) {
      const language = String(HTMLAttributes['data-language'] ?? config.defaultLanguage);
      const extra = config.fixedDataLanguage
        ? { 'data-language': config.defaultLanguage, class: config.htmlClass }
        : { class: config.htmlClass };
      return ['pre', mergeAttributes(HTMLAttributes, extra), ['code', { class: config.codeClass(language) }, 0]];
    },

    markdownTokenName: 'code',

    parseMarkdown: (token, helpers) => {
      const language = String(token.lang || '').trim().toLowerCase();
      if (token.type !== 'code' || !config.isLanguage(language)) return [];
      const text = token.text ?? '';
      const nodeLanguage = config.fenceLanguage ? config.fenceLanguage(language) : language;
      return helpers.createNode(config.name, { language: nodeLanguage }, text ? [helpers.createTextNode(text)] : []);
    },

    renderMarkdown: (node, helpers) => {
      const language = (node.attrs?.language as string) || config.defaultLanguage;
      const body = helpers.renderChildren(node.content || [], '\n').replace(/\s+$/, '');
      return `\`\`\`${language}\n${body}\n\`\`\``;
    },

    addNodeView() {
      const options = this.options;
      return (props: NodeViewRendererProps) =>
        createDiagramNodeView(props, { ...config.nodeView(options), record: config.record });
    },

    /**
     * Esc = 完成编辑。挂在插件上，因为 NodeView 自己的 dom 收不到这个事件
     * （见 `sourceEdit.ts` 头部注释）；公式节点共用同一张登记表。
     */
    addProseMirrorPlugins() {
      return [sourceEditEscapePlugin()];
    },
  });
}

/** 插入一个带示例内容的图块（工具栏、快捷键与 `/` 菜单共用）。 */
export function insertDiagramNode(editor: Editor, type: string, language: string, sample: string): boolean {
  return editor
    .chain()
    .focus()
    .insertContent({
      type,
      attrs: { language },
      content: [{ type: 'text', text: sample }],
    })
    .run();
}
