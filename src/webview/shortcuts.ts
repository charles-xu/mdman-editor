/**
 * Keyboard shortcuts, handled in `editorProps.handleKeyDown` so they win before
 * ProseMirror plugins; keys not in the table fall through to the workbench.
 */
import type { Editor } from '@tiptap/core';
import type { Node as PMNode, ResolvedPos } from '@tiptap/pm/model';
import { TextSelection, NodeSelection } from '@tiptap/pm/state';
import { blockRange, sentenceRange, wordRange, covers, type Range } from './selection';
import { CellSelection, moveTableColumn, selectedRect } from '@tiptap/pm/tables';
import { toggleCodeBlockSelection } from './codeBlockToggle';
import { insertMermaid } from './extensions/mermaid';
import { insertPlantuml } from './extensions/plantuml';

export interface HostBridge {
  /** Open the anchored link-address prompt at the caret (drawn by the webview). */
  editLink(): void;
  insertImage(): void;
  toggleSidebar(): void;
  /**
   * Open the raw source beside the rich view, scrolled to `line` (1-based).
   * The line comes from the renderer's own viewport->source mapping, because
   * the host has no way to know which block the user is looking at.
   */
  toggleSourceMode(line?: number): void;
}

export interface ShortcutContext {
  editor: Editor;
  host: HostBridge;
  toggleFocusMode(): void;
  toggleTypewriterMode(): void;
  toggleToolbar(): void;
  toggleReadOnly(): void;
  isReadOnly(): boolean;
}

/** Shifted punctuation reports the shifted character; fold it back to the physical key. */
export const SHIFTED_BASE: Record<string, string> = {
  '~': '`',
  '!': '1',
  '@': '2',
  '#': '3',
  $: '4',
  '%': '5',
  '^': '6',
  '&': '7',
  '*': '8',
  '(': '9',
  ')': '0',
  _: '-',
  '+': '=',
  '{': '[',
  '}': ']',
  '|': '\\',
  ':': ';',
  '"': "'",
  '<': ',',
  '>': '.',
  '?': '/',
};

/** Canonical key name, e.g. `Mod+Shift+Q`, `Mod+Shift+S`, `Mod+\\`, `F8`. */
export function keyName(event: KeyboardEvent): string {
  const parts: string[] = [];
  const mod = event.ctrlKey || event.metaKey;
  if (mod) parts.push('Mod');
  if (event.altKey) parts.push('Alt');
  // Always record Shift. Letters already carry it in their case, but the
  // bindings are written as `Mod+Shift+I` so that is consistent; punctuation is
  // folded back to the physical key above, so Shift must be stated explicitly.
  if (event.shiftKey) parts.push('Shift');

  const base = SHIFTED_BASE[event.key] ?? event.key;
  parts.push(base.length === 1 ? base.toUpperCase() : base);
  return parts.join('+');
}

export interface Binding {
  keys: string;
  label: string;
  /** 稳定的动作 ID（mdman.shortcuts 的键），用语义名而不是键位。 */
  id: string;
  /** 工具栏提示里显示的快捷键文本（与 keys 对应，便于阅读）。 */
  shortcut: string;
  /** Navigation / selection / view actions that stay usable in read-only preview. */
  allowReadOnly?: boolean;
  run: (ctx: ShortcutContext) => boolean;
}

/** Heading level at the caret (1-6), or null. Uses the two-argument `isActive` form (TipTap 3). */
function headingLevel(editor: Editor): number | null {
  for (let level = 1; level <= 6; level += 1) {
    if (editor.isActive('heading', { level })) return level;
  }
  return null;
}

/** The table cell under the caret, as a single-cell CellSelection. */
function selectCell(editor: Editor): boolean {
  const { state } = editor;
  const { $from } = state.selection;
  let cellDepth = -1;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name === 'tableCell' || $from.node(depth).type.name === 'tableHeader') {
      cellDepth = depth;
      break;
    }
  }
  if (cellDepth < 0) return false;
  const cellPos = $from.before(cellDepth);
  // The position is ROW-LEVEL: `cellPos` is the gap just before the cell, so
  // `doc.resolve(cellPos).parent` is the tableRow and `nodeAfter` is the cell -
  // exactly what `CellSelection` expects (it calls `node(-1)` to find the
  // table). Passing `cellPos + 1` resolves INSIDE the cell, so `node(-1)` is
  // the tableRow and `TableMap.get` throws "Not a table node: tableRow".
  // `dispatchShortcut` catches that and reports the key as consumed, which made
  // Alt+←/→ a silent no-op. Measured: row-level → columns actually swap.
  const selection = CellSelection.create(state.doc, cellPos);
  if (!selection) return false;
  editor.view.dispatch(state.tr.setSelection(selection));
  return true;
}

