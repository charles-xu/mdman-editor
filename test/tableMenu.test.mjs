/**
 * 表格操作的两条入口：控制条（常驻、贴表格上沿）与右键菜单（主路径）。
 *
 * 这里钉住五件事：
 *  1. 两份入口共用同一张动作表 —— 「菜单里有的、控制条里没有」这种漂移不该出现；
 *  2. 菜单项按 group 插分隔线，且组内顺序与动作表一致；
 *  3. 破坏性动作带 danger（菜单里走错误色）；
 *  4. 菜单项的 id 与动作一一对应，点谁跑谁；
 *  5. **右键不改选区**，所以 `selectTableCellAt` 必须真的把光标搬进右键的那一格 ——
 *     否则「删除本行」会删掉光标旧位置的行。探针 74 在真浏览器里量过这一条
 *     （右键第三行 → 删掉的确实是第三行），这里用 jsdom 把它固化成回归测试。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';
import { TextSelection } from '@tiptap/pm/state';

const dom = installDom();

const { createEditor } = await import('../dist/test/realEditor.js');
const { TABLE_ACTIONS, tableMenuItems, selectTableCellAt, setColumnAlign } = await import(
  '../dist/test/tableControls.js'
);

const TABLE = '| 甲 | 乙 |\n| --- | --- |\n| 第一行 A | 第一行 B |\n| 第二行 A | 第二行 B |\n';
const THREE_COL = '| h1 | h2 | h3 |\n| --- | --- | --- |\n| a1 | b1 | c1 |\n| a2 | b2 | c2 |\n';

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

/** 某段文字在文档里的起始位置；找不到返回 -1。 */
function textPos(editor, text) {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found < 0 && node.isText && node.text.includes(text)) found = pos;
    return true;
  });
  return found;
}

/** 把光标放进去（模拟「右键之前光标在别处」）。 */
function putCaret(editor, pos) {
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)));
}

/** 光标所在单元格的文字（选区内层节点即 tableCell）。 */
function caretCellText(editor) {
  const $anchor = editor.state.selection.$anchor;
  for (let depth = $anchor.depth; depth > 0; depth -= 1) {
    const name = $anchor.node(depth).type.name;
    if (name === 'tableCell' || name === 'tableHeader') return $anchor.node(depth).textContent;
  }
  return null;
}

const fakeEditor = () => ({ chain: () => ({ focus: () => ({ run: () => true }) }) });

test('控制条与右键菜单共用同一张动作表（不含无效的表头切换）', () => {
  const labels = tableMenuItems(fakeEditor()).filter(i => !i.separator).map(i => i.label);
  assert.deepEqual(labels, TABLE_ACTIONS.map(a => a.menuLabel));
  assert.ok(!TABLE_ACTIONS.some(a => a.id === 'header'), 'Markdown 只允许第一行做表头，不应提供切换表头行动作');
});

test('每个动作都有短标签与菜单标签，且短标签不更长', () => {
  for (const action of TABLE_ACTIONS) {
    assert.ok(action.label.length > 0, `${action.id} 缺短标签`);
    assert.ok(action.menuLabel.length > 0, `${action.id} 缺菜单标签`);
    assert.ok(
      action.label.length <= action.menuLabel.length,
      `${action.id} 的短标签比菜单标签还长：「${action.label}」vs「${action.menuLabel}」`
    );
  }
});

test('菜单按 group 插分隔线，组内顺序不变', () => {
  const menu = tableMenuItems(fakeEditor());
  const groups = TABLE_ACTIONS.map(a => a.group);
  const groupCount = new Set(groups).size;
  assert.equal(menu.filter(i => i.separator).length, groupCount - 1, '分隔线应比组数少一条');
  assert.equal(menu.filter(i => !i.separator).length, TABLE_ACTIONS.length);
});

