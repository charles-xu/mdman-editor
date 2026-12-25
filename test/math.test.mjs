/**
 * Math nodes: markdown contract + double-click editing.
 *
 * Two things are measured, both from user reports:
 *   1. `$…$` and `$$…$$` must round-trip byte-identically through the real
 *      editor - the math nodes were rewritten locally to keep KaTeX out of the
 *      entry bundle, so this is the test that the rewrite did not change the
 *      file format.
 *   2. Double-clicking a formula must open an editor for it (the "数学公式编辑"
 *      gap: before this, an existing formula could only be fixed by deleting
 *      and retyping it).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createEditor, insertBlockMath, EXAMPLE_BLOCK_MATH } = await import('../dist/test/realEditor.js');
const { serializeDocument } = await import('../dist/test/roundtripHarness.js');

const editRequests = [];

function open(content) {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = createEditor(element, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
    onMathEdit: (kind, latex, pos) => editRequests.push({ kind, latex, pos }),
  });
  if (content !== undefined) {
    editor.commands.setContent(content, { contentType: 'markdown', emitUpdate: false });
  }
  return editor;
}

test('行内公式 $…$ 往返不变', () => {
  const source = '行内公式 $E = mc^2$ 结束。\n';
  assert.equal(serializeDocument(source).trim(), source.trim());
});

test('公式块 $$…$$ 往返不变（含 align 环境）', () => {
  const source = '$$\n\\begin{align} a &= b \\\\ c &= d \\end{align}\n$$\n';
  assert.equal(serializeDocument(source).trim(), source.trim());
});

test('货币形状的 $100$ 写入后字节不变', () => {
  // The tokenizer treats any `$…$` as math, currency included - that is the
  // upstream behaviour and changing it would surprise anyone whose document
  // already has `$x$` next to a price. What MUST hold is that the file is not
  // rewritten: it becomes an inline math node whose serialization is the same
  // two dollars back.
  const source = '价格是 $100$ 元，不是公式。\n';
  assert.equal(serializeDocument(source).trim(), source.trim());
});

test('双击公式块展开就地源码面板（与 mermaid 同一套手势）', () => {  editRequests.length = 0;
  const editor = open('前文\n\n$$\na = b\n$$\n');
  const dom = editor.view.dom.querySelector('[data-type="block-math"]');
  assert.ok(dom, '公式块没有渲染出节点');
  dom.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  // 块公式不再走浮动提示框——它和 mermaid 一样就地展开源码面板。
  assert.equal(editRequests.length, 0, '块公式不该再请求浮动输入框');
  assert.ok(dom.classList.contains('is-editing'), '双击后应进入编辑态');
  const panel = dom.querySelector('.mle-math-source');
  assert.ok(panel, '必须展开源码面板');
  const input = dom.querySelector('.mle-math-input');
  assert.ok(input, '面板里必须有 LaTeX 输入框');
  assert.equal(input.value, 'a = b', '输入框应预填原 LaTeX');
  assert.ok(dom.querySelector('.mle-source-bar'), '面板要有工具条');
  assert.ok(dom.querySelector('.mle-source-remove'), '面板里要有删除按钮');
});

test('块公式：Esc 收起并写回，面板里改的 LaTeX 落进文档', () => {
  editRequests.length = 0;
  const editor = open('前文\n\n$$\na = b\n$$\n');
  const dom = editor.view.dom.querySelector('[data-type="block-math"]');
  dom.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  const input = dom.querySelector('.mle-math-input');
  input.value = 'a = c';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  // Esc 走真实路径：派发到 contenteditable 根，而不是 NodeView 的 dom。
  editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.ok(!dom.classList.contains('is-editing'), 'Esc 应收起面板');
  assert.equal(editor.getMarkdown().trim(), '前文\n\n$$\na = c\n$$');
});

test('双击行内公式仍走浮动提示框（句子里不该撑开面板）', () => {
  editRequests.length = 0;
  const editor = open('公式 $x^2$ 在此。\n');
  const dom = editor.view.dom.querySelector('[data-type="inline-math"]');
  assert.ok(dom, '行内公式没有渲染出节点');
  dom.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  assert.equal(editRequests.length, 1);
  assert.equal(editRequests[0].kind, 'inline');
  assert.equal(editRequests[0].latex, 'x^2');
});

test('公式面板里回车换行，继承上一行的缩进（与 mermaid 同一口径）', () => {
  // 两个面板共享同一个键（Enter 换行），所以对新行的处理必须一致：`newlineIndentAt`
  // 复制光标所在行的前导空白。LaTeX 的多行环境（`\begin{aligned}`）里靠它省掉每行
  // 都补一遍空格。这里直接派发 keydown 到 textarea —— 焦点在那里时事件 target 就是它。
  //
  // 节点里的 latex 属性是**去掉首尾空白**存下来的（`commit` 里 `input.value.trim()`），
  // 所以第一层缩进得先由 Tab 造出来 —— 这正好也把「Tab 之后回车」这条路径量了。
  const editor = open('前文\n\n$$\na = b\n$$\n');
  const dom = editor.view.dom.querySelector('[data-type="block-math"]');
  dom.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  const input = dom.querySelector('.mle-math-input');
  const key = (k, mods = {}) => input.dispatchEvent(new KeyboardEvent('keydown', {
    key: k, bubbles: true, cancelable: true, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift,
  }));
  assert.equal(input.value, 'a = b', '前置条件：输入框预填原 LaTeX');
  input.setSelectionRange(0, 0);
  key('Tab');
  assert.equal(input.value, '  a = b', '前置条件：Tab 缩进一层（两格）');

  input.setSelectionRange(input.value.length, input.value.length);
  key('Enter');
  assert.equal(input.value, '  a = b\n  ', '新行带着上一行的两格缩进');
  assert.equal(input.selectionStart, input.value.length, '光标落在缩进之后');
});

test('改公式的值后序列化跟着变', () => {
  const editor = open('$$\na = b\n$$\n');
  let pos = -1;
  editor.state.doc.descendants((node, nodePos) => {
    if (node.type.name === 'blockMath') {
      pos = nodePos;
      return false;
    }
    return true;
  });
  assert.ok(pos >= 0, '找不到公式块');
  editor.chain().command(({ tr, state }) => {
    const node = state.doc.nodeAt(pos);
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, latex: 'a = c' });
    return true;
  }).run();
  assert.equal(editor.getMarkdown().trim(), '$$\na = c\n$$');
});

test('公式块渲染时 KaTeX 未就绪也不抛错（先显示源文本）', () => {
  // jsdom 没有 chunk 加载能力，deferredKatex 会停在「显示源文本」这一步；
  // 关键是它不能抛，且节点仍在文档里。
  const editor = open('$$\n\\frac{1}{2}\n$$\n');
  const dom = editor.view.dom.querySelector('[data-type="block-math"]');
  assert.ok(dom, '公式节点必须存在');
  assert.match(dom.textContent ?? '', /frac\{1\}\{2\}/, '未就绪时应显示源文本而不是空白');
});

/**
 * 手敲块公式。用户报「输入公式时，只能输入行公式，不能输入块公式」。
 *
 * 根因有两条，都在输入规则里：
 *   1. 行内规则 `/\$(?!\$)([^$\n]+?)\$(?!\$)/g` 在敲到 `$$a=b$`（第四个 `$`）
 *      时就命中，`$$a=b$$` 于是变成「一个行内公式，两侧各挂一个 `$`」；
 *   2. 块规则要求五个 `$`（`/^\$\$\$([^$]+)\$\$\$$/`，从上游抄来的），而且锚在
 *      段落开头 —— `$$…$$` 和 `$$` + 回车都不匹配。
 *
 * 这一组测试按「敲键盘」驱动：每个字符都走真实的 handleTextInput。
 */