function moveColumnUnderCaret(editor: Editor, direction: -1 | 1): boolean {
  if (!editor.isActive('table')) return false;
  // moveTableColumn works on a CellSelection; a plain caret needs promoting first.
  if (!(editor.state.selection instanceof CellSelection) && !selectCell(editor)) return false;

  const state = editor.state;
  // `selectedRect` already knows which column the selection starts in. Deriving
  // the index by walking nodes instead (the old code did) walked the WRONG
  // parent: `selectionCell` returns the resolved position AT THE ROW depth, so
  // `node(depth)` is the tableRow and `node(depth - 1)` the table - the scan
  // then matched the row among the table's children and always produced 0.
  // Right-move looked fine (it moved column 0) while left-move from column B
  // computed to = -1 and quietly declined: "Alt+← does nothing".
  const rect = selectedRect(state);
  const from = rect.left;
  const to = from + direction;
  if (to < 0 || to >= rect.map.width) return false;
  return moveTableColumn({ from, to })(state, editor.view.dispatch, editor.view);
}

function moveRowUnderCaret(editor: Editor, direction: -1 | 1): boolean {
  if (!editor.isActive('table')) return false;
  // moveTableRow works on a CellSelection; a plain caret needs promoting first.
  if (!(editor.state.selection instanceof CellSelection) && !selectCell(editor)) return false;

  const state = editor.state;
  const rect = selectedRect(state);
  const firstRow = rect.top;
  const lastRow = rect.bottom - 1;
  const neighborRow = direction < 0 ? firstRow - 1 : lastRow + 1;
  if (neighborRow < 0 || neighborRow >= rect.map.height) return false;

  // 直接重排 table 的子行：prosemirror-tables 的 moveTableRow 一次只搬一行，
  // 选中多行时要整组移动（当前行 / 选中的多行在同级行间上下移动）。
  const table = rect.table;
  const offsets: number[] = [];
  let acc = rect.tableStart;
  table.forEach(row => {
    offsets.push(acc);
    acc += row.nodeSize;
  });
  const selectedRows: PMNode[] = [];
  for (let i = firstRow; i <= lastRow; i += 1) selectedRows.push(table.child(i));
  const neighbor = table.child(neighborRow);

  let fromPos: number;
  let toPos: number;
  let replacement: PMNode[];
  if (direction < 0) {
    fromPos = offsets[firstRow - 1];
    toPos = offsets[lastRow] + table.child(lastRow).nodeSize;
    replacement = [...selectedRows, neighbor];
  } else {
    fromPos = offsets[firstRow];
    toPos = offsets[neighborRow] + neighbor.nodeSize;
    replacement = [neighbor, ...selectedRows];
  }
  const tr = state.tr.replaceWith(fromPos, toPos, replacement).scrollIntoView();

  // 保留对搬走的这几行的选区（原 CellSelection 经过替换映射后会塌成光标）。
  const newFirstRow = direction < 0 ? firstRow - 1 : firstRow + 1;
  const newLastRow = newFirstRow + (lastRow - firstRow);
  const newStart = direction < 0 ? fromPos : fromPos + neighbor.nodeSize;
  const cellAt = (rowStart: number, col: number): number | null => {
    const rowNode = tr.doc.nodeAt(rowStart);
    if (!rowNode) return null;
    let colIndex = 0;
    let cellOffset = 1; // 进入 row 内容
    let found: number | null = null;
    rowNode.forEach(cell => {
      const span = cell.attrs.colspan ?? 1;
      if (found === null && col >= colIndex && col < colIndex + span) found = rowStart + cellOffset;
      colIndex += span;
      cellOffset += cell.nodeSize;
    });
    return found;
  };
  const tableNodePos = rect.tableStart - 1;
  const newTable = tr.doc.nodeAt(tableNodePos);
  if (newTable) {
    let lastRowStart = newStart;
    for (let i = 0; i < newLastRow - newFirstRow; i += 1) {
      lastRowStart += newTable.child(newFirstRow + i).nodeSize;
    }
    const anchor = cellAt(newStart, rect.left);
    const head = cellAt(lastRowStart, rect.right - 1);
    if (anchor !== null && head !== null) {
      tr.setSelection(CellSelection.create(tr.doc, anchor, head));
    }
  }
  editor.view.dispatch(tr);
  return true;
}

/** 选区两端最深的共同祖先深度（同段落 = 段落深度；跨块 = doc 0）。 */
function commonAncestorDepth(from: ResolvedPos, to: ResolvedPos): number {
  let depth = Math.min(from.depth, to.depth);
  while (depth > 0 && !from.node(depth).eq(to.node(depth))) depth -= 1;
  return depth;
}

