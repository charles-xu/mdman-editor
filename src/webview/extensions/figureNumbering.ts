/**
 * Auto-number figures (Mermaid blocks) and tables in the editor, and render
 * `[figures]` / `[tables]` list-of-figures blocks. Display-only numbering: the
 * Markdown source keeps the original fences/tables.
 */
import { Extension, Node as TiptapNode, mergeAttributes } from '@tiptap/core';
import type { NodeViewRendererProps } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export interface DocFigureEntry {
  kind: 'figure' | 'table';
  index: number;
  pos: number;
  size: number;
  detail: string;
  caption?: string;
  /** True when a caption block exists, even if its title is still empty. */
  hasCaption: boolean;
}

export function isStandaloneImageBlock(node: PMNode): boolean {
  if (node.type.name !== 'paragraph') return false;
  let image = false;
  let ok = true;
  node.forEach(child => {
    if (child.type.name === 'image' && !image) {
      image = true;
      return;
    }
    if (child.isText && (child.text ?? '').trim() === '') return;
    ok = false;
  });
  return image && ok;
}

function blockDetail(node: PMNode): string {
  if (node.type.name === 'mermaid' || node.type.name === 'plantuml') {
    const lines = node.textContent
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);
    if (node.type.name === 'plantuml') {
      const statement = lines.find(line => !/^@(?:start|end)uml$/i.test(line) && !line.startsWith("'") && !/^!theme\b/i.test(line));
      return statement ?? 'plantuml';
    }
    return lines[0] ?? 'mermaid';
  }
  let alt = '';
  node.descendants(child => {
    if (!alt && child.type.name === 'image') alt = String(child.attrs.alt ?? '').trim();
    return true;
  });
  return alt || '图片';
}

export function collectDocFigures(doc: PMNode): DocFigureEntry[] {
  const children: Array<{ node: PMNode; pos: number }> = [];
  let cursor = 0;
  doc.forEach(node => {
    children.push({ node, pos: cursor });
    cursor += node.nodeSize;
  });
  const entries: DocFigureEntry[] = [];
  let figures = 0;
  let tables = 0;
  for (let i = 0; i < children.length; i += 1) {
    const { node, pos } = children[i];
    if (node.type.name === 'mermaid' || node.type.name === 'plantuml' || isStandaloneImageBlock(node)) {
      figures += 1;
      let detail = blockDetail(node);
      let caption: string | undefined;
      let hasCaption = false;
      const next = children[i + 1];
      if (next && next.node.type.name === 'figureCaption' && next.node.attrs.kind === 'figure') {
        hasCaption = true;
        const text = next.node.textContent.trim();
        if (text) {
          caption = text;
          detail = text;
        }
      }
      entries.push({
        kind: 'figure',
        index: figures,
        pos,
        size: node.nodeSize,
        detail: detail.slice(0, 48),
        hasCaption,
        ...(caption ? { caption } : {}),
      });
    } else if (node.type.name === 'table') {
      tables += 1;
      let header = '';
      let first = true;
      node.forEach(row => {
        if (!first) return;
        first = false;
        const cells: string[] = [];
        row.forEach(cell => cells.push(cell.textContent.trim()));
        header = cells.join(' / ');
      });
      let caption: string | undefined;
      let hasCaption = false;
      const prev = children[i - 1];
      if (prev && prev.node.type.name === 'figureCaption' && prev.node.attrs.kind === 'table') {
        hasCaption = true;
        const text = prev.node.textContent.trim();
        if (text) {
          caption = text;
          header = text;
        }
      }
      entries.push({
        kind: 'table',
        index: tables,
        pos,
        size: node.nodeSize,
        detail: header.slice(0, 48),
        hasCaption,
        ...(caption ? { caption } : {}),
      });
    }
  }
  return entries;
}

export function findFigureByTitle(doc: PMNode, kind: 'figure' | 'table', title: string): DocFigureEntry | undefined {
  const wanted = title.trim();
  return collectDocFigures(doc).find(entry => entry.kind === kind && entry.caption === wanted);
}

/** Number of the figure/table that the caption block at `captionPos` belongs to. */
function captionInfo(doc: PMNode, captionPos: number): { kind: 'figure' | 'table'; index: number } | null {
  const node = doc.nodeAt(captionPos);
  if (!node || node.type.name !== 'figureCaption') return null;
  const kind = node.attrs.kind === 'table' ? 'table' : 'figure';
  for (const entry of collectDocFigures(doc)) {
    if (entry.kind !== kind) continue;
    if (kind === 'figure' && entry.pos + entry.size === captionPos) {
      return { kind: 'figure', index: entry.index };
    }
    if (kind === 'table' && captionPos + node.nodeSize === entry.pos) {
      return { kind: 'table', index: entry.index };
    }
  }
  return null;
}

