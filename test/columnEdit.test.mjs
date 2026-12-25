/**
 * 列编辑模式（Alt + 拖选）：按视觉行合并列选区，高亮后在选区旁弹出输入条，
 * 替换 / 删除整列，Esc 取消。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createEditor } = await import('../dist/test/realEditor.js');
const { groupCharsIntoLines, replaceColumn } = await import('../dist/test/columnEdit.js');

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

function textPos(editor, text) {
  let pos = -1;
  editor.state.doc.descendants((node, nodePos) => {
    if (pos < 0 && node.isText && node.text.includes(text)) pos = nodePos + node.text.indexOf(text);
    return true;
  });
  assert.ok(pos >= 0, `找不到文字：${text}`);
  return pos;
}

/** jsdom 没有布局：按「每字符宽 10px、行高 30px」造一份字符矩形。 */
function mockCharRects(editor) {
  const paras = Array.from(editor.view.dom.querySelectorAll('p'));
  const fakeRect = range => {
    const node = range.startContainer;
    const p = node.parentElement?.closest('p');
    const line = Math.max(0, paras.indexOf(p));
    const top = line * 30;
    const left = (range.startOffset ?? 0) * 10;
    const right = (range.endOffset ?? (node.data ?? '').length) * 10;
    return { left, right, top, bottom: top + 20, width: right - left, height: 20, x: left, y: top };
  };
  const RangeProto = dom.window.Range.prototype;
  const oldRect = RangeProto.getBoundingClientRect;
  const oldRects = RangeProto.getClientRects;
  RangeProto.getBoundingClientRect = function () { return fakeRect(this); };
  RangeProto.getClientRects = function () { return [fakeRect(this)]; };
  return () => {
    RangeProto.getBoundingClientRect = oldRect;
    RangeProto.getClientRects = oldRects;
  };
}

/** Alt 拖选 1、2 段第 2 列（b / e）。 */
function altDragColumn(editor) {
  const cell = editor.view.dom.querySelector('p');
  cell.dispatchEvent(new dom.window.MouseEvent('mousedown', {
    bubbles: true, cancelable: true, button: 0, altKey: true, clientX: 10, clientY: 5,
  }));
  dom.window.dispatchEvent(new dom.window.MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: 20, clientY: 55 }));
  dom.window.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: 20, clientY: 55 }));
}

test('groupCharsIntoLines：同一视觉行的多段文本合并成一段，不同行分开', () => {
  const ranges = groupCharsIntoLines([
    { from: 1, to: 2, rect: { left: 10, top: 10, right: 20, bottom: 22 } },
    { from: 2, to: 3, rect: { left: 20, top: 11, right: 30, bottom: 23 } },
    { from: 8, to: 9, rect: { left: 10, top: 40, right: 20, bottom: 52 } },
  ]);
  assert.equal(ranges.length, 2);
  assert.deepEqual({ from: ranges[0].from, to: ranges[0].to }, { from: 1, to: 3 });
  assert.deepEqual(ranges[0].rect, { left: 10, top: 10, right: 30, bottom: 23 });
  assert.deepEqual({ from: ranges[1].from, to: ranges[1].to }, { from: 8, to: 9 });
});

test('replaceColumn：整列替换 / 空文本删除，返回每行结果光标位置', () => {
  const editor = open('abc\n\ndef\n');
  const b = textPos(editor, 'b');
  const e = textPos(editor, 'e');
  const ranges = [
    { from: b, to: b + 1, rect: { left: 0, top: 0, right: 10, bottom: 10 } },
    { from: e, to: e + 1, rect: { left: 0, top: 20, right: 10, bottom: 30 } },
  ];

  const next = replaceColumn(editor.view, ranges, 'X');
  assert.equal(editor.getMarkdown().trim(), 'aXc\n\ndXf');
  assert.equal(next.length, 2, '每行返回一个结果光标位置');
  assert.ok(next.every(r => r.from === r.to));

  replaceColumn(editor.view, next, 'Y');
  assert.equal(editor.getMarkdown().trim(), 'aXYc\n\ndXYf', '在结果光标处继续替换应同时作用于每一行');

  // 空文本 = 删除整列
  const editor2 = open('abc\n\ndef\n');
  const b2 = textPos(editor2, 'b');
  const e2 = textPos(editor2, 'e');
  replaceColumn(editor2.view, [
    { from: b2, to: b2 + 1 },
    { from: e2, to: e2 + 1 },
  ], '');
  assert.equal(editor2.getMarkdown().trim(), 'ac\n\ndf');
  editor.destroy();
  editor2.destroy();
});