/** 把光标所在块或选中的多个同级块在兄弟块之间上移/下移（含列表项、引用内块）。 */
export function moveBlock(editor: Editor, direction: -1 | 1): boolean {
  const { state } = editor;
  const { $from, $to } = state.selection;
  const cd = commonAncestorDepth($from, $to);

  // 从共同祖先所在的那一层往上爬：父节点只有一个子节点时，搬这个父节点
  // （典型是列表项：段落 -> listItem -> bulletList，应移动 listItem）。
  let blockDepth = cd;
  while (blockDepth > 1 && $from.node(blockDepth - 1).childCount <= 1) {
    blockDepth -= 1;
  }
  const containerDepth = blockDepth - 1; // 0 表示 doc
  const container = containerDepth === 0 ? state.doc : $from.node(containerDepth);
  const containerStart = containerDepth === 0 ? 0 : $from.start(containerDepth);

  let startIndex = $from.index(containerDepth);
  let endIndex = $to.depth > containerDepth
    ? $to.index(containerDepth)
    : (containerDepth === 0 && $to.depth === 0 ? $to.index(0) - 1 : $from.index(containerDepth));
  if (endIndex < startIndex) endIndex = startIndex;
  if (startIndex < 0 || endIndex >= container.childCount) return false;

  const neighborIndex = direction < 0 ? startIndex - 1 : endIndex + 1;
  if (neighborIndex < 0 || neighborIndex >= container.childCount) return false;

  const offsets: number[] = [];
  let acc = containerStart;
  container.forEach(child => {
    offsets.push(acc);
    acc += child.nodeSize;
  });

  const selectedNodes: PMNode[] = [];
  for (let i = startIndex; i <= endIndex; i += 1) selectedNodes.push(container.child(i));
  const neighbor = container.child(neighborIndex);

  const oldStart = offsets[startIndex];
  const oldEnd = offsets[endIndex] + container.child(endIndex).nodeSize;
  let fromPos: number;
  let toPos: number;
  let replacement: PMNode[];
  if (direction < 0) {
    fromPos = offsets[startIndex - 1];
    toPos = oldEnd;
    replacement = [...selectedNodes, neighbor];
  } else {
    fromPos = oldStart;
    toPos = offsets[neighborIndex] + neighbor.nodeSize;
    replacement = [neighbor, ...selectedNodes];
  }

  const tr = state.tr.replaceWith(fromPos, toPos, replacement);
  // 选区跟着被搬走的块一起走：上移时整组在 fromPos，下移时邻居排在整组前面。
  const newStart = direction < 0 ? fromPos : fromPos + neighbor.nodeSize;
  const delta = newStart - oldStart;
  if (state.selection instanceof TextSelection) {
    const mapPos = (p: number): number => Math.max(newStart, Math.min(newStart + (oldEnd - oldStart), p + delta));
    tr.setSelection(TextSelection.create(tr.doc, mapPos(state.selection.from), mapPos(state.selection.to)));
  } else if (state.selection instanceof NodeSelection) {
    const p = Math.max(newStart, Math.min(newStart + (oldEnd - oldStart) - 1, state.selection.from + delta));
    tr.setSelection(NodeSelection.create(tr.doc, p));
  }
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/** Map an offset within a textblock's text to an absolute document position. */
export function offsetToPosition(block: PMNode, blockStart: number, offset: number): number {
  let remaining = Math.max(0, offset);
  let result = blockStart;
  let done = false;

  block.forEach((child, childOffset) => {
    if (done) return false;
    const length = child.isText ? (child.text?.length ?? 0) : 0;
    if (length === 0) {
      // A leaf node (image, hard break, math) sits at one position.
      if (remaining === 0) {
        result = blockStart + childOffset;
        done = true;
        return false;
      }
      return true;
    }
    if (remaining <= length) {
      result = blockStart + childOffset + remaining;
      done = true;
      return false;
    }
    remaining -= length;
    return true;
  });

  if (!done) result = blockStart + block.textContent.length;
  return result;
}

/** Inverse of `offsetToPosition`: absolute document position to offset in the block's text. */
export function positionToOffset(block: PMNode, blockStart: number, position: number): number {
  const target = Math.max(0, position - blockStart);
  let textOffset = 0;
  let found: number | null = null;

  block.forEach((child, childOffset) => {
    if (found !== null) return false;
    const length = child.isText ? (child.text?.length ?? 0) : 0;
    if (length === 0) {
      // A leaf occupies one position and zero characters.
      if (target <= childOffset + 1) {
        found = textOffset;
        return false;
      }
      return true;
    }
    if (target <= childOffset + length) {
      found = textOffset + (target - childOffset);
      return false;
    }
    textOffset += length;
    return true;
  });

  return found ?? textOffset;
}

interface BlockContext {
  block: PMNode;
  blockStart: number;
  blockEnd: number;
  caretOffset: number;
}

function blockContext(editor: Editor): BlockContext | null {
  const { $from } = editor.state.selection;
  if ($from.depth === 0) return null;
  const block = $from.node($from.depth);
  if (!block.isTextblock) return null;
  const blockStart = $from.start($from.depth);
  return {
    block,
    blockStart,
    blockEnd: $from.end($from.depth),
    // NOT $from.parentOffset: that is a position count, not a character count.
    caretOffset: positionToOffset(block, blockStart, $from.pos),
  };
}

function selectRange(editor: Editor, range: Range): boolean {
  const context = blockContext(editor);
  if (!context) return false;
  const from = offsetToPosition(context.block, context.blockStart, range.from);
  const to = offsetToPosition(context.block, context.blockStart, range.to);
  if (to <= from) return false;
  const tr = editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to));
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/** Structured selection, escalating on repeat presses: word -> sentence -> block. */
export function selectUnit(editor: Editor, unit: 'word' | 'sentence' | 'block'): boolean {
  const context = blockContext(editor);
  if (!context) return false;
  // `Node.text` only exists on Text nodes; on a textblock it is undefined at
  // runtime even though the typings let it through. textContent is the generic one.
  const text = context.block.textContent;
  const { selection } = editor.state;

  if (unit === 'block') return selectRange(editor, blockRange(text));
  const base = unit === 'word'
    ? wordRange(text, context.caretOffset)
    : sentenceRange(text, context.caretOffset);

  // Already selected: escalate rather than collapse back to one word.
  if (covers({ from: selection.from, to: selection.to }, {
    from: base.from + context.blockStart,
    to: base.to + context.blockStart,
  }) && selection.from !== selection.to) {
    return selectUnit(editor, unit === 'word' ? 'sentence' : 'block');
  }
  return selectRange(editor, base);
}