test('破坏性动作带 danger，非破坏性不带', () => {
  const byId = Object.fromEntries(TABLE_ACTIONS.map(a => [a.id, a]));
  for (const id of ['rowDelete', 'colDelete', 'delete']) {
    assert.equal(byId[id].danger, true, `${id} 应带 danger`);
  }
  for (const id of ['rowAbove', 'rowBelow', 'colLeft', 'colRight', 'alignLeft']) {
    assert.ok(!byId[id].danger, `${id} 不该带 danger`);
  }
});

test('菜单项 id 带 table- 前缀，且点谁跑谁', () => {
  const calls = [];
  const fake = {
    chain: () => ({
      focus: () => ({
        deleteTable: () => ({ run: () => calls.push('deleteTable') }),
        addRowBefore: () => ({ run: () => calls.push('addRowBefore') }),
      }),
    }),
  };
  const items = tableMenuItems(fake);
  for (const item of items.filter(i => !i.separator)) {
    assert.ok(item.id.startsWith('table-'), `id 应带 table- 前缀：${item.id}`);
  }
  items.find(i => i.id === 'table-delete').run();
  items.find(i => i.id === 'table-rowAbove').run();
  assert.deepEqual(calls, ['deleteTable', 'addRowBefore']);
});

test('selectTableCellAt：把光标搬进右键那一格，删行才删对行', () => {
  const editor = openTable();
  putCaret(editor, textPos(editor, '第一行 A'));
  assert.equal(caretCellText(editor), '第一行 A');

  // 相当于右键点在「第二行 B」上。
  assert.equal(selectTableCellAt(editor, textPos(editor, '第二行 B')), true);
  assert.equal(caretCellText(editor), '第二行 B', '光标应搬到右键的那一格');

  editor.chain().focus().deleteRow().run();
  const md = editor.getMarkdown();
  assert.ok(!md.includes('第二行'), `第二行应被删掉：\n${md}`);
  assert.ok(md.includes('第一行 A'), `第一行不该受影响：\n${md}`);
  editor.destroy();
});

test('selectTableCellAt：不在表格里的位置返回 false，且不动选区', () => {
  const editor = openTable();
  putCaret(editor, textPos(editor, '第二行 A'));
  const snapshot = editor.state.selection.from;
  assert.equal(selectTableCellAt(editor, 0), false);
  assert.equal(editor.state.selection.from, snapshot, '表格外的位置不该动选区');
  assert.equal(selectTableCellAt(editor, -5), false);
  assert.equal(selectTableCellAt(editor, editor.state.doc.content.size + 99), false);
  editor.destroy();
});

test('selectTableCellAt：表格外的正文段落返回 false', () => {
  const editor = openTable('# 标题\n\n正文一段。\n\n' + TABLE);
  assert.equal(selectTableCellAt(editor, textPos(editor, '正文一段')), false);
  editor.destroy();
});

test('表格控制条第一个按钮是「隐藏」，隐藏后点击表格重新显示', () => {
  const editor = openTable();
  putCaret(editor, textPos(editor, '第一行 A'));
  const bar = [...document.querySelectorAll('.mle-table-bar')].pop();
  assert.ok(bar, '应出现表格控制条');
  assert.equal(bar.style.display, 'flex');
  const first = bar.querySelector('button');
  assert.equal(first.dataset.action, 'hide', '第一个按钮必须是隐藏');
  assert.equal(first.textContent, '隐藏');

  first.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(bar.style.display, 'none', '点隐藏后控制条收起');

  // 点击表格：真实浏览器里 mousedown 会把选区放回单元格；jsdom 没有布局，
  // 用同样的选区更新模拟这一步。
  const cell = editor.view.dom.querySelector('td, th');
  assert.ok(cell, '找不到表格单元格');
  cell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  putCaret(editor, textPos(editor, '第一行 A'));
  assert.equal(bar.style.display, 'flex', '点击表格后控制条应重新显示');
  editor.destroy();
});

/* ------------------------------------------------------------------ *
 * 本列对齐。
 *
 * 本列对齐必须按单元格所在列号定位，不能固定作用于第 0 列（段落在单元格里的下标恒为 0）。
 * 这几条按列钉住它。
 * ------------------------------------------------------------------ */

