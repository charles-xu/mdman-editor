/**
 * Shared NodeView for fenced diagram blocks (Mermaid / PlantUML).
 *
 * Both node types share the interaction: preview by default, a single click
 * opens the full-window viewer, a double click opens the in-place source panel,
 * Esc closes it, and the source panel keeps line numbers in sync with the node.
 * Keeping that in one place stops the two implementations from drifting apart.
 */
import type { NodeViewRendererProps } from '@tiptap/core';
import { showDiagramViewer, type ViewerOptions } from './diagramViewer';
import { sanitizeSvg } from './svgSanitize';
import {
  buildSourceBar,
  createSourcePanel,
  type SourceEditKind,
} from './sourceEdit';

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
  kind: Extract<SourceEditKind, 'mermaid' | 'plantuml'>;
  /** Human-readable name used in error messages (Mermaid / PlantUML). */
  label: string;
  wrapClass: string;
  previewClass: string;
  sourceClass: string;
  barClass: string;
  hint: string;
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

  const dom = document.createElement('div');
  dom.className = `${config.wrapClass} is-preview`;
  const preview = document.createElement('div');
  preview.className = config.previewClass;
  preview.title = '单击放大 · 双击编辑源码';

  const source = document.createElement('pre');
  source.className = config.sourceClass;
  const lines = document.createElement('div');
  lines.className = 'mle-source-lines';
  lines.setAttribute('aria-hidden', 'true');
  const code = document.createElement('code');

  let timer: number | undefined;
  let requestId = 0;
  let currentNode = props.node;

  const onDeleteFromSource = (): void => {
    const pos = props.getPos();
    if (typeof pos !== 'number') return;
    const node = props.editor.view.state.doc.nodeAt(pos);
    if (!node || node.type.name !== config.nodeName) return;
    config.onBeforeDelete?.();
    props.editor.view.dispatch(props.editor.view.state.tr.delete(pos, pos + node.nodeSize));
  };

  const { bar, done } = buildSourceBar({
    className: config.barClass,
    hint: config.hint,
    onDone: () => setMode(false),
    onDelete: onDeleteFromSource,
    deleteLabel: '删除图表',
  });
  source.append(bar, lines, code);
  dom.append(preview, source);

  const refreshLineNumbers = (): void => {
    const count = Math.max(1, currentNode.textContent.split('\n').length);
    let out = '1';
    for (let n = 2; n <= count; n += 1) out += `\n${n}`;
    if (lines.textContent !== out) lines.textContent = out;
  };
  refreshLineNumbers();

  const panel = createSourcePanel({
    root: dom,
    kind: config.kind,
    view: props.editor.view,
    getPos: () => props.getPos(),
    nodeSize: () => currentNode.nodeSize,
    onEnter: (wasEditing, reason) => {
      refreshLineNumbers();
      if (reason === 'promote') return;
      if (wasEditing) return;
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
      setMode(true);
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

  const onDblClick = (event: MouseEvent): void => {
    event.preventDefault();
    if (openTimer !== undefined) {
      window.clearTimeout(openTimer);
      openTimer = undefined;
    }
    setMode(true);
    schedule();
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
          setMode(true);
          schedule();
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

  const onDone = (): void => {
    setMode(false);
    schedule();
  };

  preview.addEventListener('mousedown', onPreviewMouseDown);
  preview.addEventListener('dblclick', onDblClick);
  source.addEventListener('dblclick', onDblClick);

  const promoteOnInteraction = (): void => {
    panel.promote();
  };
  source.addEventListener('keydown', promoteOnInteraction, true);
  source.addEventListener('mousedown', promoteOnInteraction, true);
  source.addEventListener('focusin', promoteOnInteraction, true);
  done.addEventListener('mousedown', event => event.preventDefault());
  done.addEventListener('click', onDone);
  render();

  return {
    dom,
    contentDOM: code,
    ignoreMutation: () => true,
    stopEvent: (event: Event) => {
      const target = event.target as globalThis.Node | null;
      if (!target) return false;
      if (bar.contains(target)) return true;
      return event.type === 'keydown' && code.contains(target);
    },
    update: (updated: typeof props.node) => {
      if (updated.type.name !== config.nodeName) return false;
      currentNode = updated;
      refreshLineNumbers();
      schedule();
      return true;
    },
    destroy: () => {
      window.clearTimeout(timer);
      window.clearTimeout(openTimer);
      requestId += 1;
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
}
