/**
 * 粘贴为纯文本（Ctrl+Shift+V）。
 *
 * 普通粘贴会优先用剪贴板里的 `text/html`，于是从网页 / Word 复制的内容会带着
 * 加粗、颜色、表格、图片进来。粘贴为纯文本只取 `text/plain`：不解析 Markdown
 * 语法、不继承任何字符样式，只按换行切成普通段落。
 *
 * 为什么不用 `navigator.clipboard.readText()` 做快捷键：webview 里读剪贴板需要
 * 额外权限，而 Ctrl+Shift+V 本来就会触发浏览器的原生 paste 事件；在 keydown 里
 * 记一个标记，等 paste 事件到了再从 `event.clipboardData` 取纯文本，不需要任何
 * 权限，也与图片粘贴、表格粘贴走同一套事件管线。
 */
import type { EditorView } from '@tiptap/pm/view';
import { Fragment, Slice, type Schema } from '@tiptap/pm/model';

/**
 * 纯文本 -> 无 mark 的段落片段。
 *
 * 空行与单换行都按段落切（与 ProseMirror 默认纯文本粘贴一致），文字不带任何
 * mark —— 即使光标正停在加粗文字里，粘进来的也是普通文字。
 */
export function plainTextSlice(schema: Schema, text: string): Slice {
  const lines = text.replace(/\r\n?/g, '\n').split(/\n+/);
  const paragraphs = lines.map(line =>
    schema.nodes.paragraph.create(null, line ? [schema.text(line)] : [])
  );
  return Slice.maxOpen(Fragment.fromArray(paragraphs), true);
}

/** 在当前选区插入纯文本；空文本不做事。 */
export function insertPlainText(view: EditorView, text: string): boolean {
  if (!text) return false;
  const slice = plainTextSlice(view.state.schema, text);
  // 刻意不带 `uiEvent: 'paste'`：TipTap 的粘贴规则（**粗体**、`代码`、链接等）
  // 只在带这个 meta 的事务上跑；纯文本粘贴要保留字面星号，不能被它们转成样式。
  const tr = view.state.tr.replaceSelection(slice).scrollIntoView();
  view.dispatch(tr.setMeta('paste', true));
  return true;
}
