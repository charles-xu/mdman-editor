/**
 * PlantUML fences rendered in the editor with the bundled browser engine
 * (`@plantuml/core`): preview by default, double click edits the source in
 * place, single click opens the full-window viewer.
 *
 * The engine is a TeaVM build of PlantUML's own layout (Smetana), so no JVM,
 * Graphviz binary or network access is needed. It lives in a lazy chunk and is
 * fetched only when a document actually contains a PlantUML block.
 */
import type { Editor } from '@tiptap/core';
import { createDiagramNode, insertDiagramNode, type DiagramNodeOptions } from './diagramNode';
import { editingSourceCount } from './sourceEdit';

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
    const root = document.getElementById('live-editor');
    const fallback = (file: string): string => {
      try {
        return new URL(`../resources/docx-pipeline/vendor/${file}`, import.meta.url).href;
      } catch {
        return '';
      }
    };
    const themesUrl = root?.dataset.plantumlThemes || fallback('plantuml-themes.js');
    const engineUrl = root?.dataset.plantumlLib || fallback('plantuml.js');
    if (!themesUrl || !engineUrl) throw new Error('PlantUML 运行库路径缺失');
    // Registers globalThis.PLANTUML_THEMES so `!theme ...` works offline.
    await import(/* @vite-ignore */ themesUrl);
    return import(/* @vite-ignore */ engineUrl) as Promise<PlantumlCoreModule>;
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
  return insertDiagramNode(editor, 'plantuml', 'plantuml', '@startuml\nAlice -> Bob : 你好\n@enduml');
}

export interface PlantumlOptions extends DiagramNodeOptions {}

export const Plantuml = createDiagramNode<PlantumlOptions>({
  name: 'plantuml',
  priority: 190,
  defaultLanguage: 'plantuml',
  dataLanguages: ['plantuml', 'puml'],
  isLanguage: isPlantumlLanguage,
  checkPreLanguage: true,
  htmlClass: 'mle-plantuml',
  codeClass: language => `language-${isPlantumlLanguage(language) ? language : 'plantuml'}`,
  defaultOptions: { debounce: 250, onRenderError: undefined },
  nodeView: options => ({
    nodeName: 'plantuml',
    kind: 'plantuml',
    label: 'PlantUML',
    wrapClass: 'mle-diagram-wrap mle-plantuml-wrap',
    previewClass: 'mle-diagram-preview mle-plantuml-preview',
    sourceClass: 'mle-diagram-source mle-plantuml-source',
    barClass: 'mle-plantuml-bar',
    hint: 'PlantUML 源码 · Esc 完成',
    loadingLabel: 'PlantUML 渲染中…',
    debounce: options.debounce,
    renderSvg: renderPlantumlSvg,
    onRenderError: options.onRenderError,
    onBeforeDelete: options.onBeforeDelete,
    viewer: { label: 'PlantUML' },
  }),
});
