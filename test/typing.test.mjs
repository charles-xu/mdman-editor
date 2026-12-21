import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createEditor } = await import('../dist/test/realEditor.js');

function open() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
}

/**
 * Faithful typing simulation.
 *
 * `document.execCommand('insertText')` is NOT faithful: it mutates the DOM
 * itself, so PM's handleTextInput and its DOM observer race and characters look
 * lost. ProseMirror's real pipeline asks `handleTextInput(view, from, to, text,
 * deflt)` first; when a plugin returns true the character is consumed by the
 * rule's own transaction, otherwise the default insertion runs. This mirrors
 * that per character.
 */
function type(editor, text) {
  for (const char of text) {
    const pos = editor.state.selection.from;
    const consumed = editor.view.someProp('handleTextInput', f =>
      f(editor.view, pos, pos, char, () => editor.state.tr.insertText(char))
    );
    if (!consumed) editor.view.dispatch(editor.state.tr.insertText(char));
  }
  return editor.getMarkdown();
}

function blocks(editor) {
  return (editor.getJSON().content ?? []).map(node => node.type ?? '?');
}

const CASES = [
  ['# 标题', ['heading'], '# 标题'],
  ['> 引用', ['blockquote'], '> 引用'],
  ['- 项目', ['bulletList'], '- 项目'],
  ['1. 第一项', ['orderedList'], '1. 第一项'],
  ['- [ ] 待办', ['taskList'], '- [ ] 待办'],
  ['- [x] 已完成', ['taskList'], '- [x] 已完成'],
  ['---', ['horizontalRule'], '---'],
];

for (const [input, expectedBlocks, expectedMarkdown] of CASES) {
  test(`输入即转换：${JSON.stringify(input)}`, () => {
    const editor = open();
    editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
    editor.commands.focus('start');
    const markdown = type(editor, input).trim();
    const found = blocks(editor);
    editor.destroy();

    for (const block of expectedBlocks) {
      assert.ok(found.includes(block), `块应为 ${expectedBlocks}，实际 ${JSON.stringify(found)}`);
    }
    assert.equal(markdown, expectedMarkdown, '序列化必须与 Typora 写法一致');
  });
}

test('行内标记输入即生效（序列化不得出现转义）', () => {
  for (const [input, expected] of [
    ['**粗**', '**粗**'],
    ['*斜*', '*斜*'],
    ['`码`', '`码`'],
    ['~~删~~', '~~删~~'],
  ]) {
    const editor = open();
    editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
    editor.commands.focus('start');
    const markdown = type(editor, input);
    editor.destroy();
    assert.ok(!markdown.includes('\\'), `${input} 被转义了: ${markdown}`);
    assert.equal(markdown.trim(), expected);
  }
});

test('任务列表的勾选状态要保住', () => {
  const editor = open();
  editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
  editor.commands.focus('start');
  type(editor, '- [x] 已完成');
  const json = editor.getJSON();
  editor.destroy();
  const item = json.content.find(node => node.type === 'taskList')?.content?.[0];
  assert.equal(item?.attrs?.checked, true, JSON.stringify(item));
});

/**
 * 回归：手敲围栏必须得到 mermaid 节点，而不是 codeBlock。
 *
 * 用户报的“```mermaid 转成了输入框但不渲染”就是这个：TipTap 的 CodeBlock 输入
 * 规则先生成 codeBlock{language:"mermaid"}，那是个纯高亮代码框，没有预览逻辑。
 */
for (const language of ['mermaid', 'flowchart']) {
  test(`手敲 \`\`\`${language} + 回车 → mermaid 节点`, () => {
    const editor = open();
    editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
    editor.commands.focus('start');
    type(editor, '```' + language + '\n');
    const found = blocks(editor);
    const json = JSON.stringify(editor.getJSON());
    editor.destroy();
    assert.ok(found.includes('mermaid'), `应生成 mermaid 节点，实际块：${JSON.stringify(found)}\n${json}`);
    assert.ok(!found.includes('codeBlock'), `不应停在 codeBlock：${JSON.stringify(found)}`);
  });
}

test('非图语言仍然是代码块（不能误转）', () => {
  for (const language of ['js', 'json', 'bash']) {
    const editor = open();
    editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
    editor.commands.focus('start');
    type(editor, '```' + language + '\n');
    const found = blocks(editor);
    editor.destroy();
    assert.ok(found.includes('codeBlock'), `${language} 应保留为 codeBlock：${JSON.stringify(found)}`);
    assert.ok(!found.includes('mermaid'), `${language} 不该被误转成 mermaid`);
  }
});

test('打开已有文件时，列表内缩进的围栏也要变成图', () => {
  const editor = open();
  editor.commands.setContent(
    '- 项目\n\n  ```mermaid\n  graph LR\n    A --> B\n  ```\n',
    { contentType: 'markdown', emitUpdate: false }
  );
  const json = JSON.stringify(editor.getJSON());
  editor.destroy();
  assert.ok(json.includes('"mermaid"'), `缩进围栏没变成图：${json}`);
});
