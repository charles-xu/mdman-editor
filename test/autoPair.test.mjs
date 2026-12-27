/**
 * 自动配对（Auto Pair）：括号与引号的键入行为。
 *
 * 只测「键入过程」：配对字符是真实文档内容，走普通事务与撤销；不配对 Markdown
 * 语法字符（* ` ~），以免和输入规则打架；全角中文括号与引号同样配对。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createEditor } = await import('../dist/test/realEditor.js');

function open(enabled = true) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  let on = enabled;
  const editor = createEditor(el, {
    mermaidTheme: 'default',
    mermaidLook: 'classic',
    autoPairEnabled: () => on,
  }, { onDocumentChanged: () => {}, onLinkClick: () => {} });
  editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
  editor.commands.focus('start');
  return { editor, setEnabled: value => { on = value; } };
}

function type(editor, text) {
  for (const char of text) {
    const { from, to } = editor.state.selection;
    const consumed = editor.view.someProp('handleTextInput', f =>
      f(editor.view, from, to, char, () => editor.state.tr.insertText(char, from, to))
    );
    if (!consumed) editor.view.dispatch(editor.state.tr.insertText(char, from, to));
  }
}

function pressBackspace(editor) {
  // jsdom 不会执行浏览器默认的退格删除，所以直接调自动配对插件的按键处理器：
  // 返回 true 表示它接管了这次退格（整对删除），false 表示交回默认行为。
  const plugin = editor.state.plugins.find(p => p.key.startsWith('autoPair'));
  assert.ok(plugin, '应注册 autoPair 插件');
  return plugin.props.handleKeyDown(editor.view, { key: 'Backspace' }) === true;
}

test('输入左括号自动补右括号，光标停在中间', () => {
  for (const [openChar, closeChar] of [['(', ')'], ['[', ']'], ['{', '}']]) {
    const { editor } = open();
    type(editor, openChar);
    assert.equal(editor.state.doc.textContent, openChar + closeChar, `${openChar} 应自动配对`);
    assert.equal(editor.state.selection.from, editor.state.selection.to, '光标应在中间（空选区）');
    assert.equal(editor.state.selection.from, 2, '光标应落在两个字符之间');
    editor.destroy();
  }
});

test('引号自动配对，再敲右引号跳过而不是补第二个', () => {
  const { editor } = open();
  type(editor, '"hi"');
  assert.equal(editor.state.doc.textContent, '"hi"');
  assert.equal(editor.state.selection.from, 5, '光标应跳过自动补的右引号');
  editor.destroy();
});

test('括号闭合时跳过自动补的右半边', () => {
  const { editor } = open();
  type(editor, '(a)');
  assert.equal(editor.state.doc.textContent, '(a)');
  assert.equal(editor.state.selection.from, 4, '光标应在右括号之后');
  editor.destroy();
});

test('选中文字后输入配对符，包裹选区并保持选中', () => {
  const { editor } = open();
  editor.commands.setContent('word', { contentType: 'markdown', emitUpdate: false });
  editor.commands.setTextSelection({ from: 1, to: 5 });
  type(editor, '"');
  assert.equal(editor.state.doc.textContent, '"word"');
  const { from, to } = editor.state.selection;
  assert.equal(editor.state.doc.textBetween(from, to), 'word', '包裹后原选区应仍被选中');
  editor.destroy();
});

test('空配对中间按退格，左右一起删', () => {
  const { editor } = open();
  type(editor, '(');
  assert.equal(editor.state.doc.textContent, '()');
  const consumed = pressBackspace(editor);
  assert.equal(consumed, true, '退格应由自动配对处理');
  assert.equal(editor.state.doc.textContent, '', '空配对应被整对删除');
  editor.destroy();
});

test('不在空配对中间时退格不接管，交回默认删除', () => {
  const { editor } = open();
  type(editor, '(a)');
  // 光标在右括号之后：不是空配对中间，不应整对删除
  const consumed = pressBackspace(editor);
  assert.equal(consumed, false, '不应拦截这次退格');
  assert.equal(editor.state.doc.textContent, '(a)', '文档不应被自动配对改动');
  editor.destroy();
});

test("撇号不配对：don't 不会变成 don''t", () => {
  const { editor } = open();
  type(editor, "don't");
  assert.equal(editor.state.doc.textContent, "don't");
  editor.destroy();
});

test('反斜杠后的括号不配对（转义）', () => {
  const { editor } = open();
  type(editor, '\\(');
  assert.equal(editor.state.doc.textContent, '\\(');
  editor.destroy();
});

test('关闭 mdman.autoPair 后只输入原字符', () => {
  const { editor } = open(false);
  type(editor, '("a');
  assert.equal(editor.state.doc.textContent, '("a');
  editor.destroy();
});

test('设置实时切换：开着配、关掉后不再配', () => {
  const { editor, setEnabled } = open(false);
  type(editor, '(');
  assert.equal(editor.state.doc.textContent, '(');
  setEnabled(true);
  type(editor, '[');
  assert.equal(editor.state.doc.textContent, '([]');
  editor.destroy();
});

test('不干预 Markdown 语法字符的输入规则（**粗** 仍变成粗体）', () => {
  const { editor } = open();
  type(editor, '**粗**');
  assert.equal(editor.getMarkdown().trim(), '**粗**');
  const json = JSON.stringify(editor.getJSON());
  assert.ok(json.includes('"type":"bold"'), `应为粗体 mark：${json}`);
  editor.destroy();
});

test('全角中文括号与引号自动配对', () => {
  for (const [openChar, closeChar] of [['（', '）'], ['【', '】'], ['《', '》'], ['「', '」'], ['“', '”']]) {
    const { editor } = open();
    type(editor, openChar);
    assert.equal(editor.state.doc.textContent, openChar + closeChar, `${openChar} 应自动配对`);
    assert.equal(editor.state.selection.from, 2, `${openChar} 后光标应在中间`);
    editor.destroy();
  }
});

test('全角配对闭合时跳过，空配对退格整对删', () => {
  const { editor } = open();
  type(editor, '（甲）');
  assert.equal(editor.state.doc.textContent, '（甲）');
  assert.equal(editor.state.selection.from, 4, '光标应跳过全角右括号');

  const empty = open();
  type(empty.editor, '“');
  assert.equal(empty.editor.state.doc.textContent, '“”');
  assert.equal(pressBackspace(empty.editor), true, '退格应由自动配对处理');
  assert.equal(empty.editor.state.doc.textContent, '', '空全角配对应被整对删除');
  empty.editor.destroy();
  editor.destroy();
});

test('右半边已在光标后就只输入左半边，不重复补全', () => {
  const { editor } = open();
  editor.commands.setContent('）', { contentType: 'markdown', emitUpdate: false });
  editor.commands.focus('start');
  type(editor, '（');
  assert.equal(editor.state.doc.textContent, '（）', '已有右括号时不应再补一个');
  editor.destroy();
});

test('敲 [toc] 整段变成目录节点，不会被转义', () => {
  const { editor } = open();
  type(editor, '[toc]');
  assert.ok(JSON.stringify(editor.getJSON()).includes('"type":"toc"'), '应转换为 toc 节点');
  assert.equal(editor.getMarkdown().trim(), '[toc]', '目录标记应原样输出');
  editor.destroy();
});

test('关闭自动配对时敲 [toc] 同样变成目录节点', () => {
  const { editor } = open(false);
  type(editor, '[toc]');
  assert.ok(JSON.stringify(editor.getJSON()).includes('"type":"toc"'), '应转换为 toc 节点');
  assert.equal(editor.getMarkdown().trim(), '[toc]', '目录标记应原样输出');
  editor.destroy();
});

test('图片语法：自动配对不抢走输入规则的右括号', () => {
  const image = open();
  type(image.editor, '![图](a.png)');
  const imageJson = JSON.stringify(image.editor.getJSON());
  assert.ok(imageJson.includes('"type":"image"'), `应转换为图片节点：${imageJson}`);
  assert.equal(image.editor.getMarkdown().trim(), '![图](a.png)', '不应残留多余的右括号');
  image.editor.destroy();

  const link = open();
  type(link.editor, '[文字](https://example.com)');
  assert.equal(link.editor.state.doc.textContent, '[文字](https://example.com)', '不应残留多余的右括号');
  link.editor.destroy();
});

function compose(editor, text, caretBack = 0) {
  editor.view.dom.dispatchEvent(new dom.window.Event('compositionstart', { bubbles: true }));
  const pos = editor.state.selection.from;
  editor.view.dispatch(editor.state.tr.insertText(text, pos));
  if (caretBack > 0) {
    editor.commands.setTextSelection(pos + text.length - caretBack);
  }
  editor.view.dom.dispatchEvent(new dom.window.Event('compositionend', { bubbles: true }));
}

test('输入法组合提交全角括号时也自动配对', async () => {
  const { editor } = open();
  compose(editor, '（');
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(editor.state.doc.textContent, '（）', '组合提交的左括号应补右括号');
  assert.equal(editor.state.selection.from, 2, '光标应停在中间');

  compose(editor, '）');
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(editor.state.doc.textContent, '（）', '组合提交的右括号应跳过而不是补第二个');
  assert.equal(editor.state.selection.from, 3, '光标应跳过右括号');
  editor.destroy();
});

test('输入法组合提交的全角引号与已有右半边不重复补', async () => {
  const { editor } = open();
  compose(editor, '“');
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(editor.state.doc.textContent, '“”');

  const paired = open();
  compose(paired.editor, '（）', 1);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(paired.editor.state.doc.textContent, '（）', '输入法已补全时不应再补一个');
  assert.equal(paired.editor.state.selection.from, 2, '光标应保留在中间');
  paired.editor.destroy();
  editor.destroy();
});

test('目录块不显示 [toc] 标记，标题行右侧有删除按钮', () => {
  const { editor } = open();
  editor.commands.setContent('# 标题\n\n[toc]\n', { contentType: 'markdown', emitUpdate: false });
  const toc = editor.view.dom.querySelector('.mle-toc');
  assert.ok(toc, '应渲染目录块');
  assert.equal(toc.querySelector('.mle-toc-marker'), null, '不应渲染 [toc] 标记行');
  assert.ok(!toc.textContent.includes('[toc]'), `目录块不应包含 [toc]：${toc.textContent}`);
  const del = toc.querySelector('.mle-toc-delete');
  assert.ok(del, '标题行应有删除按钮');
  assert.equal(del.textContent, '删除');
  del.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(editor.getMarkdown().trim(), '# 标题', '点击删除后目录标记应被移除');
  editor.destroy();
});

test('标题变化时目录列表实时更新', () => {
  const { editor } = open();
  editor.commands.setContent('# 标题\n\n[toc]\n', { contentType: 'markdown', emitUpdate: false });
  const listText = () => editor.view.dom.querySelector('.mle-toc-list')?.textContent ?? '';
  assert.match(listText(), /标题/);

  editor.view.dispatch(editor.state.tr.insertText('新', 1));
  assert.match(listText(), /新标题/, '修改标题后目录应同步刷新');

  const heading = editor.schema.nodes.heading.create({ level: 2 }, editor.schema.text('第二章'));
  editor.view.dispatch(editor.state.tr.insert(editor.state.doc.content.size, heading));
  assert.match(listText(), /第二章/, '新增标题后目录应出现新条目');
  editor.destroy();
});

test('只读守卫拒绝一切文档修改事务，外部替换仍放行', async () => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  let readOnly = false;
  const editor = createEditor(el, {
    mermaidTheme: 'default',
    mermaidLook: 'classic',
    readOnlyEnabled: () => readOnly,
  }, { onDocumentChanged: () => {}, onLinkClick: () => {} });
  editor.commands.setContent('- 项目\n\n1. 第一项\n', { contentType: 'markdown', emitUpdate: false });
  readOnly = true;
  editor.commands.toggleBulletList();
  editor.commands.toggleOrderedList();
  assert.match(editor.getMarkdown(), /^- 项目/m, '只读时无序列表不应被修改');
  assert.match(editor.getMarkdown(), /^1\. 第一项/m, '只读时有序列表不应被修改');
  const external = editor.state.tr.replaceWith(0, editor.state.doc.content.size, editor.schema.nodes.paragraph.create(null, editor.schema.text('外部内容')));
  external.setMeta('uiEvent', 'external-content');
  editor.view.dispatch(external);
  assert.equal(editor.getMarkdown().trim(), '外部内容', '外部内容替换应放行');
  editor.destroy();
});