/** Select Styled Scope: every mark touching the caret. */
export function selectScope(editor: Editor): boolean {
  const context = blockContext(editor);
  if (!context) return false;
  const { state } = editor;
  const { $from, empty } = state.selection;
  const marks = empty
    ? ($from.nodeBefore?.marks ?? []).concat($from.nodeAfter?.marks ?? [])
    : state.storedMarks ?? $from.marks();
  if (!marks || marks.length === 0) return selectUnit(editor, 'word');

  let best: Range = { from: context.caretOffset, to: context.caretOffset };
  let offset = 0;
  context.block.forEach(child => {
    const length = child.isText ? (child.text?.length ?? 0) : 0;
    if (length === 0) return true;
    for (const mark of marks) {
      if (child.marks.some(existing => existing.type === mark.type)) {
        if (offset < best.from) best = { from: offset, to: best.to };
        if (offset + length > best.to) best = { from: best.from, to: offset + length };
      }
    }
    offset += length;
    return true;
  });

  if (best.to <= best.from) return selectUnit(editor, 'word');
  return selectRange(editor, best);
}

/** Jump the caret to the start or end of the document and scroll it into view. */
function jumpToDocEdge(editor: Editor, edge: 'start' | 'end'): boolean {
  const selection = edge === 'start'
    ? TextSelection.atStart(editor.state.doc)
    : TextSelection.atEnd(editor.state.doc);
  editor.view.dispatch(editor.state.tr.setSelection(selection).scrollIntoView());
  return true;
}

/** 默认显示的快捷键文本：Mod 显示为 Ctrl，方向键按平台习惯折叠。 */
function defaultShortcut(keys: string): string {
  const parts = keys.split('+');
  const base = parts.pop() ?? '';
  const mods = parts.map(part => (part === 'Mod' ? 'Ctrl' : part));
  const label =
    base === 'ArrowLeft' ? 'Left' :
    base === 'ArrowRight' ? 'Right' :
    base === 'ArrowUp' ? (mods.length === 1 && mods[0] === 'Alt' ? 'Up' : '↑') :
    base === 'ArrowDown' ? (mods.length === 1 && mods[0] === 'Alt' ? 'Down' : '↓') :
    base;
  return [...mods, label].join('+');
}

