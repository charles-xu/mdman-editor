/**
 * 让表格里只有一行表头——GFM 能表达的唯一种形态。
 * ProseMirror 允许多行 `tableHeader`，序列化时却只有第一行会写成表头分隔行。
 * 放在 `appendTransaction` 里统一处理：粘贴、外部内容推入、撤销历史都会经过它。
 * 规则：每个表格第一行若是 `tableHeader` 就保留，其余行的 `tableHeader` 降级为 `tableCell`，
 * 行内容、单元格内容与列对齐等属性原样保留。
 */
import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { Fragment, type Node as PMNode } from '@tiptap/pm/model';

export const TableHeaderNormalize = Extension.create({
  name: 'tableHeaderNormalize',

  addProseMirrorPlugins() {
    const headerType = () => this.editor.state.schema.nodes.tableHeader;
    const cellType = () => this.editor.state.schema.nodes.tableCell;

    return [
      new Plugin({
        appendTransaction: (transactions, _oldState, newState) => {
          if (!transactions.some(transaction => transaction.docChanged)) return null;
          const header = headerType();
          const cell = cellType();
          if (!header || !cell) return null;

          /** 把一行里所有 `tableHeader` 换成 `tableCell`。 */
          const demoteRow = (row: PMNode): PMNode => {
            if (row.childCount === 0) return row;
            const cells: PMNode[] = [];
            let changed = false;
            row.forEach(child => {
              if (child.type === header) {
                changed = true;
                cells.push(cell.create(child.attrs, child.content, child.marks));
              } else {
                cells.push(child);
              }
            });
            return changed ? row.copy(Fragment.fromArray(cells)) : row;
          };

          const replacements: Array<{ from: number; to: number; node: PMNode }> = [];
          newState.doc.descendants((node, pos) => {
            if (node.type.name !== 'table') return;
            let rowIndex = 0;
            let extraHeaders = 0;
            let needsHeader = false;
            const rows: PMNode[] = [];
            node.forEach(row => {
              // 第一行保留原样（它才是表头）；之后的表头行全部降级。
              if (rowIndex > 0 && row.firstChild && row.firstChild.type === header) {
                extraHeaders += 1;
                rows.push(demoteRow(row));
              } else {
                rows.push(row);
              }
              rowIndex += 1;
            });
            /**
             * 反过来的那半边：**第一行不是表头**。
             *
             * 粘贴一段只有数据行的 `<tbody>` 时，ProseMirror 会造出一个没有表头的
             * 表格（实测形状 `["Hr","rr"]` 里的第二个）。GFM 表达不了这种表格——
             * 序列化回去表头那一行没有来源。这里把第一行提升成表头。
             *
             * 提升而不是拒绝：内容都还在，只是「哪一行是表头」这个信息丢了，
             * 按 Markdown 的惯例第一行就是表头。
             */
            if (rowIndex > 0 && rows[0] && rows[0].firstChild && rows[0].firstChild.type !== header) {
              needsHeader = true;
              const cells: PMNode[] = [];
              let changed = false;
              rows[0].forEach(child => {
                if (child.type !== header) {
                  changed = true;
                  cells.push(header.create(child.attrs, child.content, child.marks));
                } else {
                  cells.push(child);
                }
              });
              if (changed) rows[0] = rows[0].copy(Fragment.fromArray(cells));
            }
            if (extraHeaders === 0 && !needsHeader) return;
            replacements.push({ from: pos, to: pos + node.nodeSize, node: node.copy(Fragment.fromArray(rows)) });
          });
          if (replacements.length === 0) return null;

          // 从后往前替换，前面的位置才不会失效。
          const tr = newState.tr;
          for (const replacement of replacements.reverse()) {
            tr.replaceWith(replacement.from, replacement.to, replacement.node);
          }
          return tr;
        },
      }),
    ];
  },
});