function openForTyping() {
  const editor = open('');
  editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
  editor.commands.focus('start');
  return editor;
}

/** Faithful typing: the rule sees the real selection range, not a caret. */
function typeChars(editor, text) {
  for (const char of text) {
    const { from, to } = editor.state.selection;
    const consumed = editor.view.someProp('handleTextInput', rule =>
      rule(editor.view, from, to, char, () => editor.state.tr.insertText(char, from, to))
    );
    if (!consumed) editor.view.dispatch(editor.state.tr.insertText(char, from, to));
  }
  return editor.getMarkdown();
}

function blockTypes(editor) {
  return (editor.getJSON().content ?? []).map(node => node.type);
}

test('手敲 $$a=b$$ → 块公式（不是行内公式夹两个 $）', () => {
  const editor = openForTyping();
  const markdown = typeChars(editor, '$$a=b$$');
  const types = blockTypes(editor);
  editor.destroy();
  assert.deepEqual(types, ['blockMath', 'paragraph'], `应是块公式，实际 ${JSON.stringify(types)}`);
  assert.equal(markdown.trim(), '$$\na=b\n$$', `序列化应为块公式：${JSON.stringify(markdown)}`);
});

test('手敲 abc $$a=b$$ def → 段落被切开，公式在中间', () => {
  const editor = openForTyping();
  const markdown = typeChars(editor, 'abc $$a=b$$ def');
  // 与「重新打开这个文件」得到的结果完全一致（空格留在前段末尾），
  // 这一条就是防止手敲与解析走出两种形状。
  const reparsed = (() => {
    const other = open(markdown);
    const again = other.getMarkdown();
    other.destroy();
    return again;
  })();
  editor.destroy();
  assert.equal(markdown, reparsed, '手敲结果与重新解析结果必须一致');
  assert.equal(markdown, 'abc \n\n$$\na=b\n$$\n\n def', `实际：${JSON.stringify(markdown)}`);
});