const BINDING_SPECS: Array<Omit<Binding, 'shortcut'>> = [
  // ---- Format ----------------------------------------------------------
  { keys: 'Mod+B', label: '加粗', id: 'bold', run: ({ editor }) => editor.chain().focus().toggleBold().run() },
  { keys: 'Mod+I', label: '斜体', id: 'italic', run: ({ editor }) => editor.chain().focus().toggleItalic().run() },
  { keys: 'Mod+U', label: '下划线', id: 'underline', run: ({ editor }) => editor.chain().focus().toggleUnderline().run() },
  {
    keys: 'Mod+Shift+`',
    label: '行内代码',
    id: 'inlineCode',
    run: ({ editor }) => editor.chain().focus().toggleCode().run(),
  },
  {
    keys: 'Alt+Shift+5',
    label: '删除线',
    id: 'strike',
    run: ({ editor }) => editor.chain().focus().toggleStrike().run(),
  },
  { keys: 'Mod+K', label: '超链接', id: 'link', run: ({ host }) => (host.editLink(), true) },
  { keys: 'Mod+Shift+I', label: '插入图片', id: 'insertImage', run: ({ host }) => (host.insertImage(), true) },
  {
    keys: 'Mod+\\',
    label: '清除格式',
    id: 'clearFormat',
    run: ({ editor }) =>
      editor.chain().focus().clearNodes().unsetAllMarks().run(),
  },

  // ---- Paragraph -------------------------------------------------------
  ...([1, 2, 3, 4, 5, 6] as const).map<Omit<Binding, 'shortcut'>>(level => ({
    keys: `Mod+${level}`,
    label: `标题 ${level}`,
    id: `heading${level}`,
    run: ({ editor }) => editor.chain().focus().toggleHeading({ level }).run(),
  })),
  { keys: 'Mod+0', label: '段落', id: 'paragraph', run: ({ editor }) => editor.chain().focus().setParagraph().run() },
  {
    keys: 'Mod+=',
    label: '提升标题级别',
    id: 'promoteHeading',
    run: ({ editor }) => {
      const level = headingLevel(editor);
      if (level === null) return editor.chain().focus().toggleHeading({ level: 1 }).run();
      if (level === 1) return false;
      return editor.chain().focus().toggleHeading({ level: (level - 1) as 1 }).run();
    },
  },
  {
    keys: 'Mod+-',
    label: '降低标题级别',
    id: 'demoteHeading',
    run: ({ editor }) => {
      const level = headingLevel(editor);
      if (level === null) return false;
      if (level === 6) return editor.chain().focus().setParagraph().run();
      return editor.chain().focus().toggleHeading({ level: (level + 1) as 2 }).run();
    },
  },
  {
    keys: 'Mod+T',
    label: '插入表格',
    id: 'insertTable',
    run: ({ editor }) => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    keys: 'Mod+Enter',
    label: '表格下方加行',
    id: 'tableAddRow',
    // Outside a table this must stay ProseMirror's hard break.
    run: ({ editor }) => (editor.isActive('table') ? editor.chain().focus().addRowAfter().run() : false),
  },
  {
    keys: 'Mod+Shift+Backspace',
    label: '删除表格行',
    id: 'tableDeleteRow',
    run: ({ editor }) => (editor.isActive('table') ? editor.chain().focus().deleteRow().run() : false),
  },
  {
    keys: 'Alt+ArrowLeft',
    label: '列左移',
    id: 'moveColumnLeft',
    run: ({ editor }) => moveColumnUnderCaret(editor, -1),
  },
  {
    keys: 'Alt+ArrowRight',
    label: '列右移',
    id: 'moveColumnRight',
    run: ({ editor }) => moveColumnUnderCaret(editor, 1),
  },
  {
    keys: 'Mod+Shift+N',
    label: '公式块',
    id: 'blockMath',
    run: ({ editor }) =>
      editor.chain().focus().insertContent({ type: 'blockMath', attrs: { latex: '' } }).run(),
  },
  {
    keys: 'Mod+Shift+M',
    label: 'Mermaid',
    id: 'mermaid',
    run: ({ editor }) => insertMermaid(editor),
  },
  {
    keys: 'Mod+Shift+U',
    label: 'PlantUML',
    id: 'plantuml',
    run: ({ editor }) => insertPlantuml(editor),
  },
  {
    keys: 'Mod+Shift+K',
    label: '代码块',
    id: 'codeBlock',
    // 走 codeBlockToggle：TipTap 自己的 toggleCodeBlock 用 isNodeActive 判活跃，
    // 而那个判定在「Ctrl+A 选中文档」时恒为 false（文档末尾的必需空段落把长度比较
    // 拉低了），于是代码块永远关不掉。详见 codeBlockToggle.ts。
    run: ({ editor }) => toggleCodeBlockSelection(editor),
  },
  {
    keys: 'Mod+Shift+Q',
    label: '引用',
    id: 'blockquote',
    run: ({ editor }) => editor.chain().focus().toggleBlockquote().run(),
  },
  {
    keys: 'Mod+Shift+[',
    label: '有序列表',
    id: 'orderedList',
    run: ({ editor }) => editor.chain().focus().toggleOrderedList().run(),
  },
  {
    keys: 'Mod+Shift+]',
    label: '无序列表',
    id: 'bulletList',
    run: ({ editor }) => editor.chain().focus().toggleBulletList().run(),
  },
  {
    keys: 'Mod+Shift+X',
    label: '任务列表',
    id: 'taskList',
    run: ({ editor }) => editor.chain().focus().toggleTaskList().run(),
  },
  {
    keys: 'Mod+]',
    label: '增加缩进',
    id: 'indent',
    // `listItem`, not `list`: there is no node called `list` in the schema
    // (only `bulletList` / `orderedList` / `taskList` and their `listItem`), and
    // `isActive` with an unknown name returns false WITHOUT raising - so this
    // guard silently turned both indentation keys into no-ops. Measured:
    // `isActive('list')` false, `isActive('listItem')` true, in a bullet list.
    // `sinkListItem`/`liftListItem` were already asking for `listItem`, so the
    // guard was the only place using the name that does not exist.
    run: ({ editor }) => (editor.isActive('listItem') ? editor.chain().focus().sinkListItem('listItem').run() : false),
  },
  {
    keys: 'Mod+[',
    label: '减少缩进',
    id: 'outdent',
    run: ({ editor }) => (editor.isActive('listItem') ? editor.chain().focus().liftListItem('listItem').run() : false),
  },
  {
    keys: 'Alt+ArrowUp',
    label: '上移行/块',
    id: 'moveBlockUp',
    // 表格里移动当前行；表格外仍按原样移动整个块。
    run: ({ editor }) => (editor.isActive('table') ? moveRowUnderCaret(editor, -1) : moveBlock(editor, -1)),
  },
  {
    keys: 'Alt+ArrowDown',
    label: '下移行/块',
    id: 'moveBlockDown',
    run: ({ editor }) => (editor.isActive('table') ? moveRowUnderCaret(editor, 1) : moveBlock(editor, 1)),
  },

  // ---- 导航 ------------------------------------------------------
  {
    keys: 'Mod+Home',
    label: '跳到文首',
    allowReadOnly: true,
    id: 'docStart',
    run: ({ editor }) => jumpToDocEdge(editor, 'start'),
  },
  {
    keys: 'Mod+End',
    label: '跳到文末',
    allowReadOnly: true,
    id: 'docEnd',
    run: ({ editor }) => jumpToDocEdge(editor, 'end'),
  },
  {
    keys: 'Mod+Alt+ArrowUp',
    label: '跳到文首（方向键）',
    allowReadOnly: true,
    id: 'docStartAlt',
    run: ({ editor }) => jumpToDocEdge(editor, 'start'),
  },
  {
    keys: 'Mod+Alt+ArrowDown',
    label: '跳到文末（方向键）',
    allowReadOnly: true,
    id: 'docEndAlt',
    run: ({ editor }) => jumpToDocEdge(editor, 'end'),
  },

  // ---- 结构化选择 ------------------------------------------------
  {
    keys: 'Mod+D',
    label: '选中单词',
    allowReadOnly: true,
    id: 'selectWord',
    run: ({ editor }) => selectUnit(editor, 'word'),
  },
  {
    keys: 'Mod+L',
    label: '选中句子',
    allowReadOnly: true,
    id: 'selectSentence',
    run: ({ editor }) => selectUnit(editor, 'sentence'),
  },
  {
    keys: 'Mod+E',
    label: '选中样式域',
    allowReadOnly: true,
    id: 'selectScope',
    run: ({ editor }) => selectScope(editor),
  },
  {
    keys: 'Mod+Alt+P',
    label: '选中段落/块',
    allowReadOnly: true,
    id: 'selectBlock',
    run: ({ editor }) => selectUnit(editor, 'block'),
  },

  // ---- View ------------------------------------------------------------
  {
    keys: 'Mod+/',
    label: '源码模式',
    allowReadOnly: true,
    id: 'sourceMode',
    // No explicit line: the webview's host bridge knows the current viewport and
    // supplies it, so the source pane opens aligned instead of at line 1.
    run: ({ host }) => (host.toggleSourceMode(), true),
  },
  { keys: 'F8', label: '专注模式', id: 'focusMode', allowReadOnly: true, run: ({ toggleFocusMode }) => (toggleFocusMode(), true) },
  {
    keys: 'F9',
    label: '打字机模式',
    allowReadOnly: true,
    id: 'typewriterMode',
    run: ({ toggleTypewriterMode }) => (toggleTypewriterMode(), true),
  },
  {
    keys: 'Mod+Alt+H',
    label: '隐藏/显示工具栏',
    allowReadOnly: true,
    id: 'toggleToolbar',
    run: ({ toggleToolbar }) => (toggleToolbar(), true),
  },
  // 大纲视图在 MDMan 侧栏里，与侧栏开关结果重叠，因此只保留侧栏。
  { keys: 'Mod+Shift+L', label: '侧栏', id: 'sidebar', allowReadOnly: true, run: ({ host }) => (host.toggleSidebar(), true) },
  {
    keys: 'Mod+Alt+R',
    label: '只读预览',
    id: 'readOnly',
    allowReadOnly: true,
    run: ({ toggleReadOnly }) => (toggleReadOnly(), true),
  },
];

