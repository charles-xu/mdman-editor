/** Apply content that the HOST owns without touching the undo stack. */
import type { Editor } from '@tiptap/core';
import { EditorState, Selection } from '@tiptap/pm/state';

export interface AppliedExternal {
  changed: boolean;
  /** False when the renderer already held this exact content. */
  rebuilt: boolean;
}

/** Remove duplicate marks from parsed Markdown JSON. */
function dedupeMarks(node: unknown): unknown {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    for (const item of node) dedupeMarks(item);
    return node;
  }
  const record = node as { marks?: unknown; content?: unknown };
  if (Array.isArray(record.marks)) {
    const seen = new Set<string>();
    const out: unknown[] = [];
    for (const mark of record.marks) {
      const m = mark as { type?: string; attrs?: unknown };
      const key = `${m.type ?? ''}:${JSON.stringify(m.attrs ?? null)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(mark);
    }
    record.marks = out;
  }
  if (Array.isArray(record.content)) dedupeMarks(record.content);
  else if (record.content && typeof record.content === 'object') dedupeMarks(record.content);
  return node;
}

export function applyExternalContent(editor: Editor, markdownBody: string): AppliedExternal {
  let current = '';
  try {
    current = editor.getMarkdown();
  } catch {
    // 旧文档若处于无法序列化的状态（例如上一次导入中断留下的畸形表格），
    // 不能让比较本身阻止新内容覆盖进来。
  }
  if (current === markdownBody) return { changed: false, rebuilt: false };

  const { from, to } = editor.state.selection;
  const rawParsed = editor.markdown?.parse(markdownBody);
  if (!rawParsed) {
    editor.commands.setContent(markdownBody, { contentType: 'markdown', emitUpdate: false });
    return { changed: true, rebuilt: true };
  }

  const parsed = dedupeMarks(rawParsed);
  const node = editor.schema.nodeFromJSON(parsed);
  try {
    const tr = editor.state.tr
      .replaceWith(0, editor.state.doc.content.size, node.content)
      .setMeta('addToHistory', false)
      .setMeta('uiEvent', 'external-content');
    editor.view.dispatch(tr);
  } catch {
    // 外部内容替换整篇文档时，若旧状态与新结构在边界上合并失败（ProseMirror
    // close() 会抛 Invalid content for node paragraph），直接以解析好的 node
    // 重建状态，保证文件内容仍能显示，而不是停在旧内容上。不再走 setContent
    // 重新解析一遍（重新解析会再次产生重复 mark，见 dedupeMarks）。
    const next = EditorState.create({
      doc: node,
      selection: Selection.atStart(node),
      plugins: editor.state.plugins,
    });
    editor.view.updateState(next);
  }

  // Keep the reader's position, clamped into the new document.
  const max = editor.state.doc.content.size;
  editor.commands.setTextSelection({
    from: Math.min(Math.max(0, from), max),
    to: Math.min(Math.max(0, to), max),
  });
  return { changed: true, rebuilt: true };
}