test('Alt 拖选：高亮两段并在选区旁弹出聚焦的输入条，回车整列替换', () => {
  const editor = open('abc\n\ndef\n\nxyz\n');
  // 光标停在第三段末尾，列替换仍必须作用于列选区而不是这个光标。
  editor.commands.setTextSelection(textPos(editor, 'xyz') + 3);
  const restore = mockCharRects(editor);
  try {
    altDragColumn(editor);
    assert.equal(document.querySelector('.mle-col-overlay')?.style.display, 'block', '应显示列选区高亮层');
    assert.equal(document.querySelectorAll('.mle-col-rect').length, 2, '两行各有一段高亮');
    const bar = document.querySelector('.mle-col-editor');
    assert.equal(bar?.style.display, 'flex', '应弹出列编辑输入条');
    const input = bar.querySelector('.mle-col-input');
    assert.equal(document.activeElement, input, '输入框应自动聚焦（光标可见）');

    input.value = 'X';
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    assert.equal(editor.getMarkdown().trim(), 'aXc\n\ndXf\n\nxyz', '回车应整列替换选中的文字');
    assert.equal(bar.style.display, 'none', '替换后输入条收起');
    assert.equal(document.querySelector('.mle-col-overlay')?.style.display, 'none', '替换后高亮收起');
    assert.equal(editor.state.selection.from, editor.state.selection.to, '替换后光标落在结果处');
  } finally {
    restore();
    editor.destroy();
  }
});

test('Alt 拖选：点「删除」整列删除；空输入框按 Backspace 也能删除', () => {
  const editor = open('abc\n\ndef\n\nxyz\n');
  const restore = mockCharRects(editor);
  try {
    altDragColumn(editor);
    document.querySelector('.mle-col-delete').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.equal(editor.getMarkdown().trim(), 'ac\n\ndf\n\nxyz', '删除按钮应整列删除');
    assert.equal(document.querySelector('.mle-col-editor')?.style.display, 'none');

    // 再来一次，这次用空输入框的 Backspace
    altDragColumn(editor);
    const input = document.querySelector('.mle-col-input');
    assert.equal(input.value, '', '输入框应为空');
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
    assert.equal(editor.getMarkdown().trim(), 'a\n\nd\n\nxyz', '空输入框 Backspace 应删除列选区');
  } finally {
    restore();
    editor.destroy();
  }
});

test('Alt 拖选：Esc 取消，不改文档', () => {
  const editor = open('abc\n\ndef\n');
  const restore = mockCharRects(editor);
  try {
    altDragColumn(editor);
    const input = document.querySelector('.mle-col-input');
    input.value = 'ZZ';
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(editor.getMarkdown().trim(), 'abc\n\ndef', 'Esc 不应改文档');
    assert.equal(document.querySelector('.mle-col-editor')?.style.display, 'none');
    assert.equal(document.querySelector('.mle-col-overlay')?.style.display, 'none');
  } finally {
    restore();
    editor.destroy();
  }
});

test('Alt 拖选：松开 Alt 后焦点自动回到输入框（不用再点一下）', async () => {
  const editor = open('abc\n\ndef\n');
  const restore = mockCharRects(editor);
  try {
    altDragColumn(editor);
    const input = document.querySelector('.mle-col-input');
    input.blur();
    assert.notEqual(document.activeElement, input, '前置条件：输入框已失焦');
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: 'Alt', bubbles: true, cancelable: true }));
    // 模拟系统菜单在 keyup 之后又把焦点抢走
    input.blur();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(document.activeElement, input, '松开 Alt 后输入框应重新聚焦');
  } finally {
    restore();
    editor.destroy();
  }
});
