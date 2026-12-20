/**
 * 标题自动编号在编辑区的显示层（`headingNumbering` 装饰）。
 *
 * 钉住三件事：
 *   1. 数字只是 ProseMirror 装饰（`data-heading-number`），不改文档内容，
 *      序列化写回的 Markdown 里没有数字；
 *   2. 编号规则与大纲 / 导出统一：唯一 H1 主标题不编号、已带编号的标题不重复、
 *      引用里的标题不编号；
 *   3. 设置实时切换时重建装饰，且不产生编辑。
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
  if (!proto.getClientRects) {
    proto.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} });
  }
  if (!proto.getBoundingClientRect) {
    proto.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
  }
}
if (!dom.window.document.elementFromPoint) dom.window.document.elementFromPoint = () => null;

const { createEditor, refreshHeadingNumbers } = await import('../dist/test/realEditor.js');

function open(content, enabled) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  let on = enabled;
  const editor = createEditor(el, {
    mermaidTheme: 'default',
    mermaidLook: 'classic',
    headingNumberingEnabled: () => on,
  }, { onDocumentChanged: () => {}, onLinkClick: () => {} });
  editor.commands.setContent(content, { contentType: 'markdown', emitUpdate: false });
  return { editor, el, setEnabled: value => { on = value; } };
}

function numbersOf(editor, selector) {
  return [...editor.view.dom.querySelectorAll(selector)].map(node => node.getAttribute('data-heading-number'));
}

test('编号只存在于装饰上，写回的 Markdown 不含编号', () => {
  const source = ['# 规范', '', '## 范围', '', '### 细则', '', '## 附录', ''].join('\n');
  const { editor } = open(source, true);
  try {
    assert.equal(editor.view.dom.querySelector('h1').getAttribute('data-heading-number'), null, '唯一 H1 主标题不编号');
    assert.deepEqual(numbersOf(editor, '.mle-content > h2'), ['1', '2']);
    assert.deepEqual(numbersOf(editor, '.mle-content > h3'), ['1.1']);
    assert.equal(editor.getMarkdown().trimEnd(), source.trimEnd(), '写回的 Markdown 不能带编号');
  } finally {
    editor.destroy();
  }
});

test('关闭设置时不显示编号', () => {
  const { editor } = open('# 规范\n\n## 范围\n', false);
  try {
    assert.deepEqual(numbersOf(editor, 'h2'), [null]);
  } finally {
    editor.destroy();
  }
});

test('已带编号的标题不重复显示，编号仍按顺序推进', () => {
  const source = ['# 规范', '', '## 1\\. 范围', '', '## 术语', ''].join('\n');
  const { editor } = open(source, true);
  try {
    assert.deepEqual(numbersOf(editor, '.mle-content > h2'), [null, '2']);
  } finally {
    editor.destroy();
  }
});

test('引用里的标题不编号（只编号顶层标题）', () => {
  const source = ['## A', '', '> ## 引用里的标题', '', '## C', ''].join('\n');
  const { editor } = open(source, true);
  try {
    assert.deepEqual(numbersOf(editor, '.mle-content > h2'), ['1', '2']);
    assert.equal(editor.view.dom.querySelector('blockquote h2').getAttribute('data-heading-number'), null);
  } finally {
    editor.destroy();
  }
});

test('设置切换实时生效：刷新装饰但不改文档、不进撤销历史', () => {
  const source = ['# 规范', '', '## 范围', ''].join('\n');
  const { editor, setEnabled } = open(source, false);
  try {
    assert.deepEqual(numbersOf(editor, '.mle-content > h2'), [null]);
    setEnabled(true);
    refreshHeadingNumbers(editor);
    assert.deepEqual(numbersOf(editor, '.mle-content > h2'), ['1']);
    assert.equal(editor.getMarkdown().trimEnd(), source.trimEnd(), '切换设置不能改动文档');
    setEnabled(false);
    refreshHeadingNumbers(editor);
    assert.deepEqual(numbersOf(editor, '.mle-content > h2'), [null]);
  } finally {
    editor.destroy();
  }
});

test('文档编辑后编号随之更新', () => {
  const { editor } = open('## A\n\n## B\n', true);
  try {
    assert.deepEqual(numbersOf(editor, '.mle-content > h2'), ['1', '2']);
    editor.commands.setContent('## 新章\n\n## A\n\n## B\n', { contentType: 'markdown', emitUpdate: false });
    assert.deepEqual(numbersOf(editor, '.mle-content > h2'), ['1', '2', '3']);
  } finally {
    editor.destroy();
  }
});
