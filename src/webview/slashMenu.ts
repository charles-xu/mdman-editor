/**
 * The `/` menu.
 *
 * Interaction contract:
 *   - typing `/` at the start of a line (or after whitespace) opens the menu;
 *   - typing filters it;
 *   - Enter applies, Esc CLOSES AND LEAVES THE `/` AS ORDINARY TEXT;
 *   - it does not open where Markdown is not parsed: code blocks, math, tables'
 *     non-editable chrome.
 *
 * The item list and the filter are pure so `node --test` can pin the ranking;
 * only the controller touches the DOM.
 */
import { Extension } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import { Plugin as PMPlugin } from '@tiptap/pm/state';
import { toggleCodeBlockSelection } from './codeBlockToggle';
import { insertMermaid } from './extensions/mermaid';
import { insertPlantuml } from './extensions/plantuml';
import { openFigureRefPicker } from './figureRefPicker';

export type SlashGroup = '块' | '列表' | '行内' | '图表' | '插入';

export interface SlashItem {
  id: string;
  label: string;
  group: SlashGroup;
  keywords: string[];
  hint: string;
  run: (editor: Editor) => void;
}

function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function now(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const SLASH_ITEMS: SlashItem[] = [
  ...[1, 2, 3, 4, 5, 6].map(level => ({
    id: `h${level}`,
    label: `标题 ${level}`,
    group: '块' as SlashGroup,
    keywords: ['h' + level, 'heading' + level, 'title', 'bt'],
    hint: '#'.repeat(level) + ' 标题',
    run: (editor: Editor) => editor.chain().focus().toggleHeading({ level: level as 1 | 2 | 3 | 4 | 5 | 6 }).run(),
  })),
  {
    id: 'paragraph',
    label: '段落',
    group: '块',
    keywords: ['p', 'paragraph', 'duanluo'],
    hint: '普通正文',
    run: editor => editor.chain().focus().setParagraph().run(),
  },
  {
    id: 'blockquote',
    label: '引用',
    group: '块',
    keywords: ['quote', 'blockquote', 'yinyong'],
    hint: '> 引用',
    run: editor => editor.chain().focus().toggleBlockquote().run(),
  },
  {
    id: 'code',
    label: '代码块',
    group: '块',
    keywords: ['code', 'codeblock', 'daima'],
    hint: '``` 语言',
    run: editor => toggleCodeBlockSelection(editor),
  },
  {
    id: 'rule',
    label: '分隔线',
    group: '块',
    keywords: ['hr', 'rule', 'divider', 'fengexian'],
    hint: '---',
    run: editor => editor.chain().focus().setHorizontalRule().run(),
  },
  {
    id: 'pageBreak',
    label: '分页符',
    group: '块',
    keywords: ['pagebreak', 'page', 'break', 'fenyefu'],
    hint: '导出 DOCX 时另起一页',
    run: editor => editor.chain().focus().insertContent({ type: 'pageBreak' }).run(),
  },
  {
    id: 'table',
    label: '表格',
    group: '块',
    keywords: ['table', 'grid', 'biaoge'],
    hint: '3×3 管道表',
    run: editor => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    id: 'bulletList',
    label: '无序列表',
    group: '列表',
    keywords: ['ul', 'bullet', 'list', 'wuxu'],
    hint: '- 项目',
    run: editor => editor.chain().focus().toggleBulletList().run(),
  },
  {
    id: 'orderedList',
    label: '有序列表',
    group: '列表',
    keywords: ['ol', 'numbered', 'list', 'youxu'],
    hint: '1. 项目',
    run: editor => editor.chain().focus().toggleOrderedList().run(),
  },
  {
    id: 'taskList',
    label: '任务列表',
    group: '列表',
    keywords: ['todo', 'task', 'check', 'renwu'],
    hint: '- [ ] 待办',
    run: editor => editor.chain().focus().toggleTaskList().run(),
  },
  {
    id: 'inlineMath',
    label: '行内公式',
    group: '行内',
    keywords: ['math', 'latex', 'inline', 'gongshi'],
    hint: '$E = mc^2$',
    run: editor => editor.chain().focus().insertContent({ type: 'inlineMath', attrs: { latex: '' } }).run(),
  },
  {
    id: 'blockMath',
    label: '公式块',
    group: '行内',
    keywords: ['mathblock', 'display', 'latex', 'gongshikuai'],
    hint: '$$ … $$',
    run: editor =>
      editor
        .chain()
        .focus()
        .insertContent({ type: 'blockMath', attrs: { latex: '\\begin{align} a &= b \\end{align}' } })
        .run(),
  },
  {
    id: 'mermaid',
    label: 'Mermaid 图',
    group: '图表',
    keywords: ['mermaid', 'diagram', 'flow', 'tu'],
    hint: '```mermaid',
    run: editor => { insertMermaid(editor); },
  },
  {
    id: 'plantuml',
    label: 'PlantUML 图',
    group: '图表',
    keywords: ['plantuml', 'puml', 'uml', 'diagram', 'tu'],
    hint: '```plantuml',
    run: editor => { insertPlantuml(editor); },
  },
  {
    id: 'image',
    label: '图片',
    group: '插入',
    keywords: ['image', 'img', 'picture', 'tupian'],
    hint: '![](assets/…)',
    run: editor => editor.chain().focus().insertContent({ type: 'image', attrs: { src: '', alt: '' } }).run(),
  },
  {
    id: 'link',
    label: '链接',
    group: '插入',
    keywords: ['link', 'url', 'href', 'lianjie'],
    hint: '[文字](https://…)',
    run: editor =>
      editor.chain().focus().insertContent('[链接文字](https://example.com)').run(),
  },
  {
    id: 'figureRef',
    label: '引用图表',
    group: '插入',
    keywords: ['ref', 'reference', 'figure', 'table', 'yinyong', 'tubiao'],
    hint: '插入 {{图:标题}} 引用',
    run: editor => openFigureRefPicker(editor),
  },
  {
    id: 'footnote',
    label: '脚注',
    group: '插入',
    keywords: ['footnote', 'ref', 'jiaozhu', 'note'],
    hint: '[^1] + 文末定义',
    // 插真正的节点，不是字面文本：marked 不认脚注，写字面串会在下次解析时变回普通文字。
    run: editor => {
      const id = nextFootnoteId(editor);
      editor
        .chain()
        .focus()
        .insertContent({ type: 'footnoteRef', attrs: { id } })
        .run();
      const end = editor.state.doc.content.size;
      editor
        .chain()
        .insertContentAt(end, [
          { type: 'paragraph' },
          { type: 'footnoteDef', attrs: { id }, content: [{ type: 'text', text: '脚注内容' }] },
        ])
        .run();
    },
  },
  {
    id: 'today',
    label: '今天',
    group: '插入',
    keywords: ['date', 'today', 'rirqi', 'jintian'],
    hint: today(),
    run: editor => editor.chain().focus().insertContent(today()).run(),
  },
  {
    id: 'now',
    label: '当前时间',
    group: '插入',
    keywords: ['time', 'now', 'shijian'],
    hint: now(),
    run: editor => editor.chain().focus().insertContent(now()).run(),
  },
  {
    id: 'frontmatter',
    label: 'YAML Front Matter',
    group: '插入',
    keywords: ['frontmatter', 'yaml', 'fm', 'tou'],
    hint: '文档最前的 --- 块',
    run: editor =>
      editor
        .chain()
        .focus()
        .insertContentAt(0, [
          { type: 'paragraph', content: [{ type: 'text', text: '---\ntitle: \ndate: ' + today() + '\n---' }] },
        ])
        .run(),
  },
];

export type Score = { item: SlashItem; score: number };

/**
 * Ranking: label prefix beats keyword exact, which beats keyword prefix, which
 * beats any substring. Empty query returns the list in declaration order, which
 * is deliberate - the most common inserts are declared first.
 */
export function filterSlashItems(query: string, items: SlashItem[] = SLASH_ITEMS): SlashItem[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return items.slice();

  const scored: Score[] = [];
  for (const item of items) {
    const label = item.label.toLowerCase();
    const haystack = [...item.keywords, item.id, item.hint.toLowerCase()].map(k => k.toLowerCase());
    let score = 0;

    if (label.startsWith(needle)) score = 100;
    else if (label.includes(needle)) score = 80;
    else if (haystack.some(k => k === needle)) score = 70;
    else if (haystack.some(k => k.startsWith(needle))) score = 50;
    else if (haystack.some(k => k.includes(needle))) score = 30;
    else {
      // pinyin-ish fallback: "bt2" should still find 标题 2
      const compact = needle.replace(/[^a-z0-9]/g, '');
      if (compact.length >= 2 && haystack.some(k => k.replace(/[^a-z0-9]/g, '').startsWith(compact))) score = 20;
    }

    if (score > 0) scored.push({ item, score });
  }

  scored.sort((a, b) => b.score - a.score || items.indexOf(a.item) - items.indexOf(b.item));
  return scored.map(entry => entry.item);
}

/** Where the `/query` span starts, or null when the menu must not open. */
export function slashTrigger(
  textBeforeCursor: string,
  context: { inCode: boolean; inMath: boolean }
): { query: string; length: number } | null {
  if (context.inCode || context.inMath) return null;
  const match = /(?:^|[ \t])\/([^\s/]*)$/.exec(textBeforeCursor);
  if (!match) return null;
  return { query: match[1] ?? '', length: match[0].length };
}

interface PopupState {
  open: boolean;
  items: SlashItem[];
  index: number;
  /** Document range of the `/query` text the menu will replace. */
  from: number;
  to: number;
}

export function createSlashMenu(items: SlashItem[] = SLASH_ITEMS): Extension {
  return Extension.create({
    name: 'slashMenu',
    // Must be a method, not an arrow: `this.editor` is the extension context.
    addProseMirrorPlugins() {
      const editor = this.editor;
      const state: PopupState = { open: false, items, index: 0, from: 0, to: 0 };
      let popup: HTMLElement | null = null;
      let viewRef: import('@tiptap/pm/view').EditorView | null = null;

      const ensurePopup = (): HTMLElement => {
        if (popup) return popup;
        const element = document.createElement('div');
        element.className = 'mle-slash';
        element.setAttribute('role', 'listbox');
        element.addEventListener('mousedown', event => event.preventDefault());
        document.body.appendChild(element);
        popup = element;
        return element;
      };

      const close = (): void => {
        state.open = false;
        if (popup) popup.style.display = 'none';
      };

      const render = (): void => {
        const element = ensurePopup();
        if (!state.open) {
          element.style.display = 'none';
          return;
        }
        element.style.display = 'block';
        element.replaceChildren(
          ...state.items.slice(0, 12).map((item, index) => {
            const row = document.createElement('div');
            row.className = 'mle-slash-row' + (index === state.index ? ' is-active' : '');
            row.setAttribute('role', 'option');
            const label = document.createElement('span');
            label.className = 'mle-slash-label';
            label.textContent = item.label;
            const hint = document.createElement('span');
            hint.className = 'mle-slash-hint';
            hint.textContent = item.hint;
            row.append(label, hint);
            row.addEventListener('click', () => apply(index));
            return row;
          })
        );

        const view = viewRef;
        if (view) {
          const coords = view.coordsAtPos(state.to);
          element.style.left = `${Math.max(4, coords.left)}px`;
          element.style.top = `${coords.bottom + 4}px`;
        }
      };

      const apply = (index: number): void => {
        const item = state.items[index];
        const view = viewRef;
        if (!item || !view) return;
        const { from, to } = state;
        close();
        // Delete the "/query" text first, then let the item run at that position.
        view.dispatch(view.state.tr.delete(from, to).scrollIntoView());
        item.run(editor);
      };

      const sync = (view: import('@tiptap/pm/view').EditorView): void => {
        viewRef = view;
        const { selection, doc } = view.state;
        if (!selection.empty) return close();

        const $cursor = doc.resolve(selection.from);
        const block = $cursor.parent;
        const inCode = block.type.spec.code === true;
        const inMath = /(?:inline|block)Math/.test(block.type.name);
        const textBefore = block.textBetween(0, selection.from - $cursor.start(), '\n', '\n');
        const trigger = slashTrigger(textBefore, { inCode, inMath });

        if (!trigger) {
          if (state.open) close();
          return;
        }

        state.from = selection.from - trigger.length;
        state.to = selection.from;
        state.items = filterSlashItems(trigger.query, items);
        state.index = 0;
        state.open = state.items.length > 0;
        render();
      };

      return [
        new PMPlugin({
          props: {
            handleKeyDown: (_view, event) => {
              if (!state.open) return false;
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                const size = Math.min(state.items.length, 12);
                const delta = event.key === 'ArrowDown' ? 1 : -1;
                state.index = (state.index + delta + size) % size;
                render();
                return true;
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                apply(state.index);
                return true;
              }
              if (event.key === 'Escape') {
                // Esc leaves the "/" as ordinary text.
                close();
                return false;
              }
              return false;
            },
          },
          view: () => ({
            update: sync,
            destroy: () => {
              popup?.remove();
              popup = null;
            },
          }),
        }),
      ];
    },
  });
}

/**
 * Next free footnote id. Numeric ids (`1`, `2`, …) match common Markdown
 * renderers and are never reused, so editing a note cannot silently re-point
 * another one.
 */
export function nextFootnoteId(editor: Editor): string {
  const used = new Set<string>();
  editor.state.doc.nodesBetween(0, editor.state.doc.content.size, node => {
    if (node.type.name === 'footnoteRef' || node.type.name === 'footnoteDef') {
      used.add(String(node.attrs.id ?? ''));
    }
  });
  let n = 1;
  while (used.has(String(n))) n += 1;
  return String(n);
}

export type { PopupState };
