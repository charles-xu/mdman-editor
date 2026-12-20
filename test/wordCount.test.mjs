/**
 * 编辑区字数统计（真实 TipTap 编辑器）：只数读者看到的文字，不数 Markdown
 * 语法；选中范围单独统计；图表 / HTML / 公式源码不算正文。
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

const { createEditor } = await import('../dist/test/realEditor.js');
const { computeStats, visibleText } = await import('../dist/test/wordCount.js');

function open(markdown) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, {
    mermaidTheme: 'default',
    mermaidLook: 'classic',
  }, { onDocumentChanged: () => {}, onLinkClick: () => {} });
  editor.commands.setContent(markdown, { contentType: 'markdown', emitUpdate: false });
  return editor;
}

function rangeOf(editor, needle) {
  let found;
  editor.state.doc.descendants((node, pos) => {
    if (found) return false;
    if (node.isText && node.text.includes(needle)) {
      const from = pos + node.text.indexOf(needle);
      found = { from, to: from + needle.length };
    }
    return true;
  });
  assert.ok(found, `文档里找不到「${needle}」`);
  return found;
}

test('全文统计：标题、正文、列表项都算，块之间不会把词粘在一起', () => {
  const editor = open('# 标题\n\n正文 hello world。\n\n- 项目一\n- 项目二\n');
  const stats = computeStats(editor.state);
  // 字数：标题2 + 正文2 + hello1 + world1 + 项目一3 + 项目二3
  assert.equal(stats.words, 12);
  // 字符：标题2 + "正文 hello world。"15 + 项目一3 + 项目二3（换行不计）
  assert.equal(stats.characters, 23);
  assert.equal(stats.selection, undefined, '没有选区时不带选中统计');
  assert.equal(visibleText(editor.state.doc).trimEnd(), '标题\n正文 hello world。\n项目一\n项目二');
  editor.destroy();
});

test('Markdown 语法不计入字数与字符', () => {
  const editor = open('**粗体**和*斜体*，[链接](https://example.com)\n');
  const stats = computeStats(editor.state);
  // 可见文字：粗体和斜体，链接
  assert.equal(stats.words, 7);
  assert.equal(stats.characters, 8, '粗体(2)+和(1)+斜体(2)+，(1)+链接(2)');
  editor.destroy();
});

test('选中范围统计：字数 / 字符 / 行数，取消选区后不再带选中统计', () => {
  const editor = open('# 标题\n\n正文 hello world。\n\n- 项目一\n- 项目二\n');
  const hello = rangeOf(editor, 'hello');
  editor.commands.setTextSelection(hello);
  let stats = computeStats(editor.state);
  assert.deepEqual(stats.selection, { words: 1, characters: 5, lines: 1 });

  // 从段落开头选到第二个列表项末尾：跨 3 个块 → 选中 3 行
  const para = rangeOf(editor, '正文 hello world。');
  const secondItem = rangeOf(editor, '项目二');
  editor.commands.setTextSelection({ from: para.from, to: secondItem.to });
  stats = computeStats(editor.state);
  assert.deepEqual(stats.selection, {
    words: 2 + 1 + 1 + 3 + 3,
    characters: 15 + 3 + 3,
    lines: 3,
  });

  editor.commands.setTextSelection({ from: 1, to: 1 });
  stats = computeStats(editor.state);
  assert.equal(stats.selection, undefined);
  editor.destroy();
});

test('mermaid、原始 HTML 块、公式源码不算正文', () => {
  const plain = open('# 标题\n\n正文\n');
  const plainStats = computeStats(plain.state);
  plain.destroy();

  const editor = open([
    '# 标题',
    '',
    '```mermaid',
    'graph TD',
    '  A[开始] --> B[结束]',
    '```',
    '',
    '<div>raw html</div>',
    '',
    '公式$x+y$结束',
    '',
    '$$',
    'a = b + c',
    '$$',
    '',
    '正文',
    '',
  ].join('\n'));
  const stats = computeStats(editor.state);
  // 与纯文本版对比：图表源码、HTML 标签、公式 LaTeX 都没有变成字
  assert.equal(stats.words, plainStats.words + 4, '公式$x+y$结束 → 公式结束 = 4 字');
  assert.equal(stats.characters, plainStats.characters + 4);
  editor.destroy();
});

test('只选中图表源码时选中统计为 0，但仍标记存在选区', () => {
  const editor = open('```mermaid\ngraph TD\n  A --> B\n```\n');
  editor.commands.setTextSelection({ from: 0, to: editor.state.doc.content.size });
  const stats = computeStats(editor.state);
  assert.equal(stats.words, 0, '图表源码不算正文');
  assert.deepEqual(stats.selection, { words: 0, characters: 0, lines: 0 });
  editor.destroy();
});

test('代码块按文字统计（代码也是文档内容）', () => {
  const editor = open('```js\nconst a = 1;\n```\n');
  const stats = computeStats(editor.state);
  assert.equal(stats.words, 3, 'const / a / 1，分号不算词');
  editor.destroy();
});
