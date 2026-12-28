/** Document health checks for design docs (structure, tables, placeholders, diagrams). */
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { collectDocFigures, isStandaloneImageBlock } from './extensions/figureNumbering';

export interface LintIssue {
  id: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  pos: number;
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
    node.forEach(row => rows.push(row));
    if (rows.length === 0) return;
    const headerCols = tableCols(rows[0]);
    const badRows: number[] = [];
    for (let i = 1; i < rows.length; i += 1) {
      if (tableCols(rows[i]) !== headerCols) badRows.push(i);
    }
    if (badRows.length === 0) return;
    const fixable = badRows.some(i => tableCols(rows[i]) < headerCols);
    issues.push({
      id: `table-cols-${pos}`,
      severity: 'warning',
      message: `表格列数不一致：表头 ${headerCols} 列，第 ${badRows.map(i => i + 1).join('、')} 行列数不同`,
      pos,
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
  });
  return issues;
}

const PLACEHOLDER_PATTERN = /\b(T\u004fDO|FIX\u004dE|X\u0058X)\b|待补充|待完善/;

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
          });
        } else {
          seenHeadings.set(key, pos);
        }
      }
      previousLevel = level;
    }

    const placeholder = node.textContent.match(PLACEHOLDER_PATTERN);
    if (placeholder) {
      issues.push({
        id: `placeholder-${pos}`,
        severity: 'warning',
        message: `占位/待办内容：${placeholder[0]}`,
        pos,
      });
    }

    node.descendants((child, childPos) => {
      if (child.type.name === 'image' && !(child.attrs.src ?? '').trim()) {
        issues.push({ id: `image-empty-${pos}-${childPos}`, severity: 'warning', message: '图片地址为空', pos });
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
        });
      }
    }
  });

  issues.push(...lintTables(editor, doc));
  issues.push(...lintFigureStructure(doc));
  return issues.sort((a, b) => a.pos - b.pos);
}

function lintFigureStructure(doc: PMNode): LintIssue[] {
  const issues: LintIssue[] = [];
  const entries = collectDocFigures(doc);
  const seenCaptions = new Set<string>();
  for (const entry of entries) {
    if (!entry.caption) continue;
    const key = `${entry.kind}:${entry.caption}`;
    if (seenCaptions.has(key)) {
      const prefix = entry.kind === 'figure' ? '图' : '表';
      issues.push({
        id: `caption-dup-${entry.pos}`,
        severity: 'warning',
        message: `图表标题重复：${prefix}「${entry.caption}」，引用无法确定目标`,
        pos: entry.pos,
      });
    } else {
      seenCaptions.add(key);
    }
  }

  const children: Array<{ node: PMNode; pos: number }> = [];
  let cursor = 0;
  doc.forEach(node => {
    children.push({ node, pos: cursor });
    cursor += node.nodeSize;
  });
  for (let i = 0; i < children.length; i += 1) {
    const { node, pos } = children[i];
    if (node.type.name === 'figureCaption') {
      const kind = node.attrs.kind === 'table' ? 'table' : 'figure';
      const text = node.textContent.trim();
      if (kind === 'figure') {
        const prev = children[i - 1]?.node;
        if (!prev || ((prev.type.name !== 'mermaid' && prev.type.name !== 'plantuml') && !isStandaloneImageBlock(prev))) {
          issues.push({
            id: `caption-place-${pos}`,
            severity: 'warning',
            message: `图标题位置不对：「图: ${text}」应紧跟在图下方`,
            pos,
          });
        }
      } else {
        const next = children[i + 1]?.node;
        if (!next || next.type.name !== 'table') {
          issues.push({
            id: `caption-place-${pos}`,
            severity: 'warning',
            message: `表标题位置不对：「表: ${text}」应放在表格上方`,
            pos,
          });
        }
      }
      continue;
    }
    if (node.type.name === 'figureRef') {
      const kind = node.attrs.kind === 'table' ? 'table' : 'figure';
      const title = String(node.attrs.title ?? '');
      const found = entries.some(entry => entry.kind === kind && entry.caption === title);
      if (!found) {
        const prefix = kind === 'figure' ? '图' : '表';
        issues.push({
          id: `ref-missing-${pos}`,
          severity: 'warning',
          message: `引用找不到${prefix}：{{${prefix}:${title}}}`,
          pos,
        });
      }
    }
  }
  return issues;
}

export interface RelativeTarget {
  pos: number;
  href: string;
  path: string;
}

/** Relative local links/images (skip URLs, anchors and absolute paths). */
export function collectRelativeTargets(doc: PMNode): RelativeTarget[] {
  const targets: RelativeTarget[] = [];
  const consider = (raw: string, pos: number): void => {
    const href = (raw ?? '').trim();
    if (!href || href.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('/')) return;
    let clean = href.split('#')[0].split('?')[0];
    try {
      clean = decodeURIComponent(clean);
    } catch {
      // keep raw
    }
    if (!clean) return;
    targets.push({ pos, href, path: clean });
  };
  doc.descendants((node, pos) => {
    if (node.type.name === 'image') consider(String(node.attrs.src ?? ''), pos);
    if (node.isText) {
      for (const mark of node.marks) {
        if (mark.type.name === 'link') consider(String(mark.attrs.href ?? ''), pos);
      }
    }
    return true;
  });
  return targets;
}