export const SHORTCUT_BINDINGS: Binding[] = BINDING_SPECS.map(spec => ({ ...spec, shortcut: defaultShortcut(spec.keys) }));

/**
 * 稳定的动作 ID（设置项 `mdman.shortcuts` 的键）。用语义名而不是键位本身：
 * 用户改了键位之后，配置里的键不能跟着变。
 */
export function bindingId(binding: Binding): string {
  return binding.id;
}

/** 把用户写的组合键规范化成内部 keys 格式（空串 = 禁用，null = 无法识别）。 */
export function normalizeShortcut(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed || /^(none|off|disabled)$/i.test(trimmed)) return '';
  let mod = false;
  let alt = false;
  let shift = false;
  let key = '';
  for (const part of trimmed.split('+').map(p => p.trim()).filter(Boolean)) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'control' || lower === 'mod' || lower === 'cmd' ||
        lower === 'command' || lower === 'meta') mod = true;
    else if (lower === 'alt' || lower === 'option') alt = true;
    else if (lower === 'shift') shift = true;
    else if (part) key = part;
  }
  if (!key) return null;
  const special: Record<string, string> = {
    up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
    '↑': 'ArrowUp', '↓': 'ArrowDown', '←': 'ArrowLeft', '→': 'ArrowRight',
    esc: 'Escape', escape: 'Escape', space: 'Space', enter: 'Enter', tab: 'Tab',
    backspace: 'Backspace', delete: 'Delete', home: 'Home', end: 'End',
    pageup: 'PageUp', pagedown: 'PageDown',
    '`': '`', '\\': '\\', '/': '/', '[': '[', ']': ']', '=': '=', '-': '-',
  };
  const lowerKey = key.toLowerCase();
  const shiftedBase = shift ? SHIFTED_BASE[key] : undefined;
  let base: string;
  if (shiftedBase) base = shiftedBase;
  else if (special[lowerKey]) base = special[lowerKey];
  else if (key.length === 1) base = key.toUpperCase();
  else if (/^f\d{1,2}$/i.test(key)) base = key.toUpperCase();
  else if (/^arrow(up|down|left|right)$/i.test(key)) {
    base = `Arrow${lowerKey.slice(5, 6).toUpperCase()}${lowerKey.slice(6)}`;
  } else return null;
  const parts: string[] = [];
  if (mod) parts.push('Mod');
  if (alt) parts.push('Alt');
  if (shift) parts.push('Shift');
  parts.push(base);
  return parts.join('+');
}

