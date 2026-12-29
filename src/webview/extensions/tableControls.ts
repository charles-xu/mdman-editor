/**
 * Floating table controls: a bar above the table under the caret. Actions map
 * to real Markdown constructs; column width is deliberately not offered.
 */
import { Extension } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { Selection } from '@tiptap/pm/state';
import { goToNextCell } from '@tiptap/pm/tables';
import { placeTableBar, type Rect } from '../tableBarPlacement';
import { tableCsvUnderCaret } from '../tableCsv';
import { button as makeButton, el } from '../dom';

type Align = 'left' | 'center' | 'right';

/**
 * 光标所在的是第几列；光标不在任何单元格里时返回 null。
 *
 * 按节点类型找到单元格层，再按 colspan 累加列号（合并单元格算多列）。不能用
 * 算术深度取列，否则选中整行/整格时 `.depth` 变浅会取错层。
 */
function columnIndexOf(editor: Editor): number | null {
  const { $anchor } = editor.state.selection;
  let cellDepth = -1;
  for (let depth = $anchor.depth; depth > 0; depth -= 1) {
    const name = $anchor.node(depth).type.name;
    if (name === 'tableCell' || name === 'tableHeader') cellDepth = depth;
    if (name === 'table') break;
  }
  if (cellDepth < 0) return null;

  // 按**列**数而不是按**子节点**数来数：合并过的单元格（colspan > 1）算一列的位置却
  // 占好几列，用子节点下标会数错。下面 `setColumnAlign` 里遍历各行时用的也是同一套
  // 累加口径，两边必须一致。
  const cell = $anchor.node(cellDepth);
  const row = $anchor.node(cellDepth - 1);
  let column = 0;
  let found = false;
  row.forEach(child => {
    if (found) return;
    if (child === cell) {
      found = true;
      return;
    }
    column += child.attrs.colspan ?? 1;
  });
  return found ? column : null;
}

/** GFM alignment is per column, so set it on every cell in the column. */
export function setColumnAlign(editor: Editor, align: Align | null): boolean {
  const { state } = editor;
  const { $anchor } = state.selection;

  let tableDepth = -1;
  for (let depth = $anchor.depth; depth > 0; depth -= 1) {
    if ($anchor.node(depth).type.name === 'table') {
      tableDepth = depth;
      break;
    }
  }
  if (tableDepth < 0) return false;

  const column = columnIndexOf(editor);
  if (column === null) return false;

  const table = $anchor.node(tableDepth);
  const tableContentStart = $anchor.start(tableDepth);

  const tr = state.tr;
  table.forEach((rowNode, rowOffset) => {
    const rowPosition = tableContentStart + rowOffset;
    let columnIndex = 0;
    rowNode.forEach((cellNode, cellOffset) => {
      if (columnIndex === column) {
        const cellPosition = rowPosition + 1 + cellOffset;
        tr.setNodeMarkup(cellPosition, undefined, { ...cellNode.attrs, align });
      }
      columnIndex += cellNode.attrs.colspan ?? 1;
    });
  });

  editor.view.dispatch(tr.setMeta('addToHistory', true).scrollIntoView());
  return true;
}

interface Action {
  id: string;
  /** 控制条上的短标签（位置紧张，两个字）。 */
  label: string;
  /** 右键菜单里的完整说法。菜单有地方，说得清楚比说得短重要。 */
  menuLabel: string;
  title: string;
  group: number;
  /** 破坏性操作（删行/删列/删表）在菜单里走错误色。控制条上不区分：那儿太窄。 */
  danger?: boolean;
  run: (editor: Editor) => void;
}

