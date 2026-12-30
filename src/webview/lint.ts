/** Document health checks for design docs (structure, tables, placeholders, diagrams). */
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { headingSlug } from '../shared/headingNumbers';

export interface LintIssue {
  id: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  pos: number;
  /** 可选的精确高亮范围（缺省时定位到 pos 所在顶层块）。 */
  from?: number;
  to?: number;
  /** 精确范围是否适合行内装饰高亮（跨块的行范围只用块高亮）。 */
  inline?: boolean;
  fixLabel?: string;
  fix?: () => void;
}

function tableCols(row: PMNode): number {
  let cols = 0;
  row.forEach(cell => {
    cols += Number(cell.attrs.colspan ?? 1);
  });
  return cols;
}

function lintTables(editor: Editor, doc: PMNode): LintIssue[] {
  const issues: LintIssue[] = [];
  doc.forEach((node, pos) => {
    if (node.type.name !== 'table') return;
    const rows: PMNode[] = [];
    const rowPositions: number[] = [];
    let rowPos = pos + 1;
    node.forEach(row => {
      rows.push(row);
      rowPositions.push(rowPos);
      rowPos += row.nodeSize;
    });
    if (rows.length === 0) return;
    const headerCols = tableCols(rows[0]);
    const badRows: number[] = [];
    for (let i = 1; i < rows.length; i += 1) {
      if (tableCols(rows[i]) !== headerCols) badRows.push(i);
    }
    if (badRows.length > 0) {
      const fixable = badRows.some(i => tableCols(rows[i]) < headerCols);
      const firstBad = badRows[0];
      issues.push({
        id: `table-cols-${pos}`,
        severity: 'warning',
        message: `表格列数不一致：表头 ${headerCols} 列，第 ${badRows.map(i => i + 1).join('、')} 行列数不同`,
        pos,
        from: rowPositions[firstBad],
        to: rowPositions[firstBad] + rows[firstBad].nodeSize,
        ...(fixable
          ? {
              fixLabel: '补齐空列',
              fix: () => {
                const { state } = editor;
                const table = state.doc.nodeAt(pos);
                if (!table || table.type.name !== 'table') return;
                const schema = state.schema;
                const tr = state.tr;
                const targets: Array<{ rowPos: number; row: PMNode }> = [];
                let rowPos = pos + 1;
                table.forEach(row => {
                  targets.push({ rowPos, row });
                  rowPos += row.nodeSize;
                });
                const headerRow = targets[0]?.row;
                const cols = headerRow ? tableCols(headerRow) : 0;
                for (let index = targets.length - 1; index >= 1; index -= 1) {
                  const { rowPos: start, row } = targets[index];
                  const have = tableCols(row);
                  if (have >= cols) continue;
                  const cells: PMNode[] = [];
                  row.forEach(cell => cells.push(cell));
                  for (let c = have; c < cols; c += 1) {
                    cells.push(schema.nodes.tableCell.create(null, schema.nodes.paragraph.create()));
                  }
                  tr.replaceWith(start, start + row.nodeSize, row.type.create(row.attrs, cells));
                }
                editor.view.dispatch(tr);
              },
            }
          : {}),
      });
    }
    const cellTexts = rows.map(row => {
      const cells: string[] = [];
      row.forEach(cell => cells.push(cell.textContent.trim()));
      return cells;
    });
    const headers = cellTexts[0] ?? [];
    const seenHeaders = new Map<string, number>();
    headers.forEach((text, index) => {
      if (!text) return;
      const key = text.toLowerCase();
      if (seenHeaders.has(key)) {
        issues.push({
          id: `table-dup-header-${pos}-${index}`,
          severity: 'warning',
          message: `表头重复：「${text}」`,
          pos,
          from: rowPositions[0],
          to: rowPositions[0] + rows[0].nodeSize,
        });
      } else {
        seenHeaders.set(key, index);
      }
    });
    const maxCols = Math.max(...cellTexts.map(cells => cells.length));
    for (let col = 0; col < maxCols; col += 1) {
      if (cellTexts.every(cells => !(cells[col] ?? '').trim())) {
        issues.push({
          id: `table-empty-col-${pos}-${col}`,
          severity: 'info',
          message: `表格第 ${col + 1} 列整列为空`,
          pos,
          from: rowPositions[0],
          to: rowPositions[0] + rows[0].nodeSize,
        });
      }
    }
  });
  return issues;
}