/** 系统/编辑器默认快捷键（以及本插件不由快捷键表分发的键）。 */
const RESERVED_SHORTCUTS = new Set([
  // 剪贴板与撤销 / 重做
  'Mod+C', 'Mod+V', 'Mod+X', 'Mod+A', 'Mod+Z', 'Mod+Y', 'Mod+Shift+Z',
  'Mod+Insert', 'Shift+Insert', 'Mod+Shift+V',
  // 文件 / 窗口 / 打印
  'Mod+S', 'Mod+Shift+S', 'Mod+P', 'Mod+O', 'Mod+N', 'Mod+W', 'Mod+Shift+W',
  'Mod+Shift+N', 'Mod+Shift+T', 'Mod+R', 'Mod+Shift+R', 'Mod+F4',
  // 查找 / 替换
  'Mod+F', 'Mod+H', 'Mod+Shift+H', 'F3', 'Shift+F3', 'Mod+F3', 'Mod+Shift+F',
  // 标签切换 / 窗口切换
  'Mod+Tab', 'Mod+Shift+Tab', 'Alt+Tab', 'Alt+Shift+Tab', 'Alt+F4',
  // 浏览器 / VS Code 通用
  'F1', 'F5', 'Mod+F5', 'Shift+F5', 'F11', 'F12',
  'Mod+Shift+I', 'Mod+Shift+J', 'Mod+Shift+C', 'Mod+Shift+P', 'Mod+Shift+E',
  'Mod+Shift+G', 'Mod+Shift+D', 'Mod+Shift+X', 'Mod+Shift+M', 'Mod+Shift+O',
  'Mod+Shift+K', 'Mod+Shift+`',
  // 光标移动 / 选择 / 删除
  'Mod+Home', 'Mod+End', 'Mod+Left', 'Mod+Right', 'Mod+Up', 'Mod+Down',
  'Mod+Shift+Left', 'Mod+Shift+Right', 'Mod+Shift+Up', 'Mod+Shift+Down',
  'Mod+Shift+Home', 'Mod+Shift+End', 'Mod+Backspace', 'Mod+Delete',
  'Mod+PageUp', 'Mod+PageDown', 'Mod+Shift+PageUp', 'Mod+Shift+PageDown',
  // 浏览器 / 系统常用单键（与插件默认键重合的由冲突检查兜底；这里拦住
  // 「先把原动作改走、再把公共键让给别的动作」的情况）
  'Mod+0', 'Mod+1', 'Mod+2', 'Mod+3', 'Mod+4', 'Mod+5', 'Mod+6', 'Mod+7',
  'Mod+8', 'Mod+9', 'Mod+=', 'Mod+-', 'Mod+/', 'Mod+B', 'Mod+I', 'Mod+U',
  'Mod+K', 'Mod+T', 'Mod+Q', 'Mod+M', 'Mod+G', 'Mod+E', 'Mod+L', 'Mod+D',
  'Alt+ArrowLeft', 'Alt+ArrowRight', 'Alt+ArrowUp', 'Alt+ArrowDown',
]);

