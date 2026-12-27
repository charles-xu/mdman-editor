/**
 * Inline figure/table reference: stored as `{{图:标题}}` / `{{表:标题}}`,
 * displayed as a clickable `图 N` / `表 N` chip. Numbers are resolved from the
 * live document, so inserting or reordering figures never leaves stale numbers.
 */
import { Node as TiptapNode, mergeAttributes } from '@tiptap/core';
import type { NodeViewRendererProps } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { findFigureByTitle } from './figureNumbering';

export interface FigureRefOptions {
  onOpenPicker?: () => void;
}

const REF_PATTERN = /^\{\{\s*(图|表)\s*[:：]\s*([^{}]+?)\s*\}\}/;

export const FigureRef = TiptapNode.create<FigureRefOptions>({
  name: 'figureRef',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  marks: '',

  addOptions() {
    return { onOpenPicker: () => {} };
  },

  addAttributes() {
    return {
      kind: { default: 'figure' },
      title: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-figure-ref]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-figure-ref': 'true', class: 'mle-fig-ref' })];
  },

  markdownTokenName: 'figureRef',

  markdownTokenizer: {
    name: 'figureRef',
    level: 'inline',
    start: (src: string) => src.indexOf('{{'),
    tokenize: (src: string) => {
      const match = REF_PATTERN.exec(src);
      if (!match) return undefined;
      return {
        type: 'figureRef',
        raw: match[0],
        kind: match[1] === '表' ? 'table' : 'figure',
        title: match[2].trim(),
      };
    },
  },

  parseMarkdown: (token, helpers) =>
    token.type === 'figureRef'
      ? helpers.createNode('figureRef', {
          kind: (token as { kind?: string }).kind === 'table' ? 'table' : 'figure',
          title: (token as { title?: string }).title ?? '',
        })
      : [],

  renderMarkdown: (node) => {
    const kind = node.attrs?.kind === 'table' ? '表' : '图';
    return `{{${kind}:${String(node.attrs?.title ?? '')}}}`;
  },

  addProseMirrorPlugins() {
    const openPicker = this.options.onOpenPicker;
    return [
      new Plugin({
        key: new PluginKey('figureRefTrigger'),
        props: {
          handleTextInput(view, from, to, text) {
            if (text !== '{' || from !== to || view.composing) return false;
            const $from = view.state.doc.resolve(from);
            if (from <= $from.start()) return false;
            if (view.state.doc.textBetween(from - 1, from) !== '{') return false;
            // Auto-pair inserts `{}` on the first `{`, leaving a `}` after the
            // caret; remove it together with the first `{` so no stray brace
            // survives after the reference is inserted.
            const hasAutoCloser = from < $from.end() && view.state.doc.textBetween(from, from + 1) === '}';
            const tr = view.state.tr
              .delete(from - 1, hasAutoCloser ? from + 1 : from)
              .setMeta('addToHistory', false);
            view.dispatch(tr);
            openPicker?.();
            return true;
          },
        },
      }),
    ];
  },

  addNodeView() {
    return (props: NodeViewRendererProps) => {
      const dom = document.createElement('span');
      dom.className = 'mle-fig-ref';
      dom.setAttribute('data-figure-ref', 'true');

      let targetPos: number | null = null;
      const refresh = (): void => {
        const kind = props.node.attrs.kind === 'table' ? 'table' : 'figure';
        const title = String(props.node.attrs.title ?? '');
        const target = findFigureByTitle(props.editor.state.doc, kind, title);
        targetPos = target ? target.pos : null;
        const prefix = kind === 'table' ? '表' : '图';
        if (target) {
          dom.textContent = `${prefix} ${target.index}`;
          dom.title = `${prefix} ${target.index} · ${title}（点击跳转）`;
          dom.classList.remove('is-missing');
          dom.dataset.targetPos = String(target.pos);
        } else {
          dom.textContent = `${prefix} ?`;
          dom.title = `未找到${prefix}：${title}`;
          dom.classList.add('is-missing');
          delete dom.dataset.targetPos;
        }
      };
      refresh();
      props.editor.on('update', refresh);

      dom.addEventListener('mousedown', event => {
        event.preventDefault();
        event.stopPropagation();
      });
      dom.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        if (targetPos === null) return;
        const view = props.editor.view;
        const domTarget = view.nodeDOM(targetPos) as HTMLElement | null;
        if (!domTarget || domTarget.nodeType !== 1) return;
        const host = view.dom.closest('.mle-host') as HTMLElement | null;
        if (host) {
          const rect = domTarget.getBoundingClientRect();
          const hostRect = host.getBoundingClientRect();
          host.scrollTop += rect.top - hostRect.top - 100;
        }
        domTarget.classList.add('mle-external-changed');
        window.setTimeout(() => domTarget.classList.remove('mle-external-changed'), 2000);
      });

      return {
        dom,
        ignoreMutation: () => true,
        update: updated => {
          if (updated.type.name !== 'figureRef') return false;
          refresh();
          return true;
        },
        destroy: () => props.editor.off('update', refresh),
      };
    };
  },
});
