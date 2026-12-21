/**
 * 自动配对（Auto Pair）：括号与引号的键入行为。
 *
 * 只测「键入过程」：配对字符是真实文档内容，走普通事务与撤销；不配对 Markdown
 * 语法字符（* ` ~），以免和输入规则打架；全角中文括号交给输入法。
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