export function isReservedShortcut(canonical: string): boolean {
  return RESERVED_SHORTCUTS.has(canonical);
}

function humanizeShortcut(keys: string): string {
  return keys
    .replace(/\bMod\b/g, 'Ctrl')
    .replace(/ArrowUp/g, '↑')
    .replace(/ArrowDown/g, '↓')
    .replace(/ArrowLeft/g, '←')
    .replace(/ArrowRight/g, '→');
}

let effectiveKeysById = new Map<string, string>();
let effectiveByKey = new Map<string, Binding>();

/** 应用 mdman.shortcuts 覆盖（空串 = 禁用）；冲突项忽略并返回警告。 */
export function configureShortcuts(custom?: Record<string, string>): string[] {
  const warnings: string[] = [];
  const assigned = new Map<string, string>();
  for (const binding of SHORTCUT_BINDINGS) assigned.set(bindingId(binding), binding.keys);

  if (custom && typeof custom === 'object') {
    for (const binding of SHORTCUT_BINDINGS) {
      const id = bindingId(binding);
      if (!Object.prototype.hasOwnProperty.call(custom, id)) continue;
      const raw = custom[id];
      if (typeof raw !== 'string') {
        warnings.push(`快捷键配置 ${id} 不是字符串，已忽略`);
        continue;
      }
      const normalized = normalizeShortcut(raw);
      if (normalized === null) {
        warnings.push(`快捷键「${raw}」无法识别（${id}），已忽略`);
        continue;
      }
      if (normalized === binding.keys) continue; // 显式写回自身默认：合法，无需校验
      if (normalized !== '') {
        if (isReservedShortcut(normalized)) {
          warnings.push(`快捷键「${raw}」与系统 / 编辑器默认快捷键冲突（${id}），已忽略`);
          continue;
        }
        const conflict = SHORTCUT_BINDINGS.find(
          other => bindingId(other) !== id && assigned.get(bindingId(other)) === normalized
        );
        if (conflict) {
          warnings.push(`快捷键「${raw}」与「${conflict.label}」重复（${id}），已忽略`);
          continue;
        }
      }
      assigned.set(id, normalized);
    }
  }

  effectiveKeysById = assigned;
  effectiveByKey = new Map<string, Binding>();
  for (const binding of SHORTCUT_BINDINGS) {
    const key = assigned.get(bindingId(binding)) ?? '';
    if (key) effectiveByKey.set(key, binding);
  }
  return warnings;
}

configureShortcuts();

/** 当前生效的快捷键文本（给工具栏提示 / 设置面板用）；空字符串 = 已禁用。 */
export function shortcutLabelFor(binding: Binding): string {
  const key = effectiveKeysById.get(bindingId(binding));
  if (key === undefined || key === '') return '';
  if (key === binding.keys) return binding.shortcut;
  return humanizeShortcut(key);
}

export function lookupBinding(name: string): Binding | undefined {
  return effectiveByKey.get(name);
}

/** Returns true when the key was consumed; unmatched keys fall through to PM plugins. */
export function dispatchShortcut(event: KeyboardEvent, ctx: ShortcutContext): boolean {
  const name = keyName(event);
  const binding = lookupBinding(name);
  if (!binding) return false;
  if (ctx.isReadOnly() && !binding.allowReadOnly) {
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  let handled = false;
  try {
    handled = binding.run(ctx) !== false;
  } catch {
    // A throwing binding has not done the command; leave the key alone rather
    // than reporting success for something that never ran.
    return false;
  }
  if (!handled) return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}
