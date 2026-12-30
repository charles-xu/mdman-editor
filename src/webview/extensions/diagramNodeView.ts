/**
 * Shared NodeView for fenced diagram blocks (Mermaid / PlantUML).
 *
 * Both node types share the interaction: preview by default, a single click
 * opens the full-window viewer, and a double click opens the full-window split
 * editor. The hidden source element stays as ProseMirror's contentDOM and is
 * revealed only when a search hit needs to be shown.
 */
import type { NodeViewRendererProps } from '@tiptap/core';
import { el } from '../dom';
import { showDiagramViewer, type ViewerOptions } from './diagramViewer';
import { showDiagramEditor } from './diagramEditor';
import { sanitizeSvg } from './svgSanitize';
export interface DiagramLogEntry {
  view: number;
  sawText: string;
  outcome: 'empty-source' | 'ok' | 'error' | 'stale';
  length: number;
  attached: boolean;
  stillThere: boolean;
  message?: string;
}

export interface DiagramNodeViewConfig {
  nodeName: string;
  kind: 'mermaid' | 'plantuml';
  /** Human-readable name used in error messages (Mermaid / PlantUML). */
  label: string;
  wrapClass: string;
  previewClass: string;
  sourceClass: string;
  loadingLabel: string;
  debounce: number;
  /** Return raw SVG markup; throw Error with a user-facing reason on failure. */
  renderSvg: (source: string, id: string) => Promise<string>;
  onRenderError?: (source: string, message: string) => void;
  onBeforeDelete?: () => void;
  record?: (entry: DiagramLogEntry) => void;
  viewer?: Partial<ViewerOptions>;
}

let viewCounter = 0;
let renderCounter = 0;

