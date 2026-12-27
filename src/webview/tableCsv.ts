/** Serialize the table node under the caret to CSV. */
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';

function escapeCell(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim();
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function tableNodeToCsv(table: PMNode): string {
  const rows: string[] = [];
  table.forEach(row => {
    const cells: string[] = [];
    row.forEach(cell => cells.push(escapeCell(cell.textContent)));
    rows.push(cells.join(','));
  });
  return rows.join('\n');
}

/** Table node under the caret plus its position, or null. */
function tableUnderCaret(editor: Editor): { node: PMNode; pos: number } | null {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);
    if (node.type.name === 'table') {
      return { node, pos: $from.before(depth) };
    }
  }
  return null;
}

export function tableCsvUnderCaret(editor: Editor): string | null {
  const found = tableUnderCaret(editor);
  return found ? tableNodeToCsv(found.node) : null;
}
