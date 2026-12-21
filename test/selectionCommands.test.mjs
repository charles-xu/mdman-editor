import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createEditor } = await import('../dist/test/realEditor.js');

function open(content) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
  editor.commands.setContent(content, { contentType: 'markdown', emitUpdate: false });
  return editor;
}

function press(editor, chord) {
  const parts = chord.split('+');
  const key = parts[parts.length - 1];
  const mods = parts.slice(0, -1);
  const event = new dom.window.KeyboardEvent('keydown', {
    key: key.length === 1 ? key.toLowerCase() : key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    bubbles: true, cancelable: true,
    ctrlKey: mods.includes('Ctrl'), metaKey: false,
    shiftKey: mods.includes('Shift'), altKey: mods.includes('Alt'),
  });
  editor.view.dom.dispatchEvent(event);
  return event;
}

/** 当前选中的文本 */
function selected(editor) {
  const { from, to } = editor.state.selection;
  return editor.state.doc.textBetween(from, to, '\uFFFC', ' ');
}

/** 把光标放到第一个文本块的指定字符偏移处 */
function caretAt(editor, offset) {
  // 第一个块的内容起点是 1
  editor.commands.setTextSelection(1 + offset);
}

test('Ctrl+D 选中光标所在单词', () => {
  const editor = open('The quick brown fox\n');
  caretAt(editor, 8);
  const event = press(editor, 'Ctrl+D');
  const picked = selected(editor);
  editor.destroy();
  assert.equal(picked, 'quick');
  assert.equal(event.defaultPrevented, true, 'Ctrl+D 必须被消费');
});

test('Ctrl+D 中文选中一个词而不是整句', () => {
  const editor = open('数据库的索引结构\n');
  caretAt(editor, 3);
  press(editor, 'Ctrl+D');
  const picked = selected(editor);
  editor.destroy();
  assert.ok(picked.length > 0, '什么都没选中');
  assert.notEqual(picked, '数据库的索引结构', '中文选中了整句');
});

test('Ctrl+D 再按一次升级到句子', () => {
  const editor = open('First one. Second one.\n');
  caretAt(editor, 3);
  press(editor, 'Ctrl+D');
  assert.equal(selected(editor), 'First');
  press(editor, 'Ctrl+D');
  const escalated = selected(editor);
  editor.destroy();
  assert.equal(escalated, 'First one.', `第二次应按句子扩展，实际 ${JSON.stringify(escalated)}`);
});

test('Ctrl+L 选中句子', () => {
  const editor = open('缓存需要定期清理。过期数据不超过一天。\n');
  caretAt(editor, 2);
  const event = press(editor, 'Ctrl+L');
  const picked = selected(editor);
  editor.destroy();
  assert.equal(picked, '缓存需要定期清理。');
  assert.equal(event.defaultPrevented, true);
});

test('Ctrl+Alt+P 选中整块', () => {
  const editor = open('一段包含 **粗体** 和 `代码` 的文字\n');
  caretAt(editor, 5);
  const event = press(editor, 'Ctrl+Alt+P');
  const picked = selected(editor);
  editor.destroy();
  assert.equal(picked, '一段包含 粗体 和 代码 的文字');
  assert.equal(event.defaultPrevented, true);
});

test('Ctrl+E 选中样式域（粗体整段）', () => {
  const editor = open('前缀 **粗体内容** 后缀\n');
  // 渲染后的文本是「前缀 粗体内容 后缀」，粗体占偏移 3..7。
  caretAt(editor, 5);
  const event = press(editor, 'Ctrl+E');
  const picked = selected(editor);
  editor.destroy();
  assert.equal(picked, '粗体内容', `样式域选择应覆盖整个粗体run，实际 ${JSON.stringify(picked)}`);
  assert.equal(event.defaultPrevented, true);
});

test('Ctrl+E 在无样式的文本上退回选词', () => {
  const editor = open('普通文字 abcdef\n');
  caretAt(editor, 2);
  press(editor, 'Ctrl+E');
  const picked = selected(editor);
  editor.destroy();
  assert.ok(picked.length > 0 && picked.length <= 4, `应退回选词，实际 ${JSON.stringify(picked)}`);
});

test('位与文本偏移的两个映射函数互逆（块内有原子节点）', async () => {
  const { offsetToPosition, positionToOffset } = await import('../dist/test/shortcuts.js');
  const editor = open('文字 ![图](a.png) 后续文字\n');
  const block = editor.state.doc.firstChild;
  const text = block.textContent;

  // 图片占 1 个文档位置、0 个字符。两个方向必须一致，否则选词会漂。
  for (let offset = 0; offset <= text.length; offset += 1) {
    const position = offsetToPosition(block, 1, offset);
    assert.equal(
      positionToOffset(block, 1, position),
      offset,
      `往返在文本偏移 ${offset} 处不一致（位置 ${position}）`
    );
  }
  editor.destroy();
});

test('块内有图片时，选词落在图片后的文字上', () => {
  const editor = open('文字 ![图](a.png) 后续文字\n');
  // 把光标放进最后一段文字中间（绝对位置 8）
  editor.commands.setTextSelection(8);
  press(editor, 'Ctrl+D');
  const picked = selected(editor);
  editor.destroy();
  assert.ok('后续文字'.includes(picked) && picked.length > 0, `应选中「后续文字」的一部分，实际 ${JSON.stringify(picked)}`);
});

test('表格单元格里的结构化选择', () => {
  const editor = open('| 列1 | 列2 |\n|---|---|\n| 数据库 | 索引结构 |\n');
  const { doc } = editor.state;
  let target = -1;
  doc.descendants((node, pos) => {
    if (node.isText && node.text === '索引结构') target = pos;
    return true;
  });
  assert.ok(target > 0, '没找到目标单元格');
  editor.commands.setTextSelection(target + 2);
  press(editor, 'Ctrl+D');
  const picked = selected(editor);
  editor.destroy();
  // Intl.Segmenter 会把「索引结构」切成 索引/结构 两个词，
  // 所以断言应该是“落在该单元格内的一个词”，而不是整串。
  assert.ok(picked.length > 0, '什么都没选中');
  assert.ok('索引结构'.includes(picked), `选到了单元格外的内容：${JSON.stringify(picked)}`);
});
