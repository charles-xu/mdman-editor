/**
 * 右键「复制为 ▸ Markdown」：按选区取 Markdown 片段，不取整篇文档。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openTestEditor } from './fixtures/editor.mjs';
const { markdownForSelection } = await import('../dist/test/realEditor.js');

const open = markdown => openTestEditor(markdown);

test('整段选区：保留加粗与行内代码的 Markdown', () => {
  const editor = open('前一段 **加粗** 和后段。\n\n第二段有 `代码`。\n');
  editor.commands.setTextSelection({ from: 1, to: editor.state.doc.firstChild.nodeSize - 1 });
  assert.equal(markdownForSelection(editor), '前一段 **加粗** 和后段。');
  editor.destroy();
});

test('跨多段选区：段落之间保留空行，列表保留标记', () => {
  const editor = open('甲段。\n\n乙段 **粗体**。\n\n- 项一\n- 项二\n');
  editor.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size - 1 });
  assert.equal(markdownForSelection(editor), '甲段。\n\n乙段 **粗体**。\n\n- 项一\n- 项二');
  editor.destroy();
});

test('块内部分选区：仍按行内标记序列化', () => {
  const editor = open('前一段 **加粗** 和后段。\n');
  let from = -1;
  let to = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.isText && node.text === '加粗') {
      from = pos;
      to = pos + node.nodeSize;
    }
  });
  editor.commands.setTextSelection({ from, to: to - 1 });
  assert.equal(markdownForSelection(editor), '**加**');
  editor.destroy();
});

test('空选区返回空串', () => {
  const editor = open('正文。\n');
  editor.commands.setTextSelection(1);
  assert.equal(markdownForSelection(editor), '');
  editor.destroy();
});