const figureNumberKey = new PluginKey('figureNumber');

export const FigureNumbering = Extension.create({
  name: 'figureNumbering',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: figureNumberKey,
        props: {
          decorations(state) {
            const entries = collectDocFigures(state.doc);
            if (entries.length === 0) return null;
            const decorations: Decoration[] = [];
            for (const entry of entries) {
              if (entry.hasCaption) continue;
              const widgetPos = entry.kind === 'table' ? entry.pos : entry.pos + entry.size;
              const side = entry.kind === 'table' ? -1 : 1;
              decorations.push(
                Decoration.widget(
                  widgetPos,
                  (view) => {
                    const label = document.createElement('span');
                    label.className = 'mle-fig-label';
                    const number = document.createElement('span');
                    number.textContent = entry.kind === 'figure' ? `图 ${entry.index}` : `表 ${entry.index}`;
                    const add = document.createElement('button');
                    add.type = 'button';
                    add.className = 'mle-fig-add-caption';
                    add.textContent = '＋标题';
                    add.title = '添加图表标题';
                    add.addEventListener('mousedown', event => event.preventDefault());
                    add.addEventListener('click', event => {
                      event.preventDefault();
                      event.stopPropagation();
                      const captionType = view.state.schema.nodes.figureCaption;
                      if (!captionType) return;
                      const insertAt = widgetPos;
                      const tr = view.state.tr.insert(insertAt, captionType.create({ kind: entry.kind }, null));
                      tr.setSelection(TextSelection.create(tr.doc, insertAt + 1));
                      view.focus();
                      view.dispatch(tr);
                      const captionDom = view.nodeDOM(insertAt) as HTMLElement | null;
                      const captionText = captionDom?.querySelector?.('.mle-fig-caption-text') as HTMLElement | null;
                      if (captionText) placeDomCaret(captionText, false);
                    });
                    label.append(number, add);
                    return label;
                  },
                  { side, key: `fig-label-${entry.kind}-${entry.pos}` }
                )
              );
            }
            return DecorationSet.create(state.doc, decorations);
          },

        },
      }),
    ];
  },
});

const LIST_LINE = /^\[(figures|tables)\]$/i;
const listInputKey = new PluginKey('figureListInput');

function listMarkerAt(state: EditorState): { from: number; to: number; kind: 'figures' | 'tables' } | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const { $from } = selection;
  const parent = $from.parent;
  if (parent.type.name !== 'paragraph') return null;
  const match = LIST_LINE.exec(parent.textContent.trim());
  if (!match) return null;
  if ($from.parentOffset !== parent.content.size) return null;
  const from = $from.before();
  const to = $from.after();
  const $outer = state.doc.resolve(from);
  if (!$outer.parent.canReplaceWith($outer.index(), $outer.index() + 1, state.schema.nodes.figureList)) return null;
  return { from, to, kind: match[1].toLowerCase() === 'tables' ? 'tables' : 'figures' };
}