const PLACEHOLDER_PATTERN = /\b(T\u004fDO|FIX\u004dE|X\u0058X)\b|待补充|待完善/;

/** Find the exact text range of a pattern inside a top-level node (works for nested lists/tables). */
function findTextMatch(node: PMNode, pos: number, pattern: RegExp): { text: string; from: number; to: number } | null {
  let found: { text: string; from: number; to: number } | null = null;
  const visit = (current: PMNode, contentStart: number): void => {
    if (found) return;
    if (current.isTextblock) {
      let text = '';
      const positions: number[] = [];
      current.forEach((child, offset) => {
        const childPos = contentStart + offset;
        if (!child.isText) return;
        const value = child.text ?? '';
        text += value;
        for (let index = 0; index < value.length; index += 1) positions.push(childPos + index);
      });
      const match = pattern.exec(text);
      if (!match) return;
      const from = positions[match.index];
      const to = positions[match.index + match[0].length - 1];
      if (from !== undefined && to !== undefined) found = { text: match[0], from, to: to + 1 };
      return;
    }
    current.forEach((child, offset) => {
      if (child.content.size > 0) visit(child, contentStart + offset + 1);
    });
  };
  visit(node, pos + 1);
  return found;
}

function lintAnchors(doc: PMNode): LintIssue[] {
  const issues: LintIssue[] = [];
  const counts = new Map<string, number>();
  const slugs = new Set<string>();
  doc.forEach(node => {
    if (node.type.name !== 'heading') return;
    const base = headingSlug(node.textContent.trim());
    if (!base) return;
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    slugs.add(count === 0 ? base : `${base}-${count}`);
  });
  doc.descendants((node, pos) => {
    if (!node.isText) return true;
    for (const mark of node.marks) {
      if (mark.type.name !== 'link') continue;
      const href = String(mark.attrs.href ?? '').trim();
      if (!href.startsWith('#')) continue;
      const raw = href.slice(1);
      let target = raw;
      try { target = decodeURIComponent(raw); } catch { /* keep raw */ }
      if (!slugs.has(target) && !slugs.has(target.toLowerCase())) {
        issues.push({
          id: `anchor-missing-${pos}-${href}`,
          severity: 'warning',
          message: `内部锚点不存在：${href}`,
          pos,
          from: pos,
          to: pos + node.nodeSize,
          inline: true,
        });
      }
    }
    return true;
  });
  return issues;
}

function lintCaptionNumbers(doc: PMNode): LintIssue[] {
  const issues: LintIssue[] = [];
  const seen = new Map<string, number>();
  const CAPTION = /^(图|表|figure|fig\.?|table|tab\.?)\s*([0-9]+(?:[.\-][0-9]+)*)/i;
  doc.forEach((node, pos) => {
    if (node.type.name !== 'paragraph') return;
    const text = node.textContent.trim();
    if (!text || /[。！？.!?]$/.test(text)) return;
    const match = CAPTION.exec(text);
    if (!match) return;
    const token = match[1].toLowerCase();
    const kind = token === '图' || token === 'figure' || token === 'fig' || token === 'fig.' ? '图' : '表';
    const key = `${kind}${match[2]}`;
    if (seen.has(key)) {
      issues.push({
        id: `caption-dup-${pos}`,
        severity: 'info',
        message: `图表编号重复：${key}`,
        pos,
        from: pos + 1,
        to: pos + node.nodeSize - 1,
      });
    } else {
      seen.set(key, pos);
    }
  });
  return issues;
}