/** 表格操作一份清单，同时供控制条与右键菜单使用。 */
export const TABLE_ACTIONS: Action[] = [
  {
    id: 'rowAbove',
    label: '↑行',
    menuLabel: '在上方插入行',
    title: '在上方插入行',
    group: 0,
    run: e => e.chain().focus().addRowBefore().run(),
  },
  {
    id: 'rowBelow',
    label: '↓行',
    menuLabel: '在下方插入行',
    title: '在下方插入行',
    group: 0,
    run: e => e.chain().focus().addRowAfter().run(),
  },
  {
    id: 'rowDelete',
    label: '删行',
    menuLabel: '删除本行',
    title: '删除当前行',
    group: 0,
    danger: true,
    run: e => e.chain().focus().deleteRow().run(),
  },
  {
    id: 'colLeft',
    label: '←列',
    menuLabel: '在左侧插入列',
    title: '在左侧插入列',
    group: 1,
    run: e => e.chain().focus().addColumnBefore().run(),
  },
  {
    id: 'colRight',
    label: '→列',
    menuLabel: '在右侧插入列',
    title: '在右侧插入列',
    group: 1,
    run: e => e.chain().focus().addColumnAfter().run(),
  },
  {
    id: 'colDelete',
    label: '删列',
    menuLabel: '删除本列',
    title: '删除当前列',
    group: 1,
    danger: true,
    run: e => e.chain().focus().deleteColumn().run(),
  },
  {
    id: 'alignLeft',
    label: '左',
    menuLabel: '本列左对齐',
    title: '本列左对齐（写入 :---）',
    group: 2,
    run: e => setColumnAlign(e, 'left'),
  },
  {
    id: 'alignCenter',
    label: '中',
    menuLabel: '本列居中对齐',
    title: '本列居中对齐（写入 :---:）',
    group: 2,
    run: e => setColumnAlign(e, 'center'),
  },
  {
    id: 'alignRight',
    label: '右',
    menuLabel: '本列右对齐',
    title: '本列右对齐（写入 ---:）',
    group: 2,
    run: e => setColumnAlign(e, 'right'),
  },
  {
    id: 'delete',
    label: '删表',
    menuLabel: '删除整个表格',
    title: '删除整个表格',
    group: 3,
    danger: true,
    run: e => e.chain().focus().deleteTable().run(),
  },
  {
    id: 'copyCsv',
    label: 'CSV',
    menuLabel: '复制为 CSV',
    title: '复制整张表为 CSV',
    group: 4,
    run: e => {
      const csv = tableCsvUnderCaret(e);
      if (csv !== null) void navigator.clipboard?.writeText(csv);
    },
  },
  {
    id: 'exportCsv',
    label: '导出',
    menuLabel: '导出为 CSV 文件…',
    title: '导出整张表为 CSV 文件',
    group: 4,
    run: e => {
      const csv = tableCsvUnderCaret(e);
      if (csv !== null) csvExportHandler?.(csv);
    },
  },
];

let csvExportHandler: ((csv: string) => void) | null = null;

export function setCsvExportHandler(handler: (csv: string) => void): void {
  csvExportHandler = handler;
}

/** 右键点在表格里时把光标放进那一格并返回 true。 */
export function selectTableCellAt(editor: Editor, pos: number): boolean {
  const { doc } = editor.state;
  if (pos < 0 || pos > doc.content.size) return false;
  const $pos = doc.resolve(pos);
  let inTable = false;
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name === 'table') {
      inTable = true;
      break;
    }
  }
  if (!inTable) return false;
  // 走 `Selection.near` 而不是 `setTextSelection(pos)`：后者内部是
  // `TextSelection.create`，而 TextSelection 的构造要求两端都指向**含行内内容**的
  // 节点；`posAtCoords` 给出的位置可能正好落在单元格边框/行间隙上（那里是 tableRow
  // 或 table 本身），会抛 `RangeError: TextSelection endpoint not pointing into a
  // node with inline content`。`Selection.near` 负责收进最近的可放置位置。
  const next = Selection.near($pos);
  if (!next) return false;
  editor.view.dispatch(editor.state.tr.setSelection(next).setMeta('addToHistory', false));
  return true;
}