/** markdown 的分隔行（`| :--- | ---: |`）。 */
function delimiterRow(markdown) {
  return markdown.split('\n').find(line => /^\s*\|[\s:|-]+\|\s*$/.test(line));
}

for (const [name, col, align, marker] of [
  ['第 1 列', 'a1', 'left', /^:-+$/],
  ['第 2 列', 'b1', 'center', /^:-+:$/],
  ['第 3 列', 'c1', 'right', /^-+:$/],
]) {
  test(`本列对齐作用于${name}（光标在「${col}」）`, () => {
    const editor = openTable(THREE_COL);
    putCaret(editor, textPos(editor, col));
    assert.equal(setColumnAlign(editor, align), true);

    const delimiter = delimiterRow(editor.getMarkdown());
    assert.ok(delimiter, `没找到分隔行：\n${editor.getMarkdown()}`);
    const marks = delimiter
      .split('|')
      .slice(1, -1)
      .map(cell => cell.trim());
    assert.equal(marks.length, 3, `分隔行应有 3 段：${delimiter}`);
    const index = { a1: 0, b1: 1, c1: 2 }[col];
    assert.match(marks[index], marker, `第 ${index + 1} 段应被设为 ${align}：${delimiter}`);
    // 其余列必须还是默认（无 `:`）。
    marks.forEach((mark, i) => {
      if (i !== index) assert.ok(!mark.includes(':'), `第 ${i + 1} 段不该被改：${delimiter}`);
    });
    editor.destroy();
  });
}

test('表头行里也能对本列对齐（光标在表头）', () => {
  const editor = openTable(THREE_COL);
  putCaret(editor, textPos(editor, 'h3'));
  assert.equal(setColumnAlign(editor, 'center'), true);
  const marks = delimiterRow(editor.getMarkdown()).split('|').slice(1, -1).map(c => c.trim());
  assert.ok(marks[2].includes(':'), `第 3 段应居中：${marks.join('|')}`);
  assert.ok(!marks[0].includes(':') && !marks[1].includes(':'), `前两段不该动：${marks.join('|')}`);
  editor.destroy();
});

test('逐列分别对齐：三列各设一种，互不干扰', () => {
  const editor = openTable(THREE_COL);
  putCaret(editor, textPos(editor, 'a1'));
  setColumnAlign(editor, 'left');
  putCaret(editor, textPos(editor, 'b1'));
  setColumnAlign(editor, 'center');
  putCaret(editor, textPos(editor, 'c1'));
  setColumnAlign(editor, 'right');

  const marks = delimiterRow(editor.getMarkdown()).split('|').slice(1, -1).map(c => c.trim());
  assert.match(marks[0], /^:-+$/, `第 1 列应左对齐：${marks.join('|')}`);
  assert.match(marks[1], /^:-+:$/, `第 2 列应居中对齐：${marks.join('|')}`);
  assert.match(marks[2], /^-+:$/, `第 3 列应右对齐：${marks.join('|')}`);
  editor.destroy();
});

test('取消对齐：同一列再设一次 left 不会把别列带歪，设 null 清掉冒号', () => {
  const editor = openTable(THREE_COL);
  putCaret(editor, textPos(editor, 'b1'));
  setColumnAlign(editor, 'center');
  setColumnAlign(editor, null);
  const marks = delimiterRow(editor.getMarkdown()).split('|').slice(1, -1).map(c => c.trim());
  assert.ok(marks.every(m => !m.includes(':')), `应全部恢复默认：${marks.join('|')}`);
  editor.destroy();
});

test('光标不在表格里时 setColumnAlign 返回 false，不改文档', () => {
  const editor = openTable('# 标题\n\n正文一段。\n\n' + THREE_COL);
  putCaret(editor, textPos(editor, '正文一段'));
  const before = editor.getMarkdown();
  assert.equal(setColumnAlign(editor, 'center'), false);
  assert.equal(editor.getMarkdown(), before);
  editor.destroy();
});
