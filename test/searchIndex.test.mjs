/**
 * 查找用的文本索引（`src/webview/searchIndex.ts`）。
 *
 * 关键在**字符偏移 ↔ 文档位置**这一层映射：编错一格，替换就会改到旁边的字，
 * 而且不会有任何报错。所以用真实编辑器（`dist/test/realEditor.js`）造文档，
 * 逐条对着 `state.doc` 验位置。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createEditor } = await import('../dist/test/realEditor.js');
const { applyExternalContent } = await import('../dist/test/externalContent.js');
const { buildSearchIndex, rangeToDoc, docToOffset } = await import('../dist/test/searchIndex.js');

function open(markdown) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
  applyExternalContent(editor, markdown);
  return editor;
}

/** 用真实文档位置切出来的文本，与索引给出的区间对照。 */
function textAt(editor, range) {
  return editor.state.doc.textBetween(range.from, range.to, '\n', '\n');
}

test('索引文本按块顺序拼接，块之间有一个换行', () => {
  const editor = open('甲段\n\n乙段\n');
  const index = buildSearchIndex(editor.state.doc);
  assert.equal(index.text, '甲段\n乙段');
  editor.destroy();
});

test('相邻两块的词不会连成一个假命中', () => {
  // 「…文档」+「内容…」如果直接相接，搜「档内」会命中一个根本不存在的短语。
  const editor = open('这是文档\n\n内容在这里\n');
  const index = buildSearchIndex(editor.state.doc);
  assert.equal(index.text.includes('档内'), false, `不该出现跨块短语：${JSON.stringify(index.text)}`);
  editor.destroy();
});

test('文本区间 → 文档位置：取出来的字与命中一致', () => {
  const editor = open('第一段有苹果\n\n第二段也有苹果\n');
  const index = buildSearchIndex(editor.state.doc);
  const first = index.text.indexOf('苹果');
  const second = index.text.indexOf('苹果', first + 1);
  assert.ok(first > 0 && second > first, '前置条件：两处命中');

  const rangeA = rangeToDoc(index, first, first + 2);
  const rangeB = rangeToDoc(index, second, second + 2);
  assert.equal(textAt(editor, rangeA), '苹果');
  assert.equal(textAt(editor, rangeB), '苹果');
  assert.ok(rangeB.from > rangeA.from, '第二处必须在第一处之后');
  editor.destroy();
});

test('跨块的命中返回 null（替换它会把两段合成一段）', () => {
  const editor = open('这是文档\n\n内容在这里\n');
  const index = buildSearchIndex(editor.state.doc);
  const at = index.text.indexOf('档\n内');
  assert.ok(at > 0, `前置条件：索引里确实有跨块的一段：${JSON.stringify(index.text)}`);
  assert.equal(rangeToDoc(index, at, at + 3), null);
  editor.destroy();
});

test('行内标记不影响偏移（粗体的字与普通字一样计数）', () => {
  const editor = open('前 **加粗** 后\n');
  const index = buildSearchIndex(editor.state.doc);
  // 渲染后的文本不含 `**`：索引认的是文档里的文字，不是 Markdown 源码。
  assert.equal(index.text, '前 加粗 后');
  const range = rangeToDoc(index, index.text.indexOf('加粗'), index.text.indexOf('加粗') + 2);
  assert.equal(textAt(editor, range), '加粗');
  editor.destroy();
});

test('docToOffset 把光标位置换回字符偏移', () => {
  const editor = open('甲段\n\n乙段\n');
  const index = buildSearchIndex(editor.state.doc);
  // 第二块的开头：字符偏移应当是「甲段\n」之后。
  const secondStart = index.text.indexOf('乙段');
  const docPos = rangeToDoc(index, secondStart, secondStart + 2).from;
  assert.equal(docToOffset(index, docPos), secondStart);
  editor.destroy();
});

test('表格单元格里的文字也在索引里（搜得到，也改得动）', () => {
  const editor = open('| 甲 | 乙 |\n|---|---|\n| 丙 | 丁 |\n');
  const index = buildSearchIndex(editor.state.doc);
  assert.ok(index.text.includes('丁'), `表格内容该在索引里：${JSON.stringify(index.text)}`);
  const at = index.text.indexOf('丁');
  const range = rangeToDoc(index, at, at + 1);
  assert.notEqual(range, null, '单元格内的命中必须可替换');
  assert.equal(textAt(editor, range), '丁');
  editor.destroy();
});

test('空的 index：没有块时不炸，也没有偏移', () => {
  const editor = open('\n');
  const index = buildSearchIndex(editor.state.doc);
  assert.equal(index.positions.length, index.text.length);
  assert.equal(rangeToDoc(index, 0, 1), null);
  editor.destroy();
});
