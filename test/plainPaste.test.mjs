/**
 * 粘贴为纯文本（Ctrl+Shift+V）：只取 text/plain，不解析 Markdown、不继承样式。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
const g = {
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  Range: dom.window.Range, DOMParser: dom.window.DOMParser, MutationObserver: dom.window.MutationObserver,
  XMLSerializer: dom.window.XMLSerializer, getComputedStyle: dom.window.getComputedStyle,
  KeyboardEvent: dom.window.KeyboardEvent, MouseEvent: dom.window.MouseEvent, WheelEvent: dom.window.WheelEvent,
  requestAnimationFrame: cb => setTimeout(cb, 0), cancelAnimationFrame: id => clearTimeout(id),
  getSelection: () => dom.window.getSelection(),
};
for (const [k, v] of Object.entries(g)) {
  try { globalThis[k] = v; } catch { Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); }
}
for (const proto of [dom.window.Element.prototype, dom.window.Node.prototype, dom.window.Text.prototype, dom.window.HTMLElement.prototype, dom.window.Range.prototype]) {
  if (!proto.getClientRects) proto.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} });
  if (!proto.getBoundingClientRect) proto.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
}
if (!dom.window.document.elementFromPoint) dom.window.document.elementFromPoint = () => null;

const { createEditor } = await import('../dist/test/realEditor.js');
const { plainTextSlice } = await import('../dist/test/plainPaste.js');

function open(markdown = '') {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, { onDocumentChanged: () => {}, onLinkClick: () => {} });
  if (markdown) editor.commands.setContent(markdown, { contentType: 'markdown', emitUpdate: false });
  return editor;
}

/** 模拟 Ctrl+Shift+V 后浏览器派发的 paste 事件。 */
function pasteAsPlain(editor, { text, html = '' }) {
  const keydown = new dom.window.KeyboardEvent('keydown', {
    key: 'V',
    code: 'KeyV',
    bubbles: true,
    cancelable: true,
    ctrlKey: true,
    shiftKey: true,
  });
  editor.view.dom.dispatchEvent(keydown);
  assert.equal(keydown.defaultPrevented, false, 'Ctrl+Shift+V 不能阻止默认 paste 事件');

  const paste = new dom.window.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(paste, 'clipboardData', {
    value: {
      files: [],
      getData: type => (type === 'text/plain' || type === 'Text' ? text : type === 'text/html' ? html : ''),
    },
  });
  editor.view.dom.dispatchEvent(paste);
  return paste;
}

test('plainTextSlice：按换行切段落，不带任何 mark', () => {
  const editor = open();
  const slice = plainTextSlice(editor.state.schema, '第一行\n\n第二行');
  assert.equal(slice.content.childCount, 2);
  slice.content.forEach(node => {
    assert.equal(node.type.name, 'paragraph');
    node.forEach(child => assert.equal(child.marks.length, 0));
  });
  editor.destroy();
});

test('Ctrl+Shift+V 只取 text/plain，不解析 Markdown 也不带富文本样式', () => {
  const editor = open('前');
  editor.commands.focus('end');
  const paste = pasteAsPlain(editor, { text: '**纯文本**', html: '<b>富文本</b>' });
  assert.equal(paste.defaultPrevented, true, '纯文本粘贴应被接管');
  const text = editor.state.doc.textContent;
  assert.ok(text.includes('**纯文本**'), `应保留字面星号：${text}`);
  assert.ok(!text.includes('富文本'), '不能采用剪贴板里的 HTML');
  let bold = false;
  editor.state.doc.descendants(node => {
    if (node.isText && node.marks.some(mark => mark.type.name === 'bold')) bold = true;
  });
  assert.equal(bold, false, '粘贴的文字不能变成加粗');
  editor.destroy();
});

test('多行纯文本按段落插入', () => {
  const editor = open('');
  editor.commands.focus('start');
  pasteAsPlain(editor, { text: '第一行\n第二行' });
  const blocks = [];
  editor.state.doc.forEach(node => blocks.push(node.textContent));
  assert.deepEqual(blocks, ['第一行', '第二行']);
  editor.destroy();
});

test('光标在加粗文字里粘贴纯文本，不会继承加粗', () => {
  const editor = open('**加粗**');
  // 把光标放到「加粗」两个字中间。
  let target = -1;
  editor.state.doc.descendants((node, pos) => {
    if (target < 0 && node.isText && node.text === '加粗') target = pos + 1;
    return true;
  });
  assert.ok(target > 0);
  editor.commands.setTextSelection(target);
  pasteAsPlain(editor, { text: '普通' });
  let pastedBold = false;
  editor.state.doc.descendants(node => {
    if (node.isText && node.text === '普通') {
      pastedBold = node.marks.some(mark => mark.type.name === 'bold');
    }
  });
  assert.equal(pastedBold, false, '纯文本粘贴不应继承光标处的加粗');
  assert.ok(editor.state.doc.textContent.includes('普通'));
  editor.destroy();
});