/**
 * `TABLE_ACTIONS` 在右键菜单里的形态（`ContextMenuItem` 的结构子集）。
 *
 * 用结构类型而不是 `import type { ContextMenuItem }`：`contextMenu.ts` 是 webview
 * 外壳的东西，扩展不该反向依赖它；两边只要能对上形状就行。
 */
export interface TableMenuItem {
  id: string;
  label: string;
  separator?: boolean;
  danger?: boolean;
  run: () => void;
}

/**
 * 单元格右键菜单的表格项：增删行列、整列对齐、删表。
 *
 * 菜单出现在鼠标处、选完即走，不像常驻控制条那样占着版面。
 *
 * 动作分组之间插分隔线，组序与 `TABLE_ACTIONS` 的 `group` 一致。
 */
export function tableMenuItems(editor: Editor): TableMenuItem[] {
  const items: TableMenuItem[] = [];
  let group = -1;
  for (const action of TABLE_ACTIONS) {
    if (action.group !== group && group !== -1) {
      items.push({ id: `table-sep-${action.group}`, label: '', separator: true, run: () => {} });
    }
    group = action.group;
    items.push({
      id: `table-${action.id}`,
      label: action.menuLabel,
      danger: action.danger,
      run: () => action.run(editor),
    });
  }
  return items;
}

/**
 * Position just inside the very last cell of the table containing the selection,
 * or null when the caret is not in a table.
 */
function findLastCellPos(editor: Editor): number | null {
  const { $anchor } = editor.state.selection;
  let tableDepth = -1;
  for (let depth = $anchor.depth; depth > 0; depth -= 1) {
    if ($anchor.node(depth).type.name === 'table') {
      tableDepth = depth;
      break;
    }
  }
  if (tableDepth < 0) return null;

  const table = $anchor.node(tableDepth);
  let rowOffset = 0;
  table.forEach((_row, offset) => {
    rowOffset = offset;
  });
  const lastRow = table.lastChild;
  if (!lastRow) return null;
  let cellOffset = 0;
  lastRow.forEach((_cell, offset) => {
    cellOffset = offset;
  });
  const lastCell = lastRow.lastChild;
  if (!lastCell) return null;
  // start(tableDepth) is the position just inside the table; +1 enters the row.
  return $anchor.start(tableDepth) + rowOffset + 1 + cellOffset + 1;
}