export function runLint(editor: Editor): LintIssue[] {
  const issues: LintIssue[] = [];
  const { doc } = editor.state;
  let previousLevel = 0;
  const seenHeadings = new Map<string, number>();

  doc.forEach((node, pos) => {
    if (node.type.name === 'heading') {
      const level = Number(node.attrs.level ?? 1);
      const text = node.textContent.trim();
      if (previousLevel > 0 && level > previousLevel + 1) {
        const nextLevel = previousLevel + 1;
        issues.push({
          id: `heading-skip-${pos}`,
          severity: 'warning',
          message: `标题跳级：H${previousLevel} → H${level}「${text || '（空标题）'}」`,
          pos,
          from: pos + 1,
          to: pos + node.nodeSize - 1,
          fixLabel: `改为 H${nextLevel}`,
          fix: () => {
            const current = editor.state.doc.nodeAt(pos);
            if (!current || current.type.name !== 'heading') return;
            editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, level: nextLevel }));
          },
        });
      }
      if (text) {
        const key = `${level}:${text}`;
        if (seenHeadings.has(key)) {
          issues.push({
            id: `heading-dup-${pos}`,
            severity: 'info',
            message: `重复标题：H${level}「${text}」`,
            pos,
            from: pos + 1,
            to: pos + node.nodeSize - 1,
          });
        } else {
          seenHeadings.set(key, pos);
        }
      }
      previousLevel = level;
    }

    const placeholder = findTextMatch(node, pos, PLACEHOLDER_PATTERN);
    if (placeholder) {
      issues.push({
        id: `placeholder-${pos}`,
        severity: 'warning',
        message: `占位/待办内容：${placeholder.text}`,
        pos,
        from: placeholder.from,
        to: placeholder.to,
        inline: true,
      });
    }

    node.descendants((child, childPos) => {
      if (child.type.name === 'image' && !(child.attrs.src ?? '').trim()) {
        issues.push({
          id: `image-empty-${pos}-${childPos}`,
          severity: 'warning',
          message: '图片地址为空',
          pos,
          from: pos,
          to: pos + node.nodeSize,
        });
        return false;
      }
      return true;
    });

    if (node.type.name === 'mermaid' || node.type.name === 'plantuml') {
      const dom = editor.view.nodeDOM(pos) as HTMLElement | null;
      const error = dom?.querySelector('.mle-diagram-preview.is-error')?.textContent?.trim() ?? '';
      if (error) {
        const label = node.type.name === 'mermaid' ? 'Mermaid' : 'PlantUML';
        issues.push({
          id: `${node.type.name}-error-${pos}`,
          severity: 'error',
          message: `${label} 渲染失败：${error.replace(/\s+/g, ' ').slice(0, 80)}`,
          pos,
          from: pos,
          to: pos + node.nodeSize,
        });
      }
    }
  });

  issues.push(...lintTables(editor, doc));
  issues.push(...lintAnchors(doc));
  issues.push(...lintCaptionNumbers(doc));
  return issues.sort((a, b) => a.pos - b.pos);
}

export interface RelativeTarget {
  pos: number;
  to: number;
  href: string;
  path: string;
}

/** Relative local links/images (skip URLs, anchors and absolute paths). */
export function collectRelativeTargets(doc: PMNode): RelativeTarget[] {
  const targets: RelativeTarget[] = [];
  const consider = (raw: string, pos: number, to: number): void => {
    const href = (raw ?? '').trim();
    if (!href || href.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('/')) return;
    let clean = href.split('#')[0].split('?')[0];
    try {
      clean = decodeURIComponent(clean);
    } catch {
      // keep raw
    }
    if (!clean) return;
    targets.push({ pos, to, href, path: clean });
  };
  doc.descendants((node, pos) => {
    if (node.type.name === 'image') consider(String(node.attrs.src ?? ''), pos, pos + node.nodeSize);
    if (node.isText) {
      for (const mark of node.marks) {
        if (mark.type.name === 'link') consider(String(mark.attrs.href ?? ''), pos, pos + node.nodeSize);
      }
    }
    return true;
  });
  return targets;
}
