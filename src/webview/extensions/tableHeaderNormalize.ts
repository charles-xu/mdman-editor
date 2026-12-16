/**
 * 让表格里**只有一行表头**——GFM 能表达的唯一种形态。
 *
 * ── 这条规则为什么必须存在 ──
 *
 * 用户 2026-12-16 报的：「从其他 markdown 复制一个表格，贴到现有表格上面……一个表格
 * 有两个表头了，并且第二个表头还在表格内部。」随后补充了一个决定性的观察：
 *
 *   「当时显示两个表头，如果我保存，重新打开，就变成一个表格了，感觉纯粹是渲染的问题。」
 *
 * 这条观察是对的，而且比「渲染问题」更准确：**Markdown 只能表达一个表头**。当时
 * 文档里确实是一个表格、两行都是 `tableHeader`——一个 ProseMirror 允许但 GFM 表达
 * 不了的结构。渲染层照实画出了两行表头；一存盘，序列化器把第二行当数据行写出去；
 * 重开时按 Markdown 解析回来，就只剩一个表头了。用户看到的「第二个表头」是那个
 * 非法结构在屏幕上的样子，磁盘上从来没有过。
 *
 * ── 为什么放在 appendTransaction 而不是粘贴处理里 ──
 *
 * 粘贴只是产生这种结构的**一条**路径。外部内容推入、撤销重做、程序化插入、以及将来
 * 任何新入口都可能造出「多行表头」。在 `appendTransaction` 里统一收拾，就不必指望
 * 每个入口都记得这件事——`mermaidNormalize.ts` 用的是同一个理由。
 *
 * ── 规则 ──
 *
 * 每个表格：第一行若是 `tableHeader` 就保留，**其余行里的 `tableHeader` 一律降级成
 * `tableCell`**。不动的部分：行内容、单元格内容、列对齐等属性全部原样保留。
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