export const TableControls = Extension.create({
  name: 'tableControls',

  /** Tab in the last cell adds a row. */
  addKeyboardShortcuts() {
    return {
      Tab: ({ editor }) => {
        if (!editor.isActive('table')) return false;
        const lastCellPos = findLastCellPos(editor);
        if (lastCellPos === null || editor.state.selection.from < lastCellPos) return false;
        return editor
          .chain()
          .focus()
          .addRowAfter()
          .command(({ state, dispatch, view }) => {
            // The caret is in the old last cell; its next cell is the new row's
            // first cell, which is the natural place for the caret to continue.
            return goToNextCell(1)(state, dispatch, view);
          })
          .run();
      },
    };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    let bar: HTMLElement | null = null;
    /** 控制条上的「隐藏」被点击：在重新点击表格前不再自动弹出。 */
    let dismissed = false;

    const ensureBar = (): HTMLElement => {
      if (bar) return bar;
      const element = el('div', 'mle-table-bar');
      element.setAttribute('role', 'toolbar');

      // 第一个按钮：隐藏表格控制条（点击表格会重新显示）。
      const hideButton = makeButton('', '隐藏', () => {
        dismissed = true;
        hide();
      });
      hideButton.title = '隐藏表格工具栏（点击表格重新显示）';
      hideButton.dataset.action = 'hide';
      hideButton.addEventListener('mousedown', event => event.preventDefault());
      element.appendChild(hideButton);

      element.appendChild(el('span', 'mle-table-sep'));

      let group = -1;
      for (const action of TABLE_ACTIONS) {
        if (action.group !== group && group !== -1) {
          element.appendChild(el('span', 'mle-table-sep'));
        }
        group = action.group;

        const button = makeButton('', action.label, () => action.run(editor));
        button.title = action.title;
        button.dataset.action = action.id;
        // mousedown must not steal the editor selection.
        button.addEventListener('mousedown', event => event.preventDefault());
        element.appendChild(button);
      }

      document.body.appendChild(element);
      bar = element;
      return element;
    };

    const hide = (): void => {
      if (bar) bar.style.display = 'none';
    };

    /** 把控制条放好：位置口径在 tableBarPlacement，这里只负责量并写样式。 */
    const sync = (): void => {
      if (!editor.isActive('table')) {
        dismissed = false;
        hide();
        return;
      }
      if (dismissed) {
        hide();
        return;
      }
      const element = ensureBar();
      const table = selectionTableRect();
      if (!table) {
        hide();
        return;
      }
      // 先显示再量尺寸：`display:none` 时 `offsetWidth/Height` 都是 0，量出来是
      // 0 就会算错「以表格左边缘对齐」的位置。
      element.style.display = 'flex';
      element.style.position = 'fixed';
      const placement = placeTableBar({
        bar: { width: element.offsetWidth, height: element.offsetHeight },
        table,
        hostTop: editorHostRect().top,
        viewport: { width: window.innerWidth, height: window.innerHeight },
      });
      element.style.top = `${placement.top}px`;
      element.style.left = `${placement.left}px`;
    };

    /** 光标所在那张表的视口矩形。 */
    const selectionTableRect = (): Rect | null => {
      const rectOf = (el: Element | null | undefined): Rect | null => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
      };
      try {
        const node: Node = editor.view.domAtPos(editor.state.selection.from).node;
        // 文本节点没有 `closest`，退到它的父元素。用 `nodeType` 而不是
        // `instanceof Element`：测试环境里全局构造器未必齐全。
        const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
        const table = el?.closest('table');
        if (table) return rectOf(table);
      } catch {
        // 位置已失效（视图正在销毁）或环境没有布局引擎。
      }
      return rectOf(editor.view.dom.querySelector('table'));
    };

    /** 滚动容器的视口矩形；编辑器未挂载时退回全视口。 */
    const editorHostRect = (): { top: number } => {
      const host = editor.view.dom.closest('.mle-host') as HTMLElement | null;
      if (host) return host.getBoundingClientRect();
      return { top: 0 };
    };

    // 滚动时要重算：fixed 坐标不会自己跟着内容走。
    //
    // 挂在 window 的**捕获阶段**而不是 `.mle-host` 上，有两个好处：插件在编辑器
    // 挂载前就建好了，那时 `.mle-host` 还不存在；而且换掉滚动容器时这里不用改。
    // scroll 不冒泡，但捕获阶段会经过 window（实测：内层容器滚动时 window 冒泡阶段
    // 收到 0 次、捕获阶段收到 3 次），所以必须带 `true`。
    const onScroll = (): void => {
      if (bar && bar.style.display !== 'none') sync();
    };

    /** 点击表格任意位置：控制条若处于隐藏状态则重新显示。 */
    const onTableClick = (event: Event): void => {
      const target = event.target as Element | null;
      if (!target?.closest?.('table')) return;
      dismissed = false;
      sync();
    };

    return [
      new Plugin({
        view: () => {
          // 登记滚动监听要在 view() 里，而不是插件构造时：插件可能在编辑器挂到
          // 文档之前就建好，那时 window 上的监听虽然能加，但 destroy 时机不对齐。
          window.addEventListener('scroll', onScroll, true);
          editor.view.dom.addEventListener('mousedown', onTableClick, true);
          return {
            update: sync,
            destroy: () => {
              window.removeEventListener('scroll', onScroll, true);
              editor.view.dom.removeEventListener('mousedown', onTableClick, true);
              bar?.remove();
              bar = null;
            },
          };
        },
      }),
    ];
  },
});
