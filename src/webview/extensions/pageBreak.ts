/**
 * 分页符：自定义扩展语法 `<!-- pagebreak -->`。
 *
 * Markdown（CommonMark / GFM）规范里没有分页符，`---` 是主题分隔线（`<hr>`），
 * 不是分页符。这里单独定义一条标记行，在标准 Markdown 阅读器里它是一条 HTML
 * 注释、不显示任何东西；在 MDMan 里显示成一条带「分页符」字样的分隔线，导出
 * DOCX 时由 `md2docx.mjs` 换成 Word 分页符。
 *
 * 与 `[toc]` 同样的做法：自带 block tokenizer 与序列化器，保证标记原样往返，
 * 不会像普通段落那样被转义或改写。
 */
import { InputRule, Node, mergeAttributes, type NodeViewRendererProps } from '@tiptap/core';
import { Selection } from '@tiptap/pm/state';

export const PAGE_BREAK_MARKER = '<!-- pagebreak -->';

/** 独立一行的分页符标记；大小写与标签内空白宽松，首尾最多 3 个空格缩进。 */
const PAGE_BREAK_LINE = /^[ \t]{0,3}<!--[ \t]*pagebreak[ \t]*-->[ \t]*$/i;

export const PageBreak = Node.create({
  name: 'pageBreak',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  parseHTML() {
    return [{ tag: 'div[data-page-break]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-page-break': 'true', class: 'mle-page-break' }),
    ];
  },

  markdownTokenName: 'pageBreak',

  markdownTokenizer: {
    name: 'pageBreak',
    level: 'block',
    start: (src: string) => {
      const match = /^[ \t]{0,3}<!--[ \t]*pagebreak[ \t]*-->[ \t]*$/im.exec(src);
      return match ? match.index : -1;
    },
    tokenize: (src: string) => {
      const lineEnd = src.indexOf('\n');
      const firstLine = lineEnd === -1 ? src : src.slice(0, lineEnd);
      if (!PAGE_BREAK_LINE.test(firstLine)) return undefined;
      return {
        type: 'pageBreak',
        raw: lineEnd === -1 ? firstLine : `${firstLine}\n`,
        block: true,
      };
    },
  },

  parseMarkdown: (token, helpers) =>
    token.type === 'pageBreak' ? helpers.createNode('pageBreak', {}) : [],

  renderMarkdown: () => PAGE_BREAK_MARKER,

  /**
   * 手敲整行标记时立刻变成节点，而不是留成一段字面文字（字面 `<` 在序列化时
   * 可能被转义，下次打开就不是分页符了）。只有整段恰好是标记时才转换。
   */
  addInputRules() {
    return [
      new InputRule({
        find: /^<!--[ \t]*pagebreak[ \t]*-->$/i,
        handler: ({ state, range }) => {
          const $from = state.doc.resolve(range.from);
          const parent = $from.parent;
          if (parent.type.name !== 'paragraph') return null;
          const before = parent.textBetween(0, range.from - $from.start(), '\n', '\n');
          const after = parent.textBetween(range.to - $from.start(), parent.content.size, '\n', '\n');
          if (before !== '' || after !== '') return null;
          const from = $from.before();
          const to = $from.after();
          const node = this.type.create();
          const tr = state.tr;
          tr.replaceWith(from, to, node);
          // 分页符是原子块，光标不能停在它里面；把它后面的一段空段落当落点，
          // 文末没有落点时补一个，否则选区只能变成 NodeSelection。
          const afterNode = tr.mapping.map(to, 1);
          if (afterNode >= tr.doc.content.size) {
            tr.insert(tr.doc.content.size, tr.doc.type.schema.nodes.paragraph.create());
          }
          tr.setSelection(Selection.near(tr.doc.resolve(afterNode), 1));
        },
      }),
    ];
  },

  addNodeView() {
    return (_props: NodeViewRendererProps) => {
      const dom = document.createElement('div');
      dom.className = 'mle-page-break';
      dom.dataset.pageBreak = 'true';
      const label = document.createElement('span');
      label.className = 'mle-page-break-label';
      label.textContent = '分页符';
      dom.appendChild(label);
      return {
        dom,
        ignoreMutation: () => true,
        selectNode: () => dom.classList.add('ProseMirror-selectednode'),
        deselectNode: () => dom.classList.remove('ProseMirror-selectednode'),
      };
    };
  },
});