export const FigureList = TiptapNode.create({
  name: 'figureList',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,
  marks: '',
  defining: true,
  priority: 200,

  addAttributes() {
    return { kind: { default: 'figures' } };
  },

  parseHTML() {
    return [{ tag: 'div[data-figure-list]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-figure-list': 'true', class: 'mle-fig-list-block' })];
  },

  markdownTokenName: 'figureList',

  markdownTokenizer: {
    name: 'figureList',
    level: 'block',
    start: (src: string) => {
      const match = /^[ \t]{0,3}\[(figures|tables)\][ \t]*$/im.exec(src);
      return match ? match.index : -1;
    },
    tokenize: (src: string) => {
      const lineEnd = src.indexOf('\n');
      const firstLine = lineEnd === -1 ? src : src.slice(0, lineEnd);
      const match = LIST_LINE.exec(firstLine.trim());
      if (!match) return undefined;
      return {
        type: 'figureList',
        raw: lineEnd === -1 ? firstLine : `${firstLine}\n`,
        kind: match[1].toLowerCase() === 'tables' ? 'tables' : 'figures',
        block: true,
      };
    },
  },

  parseMarkdown: (token, helpers) =>
    token.type === 'figureList'
      ? helpers.createNode('figureList', { kind: (token as { kind?: string }).kind === 'tables' ? 'tables' : 'figures' })
      : [],

  renderMarkdown: (node) => (node.attrs?.kind === 'tables' ? '[tables]' : '[figures]'),

  addProseMirrorPlugins() {
    const type = this.type;
    return [
      new Plugin({
        key: listInputKey,
        appendTransaction: (transactions, _oldState, newState) => {
          if (!transactions.some(tr => tr.docChanged || tr.selectionSet)) return null;
          const range = listMarkerAt(newState);
          if (!range) return null;
          const node = type.create({ kind: range.kind });
          const tr = newState.tr.replaceWith(range.from, range.to, node);
          const after = tr.mapping.map(range.to, 1);
          if (after >= tr.doc.content.size) {
            tr.insert(tr.doc.content.size, tr.doc.type.schema.nodes.paragraph.create());
          }
          tr.setSelection(Selection.near(tr.doc.resolve(after), 1));
          return tr;
        },
      }),
    ];
  },

  addNodeView() {
    return (props: NodeViewRendererProps) => {
      const dom = document.createElement('div');
      dom.className = 'mle-fig-list-block';
      const head = document.createElement('div');
      head.className = 'mle-fig-list-head';
      const title = document.createElement('span');
      title.className = 'mle-fig-list-title';
      title.textContent = props.node.attrs.kind === 'tables' ? '表目录' : '图目录';
      head.appendChild(title);
      const list = document.createElement('div');
      list.className = 'mle-fig-list-items';
      dom.append(head, list);

      const refresh = (): void => {
        const kind = props.node.attrs.kind === 'tables' ? 'table' : 'figure';
        const entries = collectDocFigures(props.editor.state.doc).filter(entry => entry.kind === kind);
        list.replaceChildren();
        if (entries.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'mle-fig-list-empty';
          empty.textContent = kind === 'figure' ? '（还没有图）' : '（还没有表）';
          list.appendChild(empty);
          return;
        }
        for (const entry of entries) {
          const item = document.createElement('a');
          item.href = '#';
          item.className = 'mle-fig-list-item';
          item.textContent = `${entry.kind === 'figure' ? '图' : '表'} ${entry.index} · ${entry.detail}`;
          item.addEventListener('mousedown', event => event.preventDefault());
          item.addEventListener('click', event => {
            event.preventDefault();
            const target = props.editor.view.nodeDOM(entry.pos) as HTMLElement | null;
            if (target && target.nodeType === 1) {
              const host = props.editor.view.dom.closest('.mle-host') as HTMLElement | null;
              const rect = target.getBoundingClientRect();
              const hostRect = host?.getBoundingClientRect();
              if (host && hostRect) host.scrollTop += rect.top - hostRect.top - 80;
              target.classList.add('mle-external-changed');
              window.setTimeout(() => target.classList.remove('mle-external-changed'), 2000);
            }
          });
          list.appendChild(item);
        }
      };

      refresh();
      props.editor.on('update', refresh);
      return {
        dom,
        ignoreMutation: () => true,
        update: updated => {
          if (updated.type.name !== 'figureList') return false;
          title.textContent = updated.attrs.kind === 'tables' ? '表目录' : '图目录';
          refresh();
          return true;
        },
        destroy: () => props.editor.off('update', refresh),
      };
    };
  },
});

const CAPTION_LINE = /^[ \t]{0,3}(图|表)[ \t]*[:：][ \t]*(.*)$/;
const captionInputKey = new PluginKey('figureCaptionInput');

function captionParagraphAt(state: EditorState): { from: number; to: number; kind: 'figure' | 'table'; title: string } | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const { $from } = selection;
  const parent = $from.parent;
  if (parent.type.name !== 'paragraph') return null;
  if ($from.parentOffset !== parent.content.size) return null;
  const match = CAPTION_LINE.exec(parent.textContent);
  if (!match) return null;
  const from = $from.before();
  const $outer = state.doc.resolve(from);
  const index = $outer.index();
  const kind = match[1] === '表' ? 'table' : 'figure';
  if (kind === 'figure') {
    if (index === 0) return null;
    const prev = state.doc.child(index - 1);
    if (prev.type.name !== 'mermaid' && prev.type.name !== 'plantuml' && !isStandaloneImageBlock(prev)) return null;
  } else {
    const next = index + 1 < state.doc.childCount ? state.doc.child(index + 1) : null;
    if (!next || next.type.name !== 'table') return null;
  }
  return { from, to: $from.after(), kind, title: match[2].trim() };
}

