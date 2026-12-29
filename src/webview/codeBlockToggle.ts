/**
 * Toggling the code block for the keyboard, toolbar and slash menu. TipTap's
 * toggleCodeBlock misjudges Ctrl+A (the required trailing empty paragraph makes
 * isNodeActive false), so this module decides "all covered blocks are code".
 */
import type { Editor } from '@tiptap/core';
import type { JSONContent } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';

/** ProseMirror 的必需尾块：空段落。它不该参与代码块的开关判定。 */
function isEmptyParagraph(node: PMNode): boolean {
  return node.type.name === 'paragraph' && node.content.size === 0;
}

export interface CodeBlockDecision {
  /** true = 这次要把选区变成代码块；false = 变回普通段落。 */
  turnOn: boolean;
  /** 参与转换的块（已剔除尾部空段落），按文档顺序。 */
  covered: Array<{ node: PMNode; pos: number }>;
}

/** 这次切换是开还是关，以及选区覆盖了哪些块。 */
export function decideCodeBlockToggle(editor: Editor): CodeBlockDecision {
  const { state } = editor;
  const { from, to } = state.selection;

  const covered: Array<{ node: PMNode; pos: number }> = [];
  state.doc.forEach((node, pos) => {
    if (pos + node.nodeSize <= from || pos >= to) return;
    covered.push({ node, pos });
  });

  const considered =
    covered.length > 1 && isEmptyParagraph(covered[covered.length - 1].node)
      ? covered.slice(0, -1)
      : covered;

  const turnOn =
    considered.length === 0 || !considered.every(entry => entry.node.type.name === 'codeBlock');
  return { turnOn, covered: considered };
}

/** 把块内文字当 Markdown 解析；解析不出块又确实有文字时返回 null（让调用方退回）。 */
function parseAsMarkdown(editor: Editor, text: string): JSONContent[] | null {
  if (text.trim() === '') return [];
  try {
    const parsed = editor.markdown?.parse(text) as JSONContent | undefined;
    const blocks = parsed?.content;
    if (Array.isArray(blocks) && blocks.length > 0) return blocks;
  } catch {
    // 解析器抛错就退回普通段落——不能让「取消代码块」把文字弄丢。
  }
  return null;
}

/** 代码块内容里出现围栏会破坏 Markdown 结构。 */
const HAS_FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/m;

/** 把一段文档内容序列化成 Markdown 源码；失败时返回 null（调用方退回纯文本）。 */
function serializeSlice(editor: Editor, from: number, to: number): string | null {
  try {
    const slice = editor.state.doc.slice(from, to);
    const manager = editor.markdown;
    if (!manager?.serialize) return null;
    const source = manager.serialize(slice.content.toJSON() as JSONContent);
    // 块级序列化器会在块之间留空行；整块作为代码块**内容**时必须清掉首尾换行，
    // 否则代码块第一行是空的、关掉时又会被解析回一个多余的空段落（实测表格就是这样）。
    return source.replace(/^\n+/, '').replace(/\n+$/, '');
  } catch {
    return null;
  }
}

/** 切换代码块。 */
export function toggleCodeBlockSelection(editor: Editor): boolean {
  if (editor.state.selection.empty) {
    return editor.chain().focus().toggleCodeBlock().run();
  }

  const { turnOn, covered } = decideCodeBlockToggle(editor);
  if (covered.length === 0) return false;

  const { state } = editor;
  const schema = state.schema;
  const codeBlockType = schema.nodes.codeBlock;
  const paragraphType = schema.nodes.paragraph;
  if (!codeBlockType || !paragraphType) return false;

  const firstPos = covered[0].pos;
  const last = covered[covered.length - 1];
  const coveredEnd = last.pos + last.node.nodeSize;
  let tr = state.tr;

  if (turnOn) {
    /** 关闭时用 replaceWith 整段替换，而不是逐块 setBlockType。 */
    const replacements = covered.map(entry => {
      // 代码块与 mermaid 节点**本身就是围栏块**，没有「再包一层代码块」这回事：
      // 原样保留。mermaid 尤其不能碰——它序列化出来就是 ```mermaid 围栏，塞进代码块
      // 会写成嵌套围栏，而代码块的围栏也是三反引号，解析时第一个内层围栏就被当成结束，
      // 文档越切越乱（实测 ` ```mermaid ` 会一层层套上去）。
      if (entry.node.type.name === 'codeBlock' || entry.node.type.name === 'mermaid' || entry.node.type.name === 'plantuml') return entry.node;

      const end = entry.pos + entry.node.nodeSize;
      // 富文本里 `**加粗**` 是「粗体」这个标记、文字只有 `加粗`；只搬文字的话那两个
      // 星号就永远消失了，之后再取消代码块也变不回来。代码块显示字面文本，而这段
      // 文字的字面形式就是它的 Markdown 源码。
      const source = serializeSlice(editor, entry.pos, end) ?? entry.node.textContent;

      // 其余块的源码里若出现围栏行，同样没有安全的表示方式（会把文档解析坏）。
      // 这种块保持原样——「没转成代码块」是用户看得见的小遗憾，「文档被越切越乱」
      // 是数据损坏。行内的 `` `代码` `` 不受影响，判定的是「有没有一行以围栏开头」。
      if (HAS_FENCE.test(source)) return entry.node;

      return codeBlockType.create({ language: null }, source ? schema.text(source) : null);
    });
    tr = tr.replaceWith(firstPos, coveredEnd, replacements);
  } else {
    const text = covered
      .filter(entry => entry.node.type.name === 'codeBlock')
      .map(entry => entry.node.textContent)
      .join('\n\n');
    const parsed = parseAsMarkdown(editor, text);

    // 解析不出来（空代码块，或解析器出错）：每个代码块退回一个普通段落，
    // 原文一个字都不丢。
    const replacements = parsed
      ? parsed.map(block => schema.nodeFromJSON(block))
      : covered.map(entry => paragraphType.create(null, entry.node.textContent ? schema.text(entry.node.textContent) : null));
    tr = tr.replaceWith(firstPos, coveredEnd, replacements.length > 0 ? replacements : paragraphType.create());
  }

  /** 选区要跨住刚转换的块，而不是收成一个光标。 */
  const size = tr.doc.content.size;
  const anchor = Math.min(firstPos + 1, Math.max(1, size - 1));
  const head = Math.min(coveredEnd - 1, Math.max(anchor, size - 1));
  const anchorNear = TextSelection.near(tr.doc.resolve(anchor), 1);
  const headNear = TextSelection.near(tr.doc.resolve(head), -1);
  tr = tr.setSelection(
    anchorNear.from <= headNear.from ? TextSelection.create(tr.doc, anchorNear.from, headNear.from) : anchorNear
  );

  editor.view.dispatch(tr);
  return true;
}