test('敲完块公式后继续打字，公式不能被吃掉', () => {
  // `replaceWith` 会把选区留在新节点上，紧接着的字符就变成「替换所选节点」。
  const editor = openForTyping();
  typeChars(editor, '$$a=b$$');
  typeChars(editor, 'xy');
  const markdown = editor.getMarkdown();
  const types = blockTypes(editor);
  editor.destroy();
  assert.ok(types.includes('blockMath'), `公式被后续输入吃掉了：${JSON.stringify(types)}`);
  assert.match(markdown, /xy/, `后续输入没落到文档里：${JSON.stringify(markdown)}`);
});

test('$$ + 回车 → 空块公式', () => {
  const editor = openForTyping();
  typeChars(editor, '$$');
  const consumed = editor.view.someProp('handleKeyDown', rule =>
    rule(editor.view, new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  );
  const types = blockTypes(editor);
  editor.destroy();
  assert.equal(consumed, true, '回车应被输入规则消费掉');
  assert.ok(types.includes('blockMath'), `$$ + 回车应得到块公式，实际 ${JSON.stringify(types)}`);
});

test('行内公式不受影响：$x$ 仍是行内', () => {
  const editor = openForTyping();
  const markdown = typeChars(editor, '$x$');
  const types = blockTypes(editor);
  editor.destroy();
  assert.deepEqual(types, ['paragraph'], `$x$ 应留在段落里，实际 ${JSON.stringify(types)}`);
  assert.equal(markdown.trim(), '$x$');
});

test('行内公式后面继续打字，公式不被吃掉', () => {
  const editor = openForTyping();
  typeChars(editor, '$x$');
  const markdown = typeChars(editor, 'y');
  editor.destroy();
  assert.equal(markdown.trim(), '$x$y', `实际：${JSON.stringify(markdown)}`);
});

test('标题里的 $$a=b$$ 保持为文本，不吞掉标题级别', () => {
  // 块节点放不进标题里，硬塞会得到「标题没了，公式留下了」这种意外结果。
  const editor = openForTyping();
  const markdown = typeChars(editor, '## $$a=b$$');
  const types = blockTypes(editor);
  editor.destroy();
  assert.equal(types[0], 'heading', `标题级别必须保住，实际 ${JSON.stringify(types)}`);
  assert.match(markdown, /\$\$a=b\$\$/, `公式源码应原样留在标题里：${JSON.stringify(markdown)}`);
});

test('段落中间敲 $$ 再回车不算公式（只有整段是 $$ 才算）', () => {
  const editor = openForTyping();
  typeChars(editor, 'abc $$');
  editor.view.someProp('handleKeyDown', rule =>
    rule(editor.view, new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  );
  const markdown = editor.getMarkdown();
  const types = blockTypes(editor);
  editor.destroy();
  // 回车本身归 TipTap 的 base keymap 管，这里只断言「没被公式规则抢走」：
  // 结果必须是普通段落加一段新文本，而不是公式块。
  assert.ok(!types.includes('blockMath'), `不该产生公式块：${JSON.stringify(types)}`);
  assert.match(markdown, /\$\$/, `$$ 应原样留着：${JSON.stringify(markdown)}`);
});

test('工具栏公式按钮：插入示例 y=sin(x) 后立刻展开源码编辑区', async () => {
  const { editingMathCount } = await import('../dist/test/realEditor.js');
  const editor = open('前文\n');
  editor.commands.focus('end');
  const before = editingMathCount();
  assert.equal(insertBlockMath(editor, EXAMPLE_BLOCK_MATH, true), true);
  assert.match(editor.getMarkdown(), /\$\$\ny = \\sin\(x\)\n\$\$/);
  assert.equal(editingMathCount(), before + 1, '插入后应多展开一个公式源码面板');
  const dom = editor.view.dom.querySelector('[data-type="block-math"]');
  assert.ok(dom.classList.contains('is-editing'), '公式节点应处于编辑态');
  const input = dom.querySelector('.mle-math-input');
  assert.ok(input, '应展开 LaTeX 输入框');
  assert.equal(input.value, EXAMPLE_BLOCK_MATH, '输入框预填示例公式');
  editor.destroy();
});