export function createDiagramNodeView(props: NodeViewRendererProps, config: DiagramNodeViewConfig) {
  const viewId = ++viewCounter;
  const record = (entry: DiagramLogEntry): void => config.record?.(entry);
  record({
    view: viewId,
    sawText: props.node.textContent.slice(0, 40),
    outcome: 'ok',
    length: 0,
    attached: false,
    stillThere: false,
    message: 'NODEVIEW-CREATED',
  });

  const dom = el('div', `${config.wrapClass} is-preview`);
  const preview = el('div', config.previewClass);
  preview.title = '单击放大 · 双击编辑源码';

  const source = el('pre', config.sourceClass);
  const code = el('code');
  source.append(code);
  dom.append(preview, source);

  let timer: number | undefined;
  let requestId = 0;
  let currentNode = props.node;

  const render = async (): Promise<void> => {
    const text = currentNode.textContent;
    const id = `${config.kind}-${(renderCounter += 1)}`;
    const mine = ++requestId;
    if (text.trim().length === 0) {
      preview.textContent = '';
      preview.classList.remove('is-error');
      record({
        view: viewId, sawText: text, outcome: 'empty-source', length: 0,
        attached: document.contains(preview), stillThere: false,
      });
      return;
    }
    if (!preview.querySelector('svg') && !preview.classList.contains('is-loading')) {
      preview.classList.add('is-loading');
      preview.textContent = config.loadingLabel;
    }
    try {
      const svg = await config.renderSvg(text, id);
      if (mine !== requestId) {
        record({
          view: viewId, sawText: text, outcome: 'stale', length: svg.length,
          attached: document.contains(preview), stillThere: false,
        });
        return;
      }
      if (!svg || svg.length === 0) {
        preview.classList.add('is-error');
        preview.textContent = `${config.label}: 渲染返回空结果`;
        config.onRenderError?.(text, 'empty svg');
        record({
          view: viewId, sawText: text, outcome: 'error', length: 0,
          attached: false, stillThere: false, message: 'empty svg',
        });
        return;
      }
      preview.innerHTML = sanitizeSvg(svg);
      preview.classList.remove('is-error', 'is-loading');
      const attachedNow = document.contains(preview);
      const svgNow = !!preview.querySelector('svg');
      setTimeout(() => {
        record({
          view: viewId, sawText: text.slice(0, 40), outcome: 'ok', length: svg.length,
          attached: attachedNow, stillThere: attachedNow && svgNow && !!preview.querySelector('svg'),
          message: svgNow ? 'svg-present' : 'no-svg-immediately',
        });
      }, 0);
      record({
        view: viewId, sawText: text.slice(0, 40), outcome: 'ok', length: svg.length,
        attached: attachedNow, stillThere: svgNow,
        message: svgNow ? 'svg-present' : 'no-svg-immediately',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (mine !== requestId) {
        record({
          view: viewId, sawText: text, outcome: 'stale', length: 0,
          attached: document.contains(preview), stillThere: false, message,
        });
        return;
      }
      preview.classList.remove('is-loading');
      preview.classList.add('is-error');
      preview.textContent = `${config.label}: ${message}`;
      config.onRenderError?.(text, message);
      record({
        view: viewId, sawText: text, outcome: 'error', length: 0,
        attached: document.contains(preview), stillThere: false, message,
      });
    }
  };

  const schedule = (): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void render(), config.debounce);
  };

  /**
   * Delayed viewer opening so the first mousedown of a double click can be
   * cancelled in onDblClick before the overlay covers the diagram. 300 ms keeps
   * a single click responsive; a slower double click opens the viewer first.
   */
  const DOUBLE_CLICK_WINDOW_MS = 300;
  let openTimer: number | undefined;

  const openImmersiveEditor = (): void => {
    const pos = props.getPos();
    if (typeof pos !== 'number') return;
    const node = props.editor.view.state.doc.nodeAt(pos);
    if (!node || node.type.name !== config.nodeName) return;
    showDiagramEditor({
      kindLabel: config.label,
      language: config.kind,
      source: node.textContent,
      renderSvg: config.renderSvg,
      onCommit: source => {
        const currentPos = props.getPos();
        if (typeof currentPos !== 'number') return;
        const view = props.editor.view;
        const current = view.state.doc.nodeAt(currentPos);
        if (!current || current.type.name !== config.nodeName) return;
        const from = currentPos + 1;
        const to = currentPos + current.nodeSize - 1;
        const tr = view.state.tr;
        if (source) tr.replaceWith(from, to, view.state.schema.text(source));
        else tr.delete(from, to);
        view.dispatch(tr);
      },
      onDelete: () => {
        const currentPos = props.getPos();
        if (typeof currentPos !== 'number') return;
        const view = props.editor.view;
        const current = view.state.doc.nodeAt(currentPos);
        if (!current || current.type.name !== config.nodeName) return;
        config.onBeforeDelete?.();
        view.dispatch(view.state.tr.delete(currentPos, currentPos + current.nodeSize));
      },
    });
  };

  const onDblClick = (event: MouseEvent): void => {
    event.preventDefault();
    if (openTimer !== undefined) {
      window.clearTimeout(openTimer);
      openTimer = undefined;
    }
    openImmersiveEditor();
  };

  const onPreviewMouseDown = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    if (event.detail > 1) {
      event.stopPropagation();
      return;
    }
    const rendered = preview.querySelector('svg');
    if (!rendered) return;
    event.stopPropagation();
    const pos = props.getPos();
    if (typeof pos !== 'number') return;
    const view = props.editor.view;
    if (!view.state.doc.nodeAt(pos)) return;
    const svg = rendered as SVGSVGElement;
    window.clearTimeout(openTimer);
    openTimer = window.setTimeout(() => {
      openTimer = undefined;
      showDiagramViewer(svg, {
        ...config.viewer,
        onEdit: () => {
          openImmersiveEditor();
        },
        onDelete: () => {
          const current = props.getPos();
          if (typeof current !== 'number') return;
          const node = view.state.doc.nodeAt(current);
          if (!node || node.type.name !== config.nodeName) return;
          config.onBeforeDelete?.();
          view.dispatch(view.state.tr.delete(current, current + node.nodeSize));
        },
      });
    }, DOUBLE_CLICK_WINDOW_MS);
  };

  preview.addEventListener('mousedown', onPreviewMouseDown);
  preview.addEventListener('dblclick', onDblClick);
  source.addEventListener('dblclick', onDblClick);
  render();

  return {
    dom,
    contentDOM: code,
    ignoreMutation: () => true,
    stopEvent: (event: Event) => {
      const target = event.target as globalThis.Node | null;
      if (!target) return false;
      return event.type === 'keydown' && code.contains(target);
    },
    update: (updated: typeof props.node) => {
      if (updated.type.name !== config.nodeName) return false;
      currentNode = updated;
      schedule();
      return true;
    },
    destroy: () => {
      window.clearTimeout(timer);
      window.clearTimeout(openTimer);
      requestId += 1;
      preview.removeEventListener('mousedown', onPreviewMouseDown);
      preview.removeEventListener('dblclick', onDblClick);
      source.removeEventListener('dblclick', onDblClick);
    },
  };
}
