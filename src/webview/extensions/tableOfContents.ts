/**
 * `[toc]` — auto-updating table of contents.
 *
 * Two designs were tried; only this one survives contact with other tools.
 *
 * Keeping `[toc]` as a plain paragraph is byte-honest in one direction only:
 * TipTap's serializer escapes it to `\[toc\]` because `[toc]` looks like a
 * shortcut reference link. `\[toc\]` renders identically in HTML - so the
 * equivalence guard happily writes it - but Pandoc, VS Code and other Markdown
 * tools all look for the literal `[toc]`, so the marker silently stops working.
 * Measured: `# 手册\n\n[toc]` came back as `# 手册\n\n\[toc\]`.
 *
 * So `[toc]` is its own block node whose serializer emits the marker verbatim.
 * The generated list is a NodeView child, rebuilt from the live document on
 * every update, which means:
 *   - the file always contains exactly `[toc]`, nothing stale;
 *   - deleting the marker deletes the TOC, with nothing to reconcile;
 *   - the list can never disagree with the headings.
 */
import { Node, mergeAttributes } from '@tiptap/core';
import { Plugin, PluginKey, Selection } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';
import { scrollBlockToCenter } from '../scrollBlockToCenter';
import type { NodeViewRendererProps } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { slugify } from '../../shared/headingNumbers';

export interface HeadingEntry {
  level: number;
  text: string;
  pos: number;
  slug: string;
}

/** Headings in the live document, in order, with positions for scrolling. */
export function collectHeadings(doc: PMNode): HeadingEntry[] {
  const headings: HeadingEntry[] = [];
  doc.forEach((node, position) => {
    if (node.type.name !== 'heading') return;
    const text = node.textContent.trim();
    if (text.length === 0) return;
    headings.push({ level: Number(node.attrs.level ?? 1), text, pos: position, slug: slugify(text) });
  });
  return headings;
}

function buildList(
  entries: HeadingEntry[],
  onClick: (pos: number) => void
): HTMLElement {
  const list = document.createElement('ul');
  if (entries.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'mle-toc-empty';
    empty.textContent = '（还没有标题）';
    list.appendChild(empty);
    return list;
  }
  for (const entry of entries) {
    const item = document.createElement('li');
    item.className = `mle-toc-l${Math.min(6, Math.max(1, entry.level))}`;
    const link = document.createElement('a');
    link.href = '#';
    link.textContent = entry.text;
    link.addEventListener('mousedown', event => event.preventDefault());
    link.addEventListener('click', event => {
      event.preventDefault();
      onClick(entry.pos);
    });
    item.appendChild(link);
    list.appendChild(item);
  }
  return list;
}

const TOC_MARKER = '[toc]';
const TOC_LINE = /^\[toc\]$/i;
const tocInputKey = new PluginKey('tocInput');

/**
 * A paragraph whose whole text is `[toc]` with the caret at its end, ready to
 * become the toc node. Auto-pair inserts `]` as soon as `[` is typed, so the
 * paragraph can already read `[toc]` while the caret still sits before the
 * auto-inserted `]`; waiting for the caret to reach the end means the closing
 * `]` the user types is consumed by the skip-over and never left behind.
 */
function markerParagraphAt(state: EditorState): { from: number; to: number } | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const { $from } = selection;
  const parent = $from.parent;
  if (parent.type.name !== 'paragraph') return null;
  if (!TOC_LINE.test(parent.textContent)) return null;
  if ($from.parentOffset !== parent.content.size) return null;
  const from = $from.before();
  const to = $from.after();
  const $outer = state.doc.resolve(from);
  const container = $outer.parent;
  if (container.type.name === 'tableCell' || container.type.name === 'tableHeader') return null;
  const tocType = state.schema.nodes.toc;
  if (!tocType || !container.canReplaceWith($outer.index(), $outer.index() + 1, tocType)) return null;
  return { from, to };
}

