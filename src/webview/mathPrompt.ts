/** Inline/block formula edit prompt anchored at the formula position. */
import type { Editor } from '@tiptap/core';
import { showPrompt } from './anchoredPrompt';
import { rememberPreDeleteAnchor } from './undoAnchor';

export interface MathPromptOptions {
  getEditor: () => Editor | null;
  posAnchor: (pos: number) => { x: number; y: number } | null;
  toast: (message: string, anchor?: { x: number; y: number }, ms?: number) => void;
}

export function createMathPrompt(options: MathPromptOptions): (kind: 'inline' | 'block', latex: string, pos: number) => void {
  return (kind, latex, pos) => {
    const anchor = options.posAnchor(pos) ?? { x: window.innerWidth / 2, y: 120 };
    showPrompt({
      x: anchor.x,
      y: anchor.y,
      label: kind === 'block' ? '公式（LaTeX）' : '行内公式（LaTeX）',
      placeholder: 'E = mc^2',
      value: latex,
      onSubmit: value => {
        const editor = options.getEditor();
        if (!editor) return;
        const node = editor.state.doc.nodeAt(pos);
        if (!node || node.type.name !== (kind === 'block' ? 'blockMath' : 'inlineMath')) {
          options.toast(kind === 'block' ? '公式已不在原位置，修改未应用' : '行内公式已不在原位置，修改未应用', anchor);
          return;
        }
        if (value.length === 0) {
          rememberPreDeleteAnchor(editor);
          editor.chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize }).run();
          return;
        }
        editor.chain().focus().command(({ tr }) => {
          tr.setNodeMarkup(pos, undefined, { ...node.attrs, latex: value });
          return true;
        }).run();
      },
      onCancel: () => options.getEditor()?.commands.focus(),
    });
  };
}
