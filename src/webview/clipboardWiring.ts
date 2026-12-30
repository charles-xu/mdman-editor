/** Clipboard and block hit-test helpers shared by the context menu. */
import type { Editor } from '@tiptap/core';
import { markdownForSelection } from './editor';
import { insertPlainText } from './plainPaste';

export type BlockKind = 'mermaid' | 'plantuml' | 'blockMath';

/** Hit-test diagram/formula blocks and select the whole node. */
export function blockNodeAt(editor: Editor | null, x: number, y: number): { kind: BlockKind } | null {
  if (!editor) return null;
  let pos: number | undefined;
  try {
    pos = editor.view.posAtCoords({ left: x, top: y })?.pos;
  } catch {
    return null;
  }
  if (pos === undefined) return null;
  const { doc } = editor.state;
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth >= 0; depth -= 1) {
    const node = $pos.node(depth);
    if (node.type.name !== 'mermaid' && node.type.name !== 'plantuml' && node.type.name !== 'blockMath') continue;
    const start = $pos.before(depth);
    editor.commands.setNodeSelection(start);
    return { kind: node.type.name as BlockKind };
  }
  return null;
}

export async function pasteAsPlainText(editor: Editor | null, onError: (message: string) => void): Promise<void> {
  try {
    const text = await navigator.clipboard?.readText();
    if (text && editor) insertPlainText(editor.view, text);
  } catch {
    onError('无法读取剪贴板');
  }
}

export function copySelectionRich(editor: Editor | null): void {
  if (!editor) return;
  const { from, to } = editor.state.selection;
  if (from === to) return;
  editor.commands.focus();
  let copied = false;
  try {
    copied = document.execCommand?.('copy') ?? false;
  } catch {
    copied = false;
  }
  if (!copied) void navigator.clipboard?.writeText(editor.state.doc.textBetween(from, to, '\n'));
}

export function copySelectionText(editor: Editor | null): void {
  if (!editor) return;
  const { from, to } = editor.state.selection;
  if (from === to) return;
  void navigator.clipboard?.writeText(editor.state.doc.textBetween(from, to, '\n'));
}

export function copySelectionMarkdown(editor: Editor | null): void {
  if (!editor) return;
  const { from, to } = editor.state.selection;
  if (from === to) return;
  void navigator.clipboard?.writeText(markdownForSelection(editor));
}
