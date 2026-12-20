/**
 * 分页符：自定义标记 `<!-- pagebreak -->` 的解析、往返、编辑与导出。
 *
 * Markdown 规范里没有分页符，`---` 是主题分隔线；导出 DOCX 时 `---` 应保持
 * 横线，只有独立一行的 `<!-- pagebreak -->` 才转成 Word 分页符。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
const { visibleText, computeStats } = await import('../dist/test/wordCount.js');
const { replacePageBreaks, PAGE_BREAK_MARKER } = await import(
  new URL('../resources/docx-pipeline/scripts/lib/page-breaks.mjs', import.meta.url).href
);
const { readZip } = await import(
  new URL('../resources/docx-pipeline/scripts/lib/zip.mjs', import.meta.url).href
);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MD2DOCX = path.join(ROOT, 'resources', 'docx-pipeline', 'scripts', 'md2docx.mjs');

function open(markdown = '') {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, { onDocumentChanged: () => {}, onLinkClick: () => {} });
  if (markdown) editor.commands.setContent(markdown, { contentType: 'markdown', emitUpdate: false });
  return editor;
}

function blockTypes(editor) {
  const types = [];
  editor.state.doc.forEach(node => types.push(node.type.name));
  return types;
}

test('独立一行的标记解析为分页符，序列化原样写回', () => {
  const source = '# 标题\n\n第一页。\n\n<!-- pagebreak -->\n\n第二页。\n';
  const editor = open(source);
  assert.deepEqual(blockTypes(editor), ['heading', 'paragraph', 'pageBreak', 'paragraph']);
  assert.equal(editor.getMarkdown(), source.trimEnd());
  editor.destroy();
});

test('--- 仍然是分隔线，不会被当成分页符', () => {
  const source = '第一页。\n\n---\n\n第二页。\n';
  const editor = open(source);
  assert.deepEqual(blockTypes(editor), ['paragraph', 'horizontalRule', 'paragraph']);
  assert.ok(!blockTypes(editor).includes('pageBreak'));
  assert.equal(editor.getMarkdown(), source.trimEnd());
  editor.destroy();
});

test('标记里的空白与大小写会归一成规范写法；普通 HTML 注释仍是 preservedHtml', () => {
  const variant = open('正文。\n\n<!--   PageBreak   -->\n\n后文。\n');
  assert.deepEqual(blockTypes(variant), ['paragraph', 'pageBreak', 'paragraph']);
  assert.equal(variant.getMarkdown(), `正文。\n\n${PAGE_BREAK_MARKER}\n\n后文。`);
  variant.destroy();

  const comment = open('<!-- 给下一个编辑者的说明 -->\n\n正文。\n');
  assert.deepEqual(blockTypes(comment), ['preservedHtml', 'paragraph']);
  comment.destroy();
});

test('分页符节点在编辑区显示成带「分页符」字样的块', () => {
  const editor = open('第一页。\n\n<!-- pagebreak -->\n\n第二页。\n');
  const domNode = editor.view.dom.querySelector('.mle-page-break');
  assert.ok(domNode, '应有分页符节点 DOM');
  assert.equal(domNode.textContent, '分页符');
  editor.destroy();
});

test('手敲整行标记会立刻变成分页符节点，光标落到后面的段落', () => {
  const editor = open();
  editor.commands.focus('start');
  for (const char of PAGE_BREAK_MARKER) {
    const { from, to } = editor.state.selection;
    const consumed = editor.view.someProp('handleTextInput', f =>
      f(editor.view, from, to, char, () => editor.state.tr.insertText(char, from, to))
    );
    if (!consumed) editor.view.dispatch(editor.state.tr.insertText(char, from, to));
  }
  assert.ok(blockTypes(editor).includes('pageBreak'), `实际块：${blockTypes(editor).join(',')}`);
  assert.equal(editor.getMarkdown().trimEnd(), PAGE_BREAK_MARKER);
  assert.equal(editor.state.selection.empty, true, '光标应落在段落里，而不是 NodeSelection');
  editor.destroy();
});

test('字数统计不计分页符标记本身', () => {
  const editor = open('中文 hello\n\n<!-- pagebreak -->\n\n第二段\n');
  const text = visibleText(editor.state.doc);
  assert.ok(!text.includes('pagebreak'), `可见文本不应包含标记：${text}`);
  const stats = computeStats(editor.state);
  assert.equal(stats.words, 6, '中文逐字 2 + hello + 第二段 3 = 6');
  editor.destroy();
});

test('replacePageBreaks：只换独立一行的标记，代码围栏与 --- 不动', () => {
  const source = [
    '第一页。',
    '',
    '<!-- pagebreak -->',
    '',
    '---',
    '',
    '```html',
    '<!-- pagebreak -->',
    '```',
    '',
  ].join('\n');
  const result = replacePageBreaks(source);
  assert.equal(result.markers, 1);
  assert.ok(result.body.includes('\n@@PGBRK@@\n'));
  assert.ok(result.body.includes('\n---\n'), '--- 必须原样保留');
  assert.ok(result.body.includes('```html\n<!-- pagebreak -->\n```'), '代码围栏里的标记不算分页符');
});

test('导出 DOCX：<!-- pagebreak --> 变成 Word 分页符，--- 仍是横线', () => {
  const probe = spawnSync('pandoc', ['--version'], { stdio: 'ignore' });
  if (probe.status !== 0) return; // 没装 pandoc 就跳过（CI 装了才跑）

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-pagebreak-'));
  try {
    const md = path.join(dir, 'doc.mdtxt');
    fs.writeFileSync(md, '第一页。\n\n<!-- pagebreak -->\n\n第二页。\n\n---\n\n第三页。\n');
    const out = path.join(dir, 'out.docx');
    const r = spawnSync(process.execPath, [MD2DOCX, md, '-o', out, '--no-style', '--no-mermaid', '--json'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const jsonStart = r.stdout.lastIndexOf('\n{');
    const report = JSON.parse(r.stdout.slice(jsonStart === -1 ? r.stdout.indexOf('{') : jsonStart + 1));
    assert.equal(report.pageBreaks, 1, '恰好 1 处分页符');
    assert.deepEqual(report.warnings, []);

    const docXml = readZip(fs.readFileSync(out)).get('word/document.xml').toString('utf8');
    assert.equal((docXml.match(/<w:br w:type="page"\/>/g) || []).length, 1, 'Word 里应有 1 个分页符');
    assert.ok(docXml.includes('<w:pict>'), '--- 应输出为 pandoc 的横线');
    assert.ok(!docXml.includes('@@PGBRK@@'), '哨兵不能留在成品里');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
