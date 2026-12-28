/**
 * Toggling the code block, for the keyboard, the toolbar and the slash menu.
 *
 * Two problems live here, both reported from real use.
 *
 * ── 1. Ctrl+A 之后代码块关不掉 ────────────────────────────────────────────
 *
 * `Ctrl+A` 选中文档，再按 `Ctrl+J`，**再也关不掉**：每按一次就多一个空
 * 代码块。根因不在 CodeBlock 命令，而在它用的活跃判定：
 *
 *     toggleCodeBlock → toggleNode('codeBlock', 'paragraph')
 *     toggleNode 用 isNodeActive(state, codeBlock) 决定这次是「开」还是「关」
 *     isNodeActive：选区覆盖到的 codeBlock 长度之和 >= 选区长度 才算「已在里面」
 *
 * ProseMirror 的文档**必须以段落收尾**（它会在末尾垫一个空段落），而 `AllSelection`
 * （Ctrl+A）一定把那个尾段落包进选区。于是「覆盖到的代码块长度」永远差尾段落那两个
 * 位置，判定恒为 false，命令永远走「开」的分支。实测：
 *
 *     Ctrl+A 后   选区 0-16  paragraph                       → 开
 *     第 1 次     选区 0-18  codeBlock + paragraph（16 < 18） → 仍然「开」
 *     第 2 次     选区 0-20  codeBlock ×2 + paragraph（18 < 20）→ 仍然「开」
 *
 * 所以这里自己判定：末尾那个空段落不参与（它是必需结构，不可能是用户选的内容），
 * 且判据是「覆盖到的块是不是**全是**代码块」而不是「长度够不够」——长度比较会被
 * 任何一小段非代码块拉低。
 *
 * ── 2. 取消代码块后文字回不到 markdown 标记 ───────────────────────────────
 *
 * 这一条有**两个**独立的原因，缺一个都修不干净：
 *
 * (a) 进去的时候就丢了。`**加粗**` 在富文本视图里是「粗体」这个**标记**，文字本身
 *     只有 `加粗`。把段落变成代码块时如果只搬文字，`**` 就永远消失了 —— 之后再怎么
 *     取消也变不回来，因为信息已经不在文档里。所以「开」的时候把选区的 **Markdown
 *     源码**写进代码块（`**加粗** 和 \`代码\``）。这也正是代码块该有的语义：它显示
 *     字面文本，而 Markdown 源码就是这段文字的字面形式。
 *
 * (b) 出来的时候又被转义。就算代码块里存着 `**加粗**`，退成段落时序列化器也会给
 *     特殊字符加反斜杠（`\*\*加粗\*\*`），渲染视图里就是几个普通字符。用户的期望是
 *     「转回 markdown 标记的文字」，所以关掉时把块内文字**当 Markdown 再解析一次**。
 *
 * 两条合起来，用户报的那串动作（带标记的文字 → 代码块 → 取消）是**无损**的：
 *
 *     这是 **加粗** 和 `代码` 的一段
 *       → 开：```\n这是 **加粗** 和 `代码` 的一段\n```
 *       → 关：这是 **加粗** 和 `代码` 的一段     ← 粗体与行内代码都回来了
 *
 * 代价是代码里本来就长得像 markdown 的行（`# 注释`）在取消时会被当成标题——这是
 * 用户明确选择的行为（「重新解析成 markdown」）。
 *
 * ── 为什么用原始事务而不是 TipTap 的链式命令 ──────────────────────────────
 *
 * `setNode` 的范围语义在**多块**选区上不可靠：同一个事务里连续 `setBlockType`
 * 会因位置偏移只改到其中一块（实测「两段都选着，只转成一块」）。所以：
 *   - 开：从**后往前**逐块 `setBlockType`（倒序是仓库里既有做法，见 mermaidNormalize），
 *     改过的高位置不会让尚未处理的低位置失效；
 *   - 关：对整段范围做**一次** `replaceWith`，用解析出来的块替换掉。
 *
 * 选区的处理也归这里：事务跑完把光标收进转换后的第一个块。不这么做的话选区会停在
 * 块边界（`15-15` 这种位置）上，下一次切换的判定就落在空处。
 *
 * 内容安全网：解析不出块而原文非空时，退回「每个代码块变成一个普通段落」，宁可保留
 * 字面也不丢字。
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

/**
 * 这次切换是「开」还是「关」，以及选区覆盖了哪些块。
 *
 * 与 TipTap 的 `isNodeActive` 有两处不同，都是为了让「已经全是代码块」这个判断
 * 在真实选区上成立：
 *
 *  1. **末尾空段落不参与**。AllSelection 一定会选中它（文档必须以段落收尾），
 *     而它永远不可能是「用户选的内容」。只含它一个块时不剔除——那次切换本来就该
 *     是「开」。
 *  2. 判据是「覆盖到的块**全是**代码块」，不是「代码块覆盖的长度够不够」。长度
 *     比较会被任何一小段非代码块拉低（尾段落正是如此），于是判定恒为 false。
 */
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

/**
 * 代码块**内容**里出现围栏是致命的。
 *
 * 代码块的围栏序列化是三反引号，所以内容里只要有一行以 ``` 开头（mermaid 节点、
 * 已有代码块就是这样），写出来的 markdown 就变成嵌套围栏，**再解析时第一个内层
 * 围栏就被当成外层结束**，文档越切越乱（实测 mermaid：` ```mermaid ` 套三层）。
 *
 * 所以判定不是「文字里有没有反引号」，而是「有没有一行以围栏开头」——行内的
 * `` `代码` `` 是安全的，不用担心。
 */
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

/**
 * 切换代码块。
 *
 * 空选区（光标停在某处）仍交给 TipTap 自己的 `toggleCodeBlock`：那条路没有问题
 * （没有尾段落干扰），而且会带上当前块的属性。
 */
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
    /**
     * 用 `replaceWith` 整段替换，**不是** `setBlockType`。
     *
     * `setBlockType` 只对「行内有内容的块」（段落、标题）成立。对容器节点会把结构改坏，
     * 实测后果都不是报错而是**静默产出垃圾**：
     *
     *   表格            → 表格还在，但内层被改烂，markdown 变成一长串空格
     *   引用 / 任务列表  → 套一层又一层 `> &gt; &amp;gt;`、`- [ ] - \[ \] - \\\[ \\\]`
     *
     * 换成「把每块序列化成它的 Markdown 源码，再整块换成代码块」就没有这个问题，而且
     * 对**所有**块类型是同一条路径：表格进代码块就是 GFM 表格文本，引用进代码块就是
     * `> …`，关掉时再解析回原样。
     */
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

  /**
   * 选区要**跨住**刚转换的那些块，而不是收成一个光标。
   *
   * 收成光标会让下一次按同一个快捷键走 TipTap 的「光标那一个块」路径，于是
   * Ctrl+A → 切 → 切 的第一下把整篇变成代码块、第二下只把光标所在那一块变回来，
   * 用户看到的是「我明明选中了全部，它却只改了一块」。保住范围，连续按同一组块
   * 就能干净地开关。
   *
   * 用 `near` 而不是 `create`：范围端点常常落在块边界或列表这种没有行内内容的位置，
   * `create` 会直接抛错（"TextSelection endpoint not pointing into a node with inline
   * content"）而把整个切换吞掉。`near` 会自己夹到最近的合法位置。
   */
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
