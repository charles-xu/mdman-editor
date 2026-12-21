import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createEditor } = await import('../dist/test/realEditor.js');

const TABLE = '| 术语 | 定义 |\n|------|------|\n| API | 应用程序接口 |\n';

function openTable(markdown = TABLE) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
  editor.commands.setContent(markdown, { contentType: 'markdown', emitUpdate: false });
  return editor;
}

/**
 * Position just inside cell (row, col) of the first table.
 * doc content starts at 1, so the table's content starts at 2.
 */
function cellPos(editor, row, col) {
  const table = editor.state.doc.firstChild;
  const tableContentStart = 2;
  let rowOffset = 0;
  table.forEach((_row, offset, index) => {
    if (index === row) rowOffset = offset;
  });
  const rowNode = table.child(row);
  let cellOffset = 0;
  rowNode.forEach((_cell, offset, index) => {
    if (index === col) cellOffset = offset;
  });
  return tableContentStart + rowOffset + 1 + cellOffset + 1;
}

function pressTab(editor) {
  const event = new dom.window.KeyboardEvent('keydown', {
    key: 'Tab', code: 'Tab', bubbles: true, cancelable: true,
  });
  editor.view.dom.dispatchEvent(event);
  return { prevented: event.defaultPrevented, markdown: editor.getMarkdown() };
}

const rowsOf = markdown => markdown.split('\n').filter(line => line.trim().startsWith('|')).length;

test('表格中间单元格 Tab 只移动光标，不加行', () => {
  const editor = openTable();
  editor.commands.setTextSelection(cellPos(editor, 1, 0) + 1);
  const before = rowsOf(editor.getMarkdown());
  const { prevented, markdown } = pressTab(editor);
  editor.destroy();
  assert.equal(prevented, true, 'Tab 应被表格接管');
  assert.equal(rowsOf(markdown), before, `Tab 不该加行:\n${markdown}`);
});

test('最后一个单元格 Tab 自动加一行（Typora 行为）', () => {
  const editor = openTable();
  editor.commands.setTextSelection(cellPos(editor, 1, 1) + 1);
  const before = rowsOf(editor.getMarkdown());
  const { prevented, markdown } = pressTab(editor);
  editor.destroy();
  assert.equal(prevented, true, 'Tab 必须被消费，否则光标跳出表格');
  assert.equal(rowsOf(markdown), before + 1, `应多一行:\n${markdown}`);
});

test('加行后光标落在新行第一格', () => {
  const editor = openTable();
  editor.commands.setTextSelection(cellPos(editor, 1, 1) + 1);
  pressTab(editor);

  const { $from } = editor.state.selection;
  // 光标在单元格里的段落中：depth 依次是 doc > table > row > cell > paragraph
  const chain = [];
  for (let depth = 1; depth <= $from.depth; depth += 1) {
    chain.push($from.node(depth).type.name);
  }
  assert.deepEqual(chain.slice(0, 3), ['table', 'tableRow', 'tableCell'], `光标位置链: ${chain.join(' > ')}`);

  const table = $from.node(1);
  const rowNode = $from.node(2);
  const cellNode = $from.node(3);

  let rowIndex = -1;
  table.forEach((row, offset, index) => {
    if (row === rowNode) rowIndex = index;
  });
  let colIndex = -1;
  rowNode.forEach((cell, offset, index) => {
    if (cell === cellNode) colIndex = index;
  });

  assert.equal(rowIndex, 2, '应在新加的第 3 行（表头 + 原数据行之后）');
  assert.equal(colIndex, 0, '应在新行第一格');
  editor.destroy();
});
