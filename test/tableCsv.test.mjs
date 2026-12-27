import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

installDom();

const { createEditor } = await import('../dist/test/realEditor.js');
const { tableNodeToCsv, tableCsvUnderCaret } = await import('../dist/test/tableCsv.js');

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

test('表格转 CSV：逗号、引号与换行按 CSV 规则转义', () => {
  const editor = open('| 字段 | 说明 |\n| --- | --- |\n| id | 主键, 自增 |\n| note | 含 "引号" |\n');
  let table = null;
  editor.state.doc.descendants(node => {
    if (!table && node.type.name === 'table') table = node;
    return true;
  });
  assert.ok(table);
  assert.equal(tableNodeToCsv(table), '字段,说明\nid,"主键, 自增"\nnote,"含 ""引号"""');
  editor.destroy();
});

test('光标在表格内时可取到当前表格 CSV', () => {
  const editor = open('段落\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n');
  let target = -1;
  editor.state.doc.descendants((node, pos) => {
    if (target < 0 && node.isText && node.text === '1') target = pos + 1;
    return true;
  });
  editor.commands.setTextSelection(target);
  assert.equal(tableCsvUnderCaret(editor), 'a,b\n1,2');
  editor.destroy();
});