export const Toc = Node.create({
  name: 'toc',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,
  marks: '',
  defining: true,

  // Paragraph registers at priority 1000. This node does NOT compete with it:
  // it claims its own `toc` token via a block tokenizer below. Declaring
  // `markdownTokenName: 'paragraph'` here was tried first and broke everything -
  // the serializer looks renderers up by that name, so `[toc]` replaced EVERY
  // paragraph in the document, table cells included.
  priority: 200,

  parseHTML() {
    return [{ tag: 'div[data-toc]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-toc': 'true', class: 'mle-toc' })];
  },

  markdownTokenName: 'toc',

  /**
   * marked has no `toc` token, so one is added here. Matching is strict: a line
   * that is only `[toc]` (up to 3 spaces of indent, any case). Anything else
   * returns undefined and marked's own rules stay in charge.
   */
  markdownTokenizer: {
    name: 'toc',
    level: 'block',
    start: (src: string) => {
      const index = src.toLowerCase().indexOf('[toc]');
      return index < 0 ? -1 : index;
    },
    tokenize: (src: string) => {
      const lineEnd = src.indexOf('\n');
      const firstLine = lineEnd === -1 ? src : src.slice(0, lineEnd);
      if (!/^ {0,3}\[toc\]\s*$/i.test(firstLine)) return undefined;
      return {
        type: 'toc',
        raw: lineEnd === -1 ? firstLine : `${firstLine}\n`,
        text: '[toc]',
        block: true,
      };
    },
  },

  parseMarkdown: (token, helpers) =>
    token.type === 'toc' ? helpers.createNode('toc', {}) : [],

  renderMarkdown: () => TOC_MARKER,

  addProseMirrorPlugins() {
    const tocType = this.type;
    return [
      new Plugin({
        key: tocInputKey,
        appendTransaction: (transactions, _oldState, newState) => {
          if (!transactions.some(tr => tr.docChanged || tr.selectionSet)) return null;
          const range = markerParagraphAt(newState);
          if (!range) return null;
          const node = tocType.create();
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
      dom.className = 'mle-toc';

      const head = document.createElement('div');
      head.className = 'mle-toc-head';

      const title = document.createElement('span');
      title.className = 'mle-toc-title';
      title.textContent = '目录';

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'mle-toc-delete';
      remove.textContent = '删除';
      remove.title = '删除目录';
      remove.setAttribute('aria-label', '删除目录');
      remove.addEventListener('mousedown', event => event.preventDefault());
      remove.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        const pos = props.getPos();
        if (typeof pos !== 'number') return;
        const { state } = props.editor;
        const node = state.doc.nodeAt(pos);
        if (!node || node.type.name !== 'toc') return;
        props.editor.view.dispatch(state.tr.delete(pos, pos + node.nodeSize));
        props.editor.commands.focus();
      });
      head.append(title, remove);

      const list = document.createElement('div');
      list.className = 'mle-toc-list';

      dom.append(head, list);

      const refresh = (): void => {
        const headings = collectHeadings(props.editor.state.doc);
        list.replaceChildren(buildList(headings, pos => {
          // 与大纲同一个口径：标题滚到视口正中。`focus()` 的自动
          // `scrollIntoView()` 必须关掉，否则它下一帧执行的边缘对齐会覆盖居中。
          props.editor.chain().focus(null, { scrollIntoView: false }).setTextSelection(pos + 1).run();
          const host = props.editor.view.dom.closest('.mle-host') as HTMLElement | null;
          scrollBlockToCenter(host, props.editor.view.nodeDOM(pos) as HTMLElement | null);
        }));
      };

      refresh();
      // 标题增删改时 toc 节点本身不变，ProseMirror 不会调用 update；跟随编辑器
      // 的文档更新事件刷新目录列表。
      props.editor.on('update', refresh);

      return {
        dom,
        // 目录列表是我们自己注入的派生 DOM；不告诉 PM 忽略，它的 DOM observer
        // 会当成文档改动去"修复"，从而销毁这个 NodeView（同 mermaid 的坑）。
        ignoreMutation: () => true,
        update: updated => {
          if (updated.type.name !== 'toc') return false;
          refresh();
          return true;
        },
        destroy: () => {
          props.editor.off('update', refresh);
        },
      };
    };
  },
});