/** Put the browser caret inside a caption contentDOM (not on its wrapper). */
function placeDomCaret(target: HTMLElement, atEnd: boolean): void {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(target);
  range.collapse(!atEnd);
  selection.removeAllRanges();
  selection.addRange(range);
}

export const FigureCaption = TiptapNode.create({
  name: 'figureCaption',
  group: 'block',
  content: 'text*',
  marks: '',
  defining: true,
  priority: 200,

  addAttributes() {
    return { kind: { default: 'figure' } };
  },

  parseHTML() {
    return [{ tag: 'div[data-figure-caption]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-figure-caption': 'true', class: 'mle-fig-caption' }), 0];
  },

  markdownTokenName: 'figureCaption',

  markdownTokenizer: {
    name: 'figureCaption',
    level: 'block',
    start: (src: string) => {
      const match = /^[ \t]{0,3}(?:图|表)[ \t]*[:：]/m.exec(src);
      return match ? match.index : -1;
    },
    tokenize: (src: string) => {
      const lineEnd = src.indexOf('\n');
      const firstLine = lineEnd === -1 ? src : src.slice(0, lineEnd);
      const match = CAPTION_LINE.exec(firstLine);
      if (!match) return undefined;
      return {
        type: 'figureCaption',
        raw: lineEnd === -1 ? firstLine : `${firstLine}\n`,
        kind: match[1] === '表' ? 'table' : 'figure',
        title: match[2].trim(),
        block: true,
      };
    },
  },

  parseMarkdown: (token, helpers) => {
    if (token.type !== 'figureCaption') return [];
    const kind = (token as { kind?: string }).kind === 'table' ? 'table' : 'figure';
    const title = (token as { title?: string }).title ?? '';
    return helpers.createNode('figureCaption', { kind }, title ? [helpers.createTextNode(title)] : []);
  },

  renderMarkdown: (node) => {
    const kind = node.attrs?.kind === 'table' ? '表' : '图';
    const text = (node.content ?? []).map(child => child.text ?? '').join('');
    return text ? `${kind}: ${text}` : `${kind}:`;
  },

  addProseMirrorPlugins() {
    const type = this.type;
    return [
      new Plugin({
        key: captionInputKey,
        appendTransaction: (transactions, _oldState, newState) => {
          if (!transactions.some(tr => tr.docChanged || tr.selectionSet)) return null;
          const range = captionParagraphAt(newState);
          if (!range) return null;
          const node = type.create({ kind: range.kind }, range.title ? newState.schema.text(range.title) : null);
          const tr = newState.tr.replaceWith(range.from, range.to, node);
          tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.map(range.to, 1)), -1));
          return tr;
        },
      }),
    ];
  },

  addNodeView() {
    return (props: NodeViewRendererProps) => {
      const dom = document.createElement('div');
      dom.className = 'mle-fig-caption';
      const label = document.createElement('span');
      label.className = 'mle-fig-caption-label';
      label.setAttribute('contenteditable', 'false');
      const text = document.createElement('div');
      text.className = 'mle-fig-caption-text';
      dom.append(label, text);

      // Clicking the number label or blank area of the caption must place the
      // caret inside the caption title, not resolve to the end of the preceding
      // table/figure (the label is outside the NodeView contentDOM).
      dom.addEventListener('mousedown', event => {
        const target = event.target as Node | null;
        if (target && (target === text || text.contains(target))) return;
        event.preventDefault();
        event.stopPropagation();
        const pos = props.getPos();
        if (typeof pos !== 'number') return;
        const node = props.editor.state.doc.nodeAt(pos);
        if (!node) return;
        const end = pos + 1 + node.content.size;
        const view = props.editor.view;
        view.focus();
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
        placeDomCaret(text, false);
      });

      const refresh = (): void => {
        const pos = props.getPos();
        const info = typeof pos === 'number' ? captionInfo(props.editor.state.doc, pos) : null;
        const kind = info?.kind ?? (props.node.attrs.kind === 'table' ? 'table' : 'figure');
        const index = info?.index;
        const nextLabel = index !== undefined
          ? `${kind === 'figure' ? '图' : '表'} ${index}`
          : (kind === 'figure' ? '图' : '表');
        if (label.textContent !== nextLabel) label.textContent = nextLabel;
        text.classList.toggle('is-empty', text.textContent.trim() === '');
      };
      refresh();
      props.editor.on('update', refresh);
      return {
        dom,
        contentDOM: text,
        update: updated => {
          if (updated.type.name !== 'figureCaption') return false;
          refresh();
          return true;
        },
        destroy: () => props.editor.off('update', refresh),
      };
    };
  },
});
