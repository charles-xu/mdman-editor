/**
 * Inline images in paragraphs: the regression that made the real editor drop
 * typing and throw `Invalid content for node paragraph` /
 * `Called contentMatchAt on a node with invalid content` on Word-imported
 * documents.
 *
 * Markdown has no block-image concept: `![alt](src)` is inline syntax, and Word
 * imports routinely leave images inside a paragraph (a logo beside the title
 * text in a blockquote, or an image in a table cell). TipTap's stock Image node
 * is a block node, so parsing such a paragraph builds an invalid document (a
 * block node inside `inline*`), and the next keystroke or Enter throws in
 * ProseMirror's transform; the edit is silently dropped.
 *
 * These tests pin the model: images parse as inline nodes; a paragraph holding
 * only an image stays a paragraph (upstream Paragraph unwrapped it into a bare
 * block image, which is invalid inside a blockquote / listItem); and the
 * document stays editable, surviving split and typing at every offset.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

installDom();

const { createEditor } = await import('../dist/test/realEditor.js');

function open(markdown) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
  editor.commands.setContent(markdown, { contentType: 'markdown', emitUpdate: false });
  return editor;
}

function assertValid(editor, label) {
  let error = null;
  try {
    editor.state.doc.check();
  } catch (e) {
    error = e;
  }
  assert.equal(error, null, `${label}：文档结构非法 → ${error && error.message}`);
}

const CASES = [
  ['行内图片', '文字 ![图](a.png) 后续文字\n'],
  ['引用里的图片（图+粗体）', '> ![a](x.png)![b](y.png)**bold**\n'],
  ['引用里只有图片', '> ![a](x.png)\n'],
  ['列表项里只有图片', '- ![a](x.png)\n'],
  ['列表项里后续段落的图片', '- item\n\n  ![a](x.png)\n'],
  ['独立成段', '![a](x.png)\n'],
  ['段落里有图有字', 'text ![a](x.png) more\n'],
  ['表格单元格里的图', '| a | b |\n|---|---|\n| ![i](x.png) | b |\n'],
  ['标题里的图', '## h ![a](x.png)\n'],
];

for (const [name, markdown] of CASES) {
  test(`合法结构：${name}`, () => {
    const editor = open(markdown);
    assertValid(editor, name);
    editor.destroy();
  });
}

test('引用里的图片可以编辑：每个偏移输入、分成两块都不抛', () => {
  // 生产路径的 Enter 走 splitBlock 命令（会处理边界包装），不是裸 tr.split。
  for (const markdown of ['> ![a](x.png)![b](y.png)**bold**\n', '文字 ![图](a.png) 后续文字\n', '> ![a](x.png)\n']) {
    const editor = open(markdown);
    const para = markdown.startsWith('> ')
      ? editor.state.doc.child(0).child(0)
      : editor.state.doc.child(0);
    const paraStart = markdown.startsWith('> ') ? 2 : 1;
    for (let offset = 0; offset <= para.content.size; offset += 1) {
      const pos = paraStart + offset;
      // 边界位置（块开头/结尾）不是 inline content，setTextSelection 会警告；
      // 只测在段落内容上的插入与拆分。
      if (!editor.state.doc.resolve(pos).parent.inlineContent) continue;
      editor.commands.setTextSelection(pos);
      editor.view.dispatch(editor.state.tr.insertText('x', pos));
      editor.view.dispatch(editor.state.tr.delete(pos, pos + 1));
    }
    for (let offset = 0; offset <= para.content.size; offset += 1) {
      const pos = paraStart + offset;
      if (!editor.state.doc.resolve(pos).parent.inlineContent) continue;
      editor.commands.setTextSelection(pos);
      editor.commands.splitBlock();
    }
    assertValid(editor, markdown);
    editor.destroy();
  }
});

test('空段落 &nbsp; 的处理保留', () => {
  const editor = open('a\n\n&nbsp;\n\nb\n');
  assertValid(editor, '&nbsp;');
  const text = editor.state.doc.textContent;
  assert.ok(text.includes('a') && text.includes('b'));
  editor.destroy();
});

test('图片目标带空格/括号：尖括号写法能解析，写回仍是尖括号语法', async () => {
  const { marked } = await import('marked');
  for (const markdown of [
    '![图4-1 总体架构](<assets/a b/fig-04-1.png>)\n',
    '![图](<assets/公司 规范/fig-01.png>)![第二张](<assets/公司 规范/fig-02.png>)\n',
    '文字 ![图](<assets/a (b)/fig.png>) 后续\n',
  ]) {
    const editor = open(markdown);
    let images = 0;
    editor.state.doc.descendants(node => { if (node.type.name === 'image') images += 1; });
    assert.ok(images > 0, `带空格的图片没解析成 image 节点：${markdown}`);
    const out = editor.getMarkdown();
    assert.ok(marked.lexer(out).some(t => t.tokens?.some(x => x.type === 'image')), `写回后不再是图片语法：${out}`);
    assert.ok(out.includes('(<assets/'), `写回必须用尖括号包裹含空格的路径：${out}`);
    editor.destroy();
  }
  // 无空格/括号的路径保持原样，不额外加尖括号
  const plain = open('![a](assets/fig-01.png)\n');
  assert.equal(plain.getMarkdown().trim(), '![a](assets/fig-01.png)');
  plain.destroy();
});
