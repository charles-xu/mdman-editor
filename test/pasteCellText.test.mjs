/**
 * 从单元格里复制一段**文字**，粘到另一个单元格：不能变成表。
 *
 * ── 用户报的（2026-12-16）──
 *
 * 「在单元格里复制内容，复制到另一个单元格里，注意不是复制单元格，而是里面的内容，
 *  内容不能复制过去，并且会在表格后面添加一个表格，且复制内容是此表格的表头」
 *
 * ── 根因 ──
 *
 * ProseMirror 序列化选区时写了
 * `data-pm-slice="1 1 [&quot;table&quot;,null,&quot;tableRow&quot;,null,&quot;tableCell&quot;,null]"`
 * ——记录的是这段文字的**祖先位置**。`parseFromClipboard` 的 `addContext()` 照着它
 * 把文字重新包成 table > tableRow > tableCell，于是：
 *   - 内容落在新表的表头行（症状三）；
 *   - `handlePaste` 判定「粘的是整张表」，把落点挪到表外（症状二）；
 *   - 目标单元格自然什么也没收到（症状一）。
 *
 * 修法是 `dropTableSliceContext`：解析之前把上下文里的表格祖先剪掉。
 *
 * 这里钉住三件事：
 *   1. 表格祖先被剪掉，剩下的祖先（blockquote / listItem）原样保留；
 *   2. openStart/openEnd 跟着收窄——不收窄 `closeSlice` 会试图多打开几层；
 *   3. 没有表格祖先的 HTML 一字不改（真正的整表复制绝不能受影响，那是
 *      `paste-table-header.mjs` 在真浏览器里守着的 19 个变体）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();
if (!globalThis.ClipboardEvent) {
  globalThis.ClipboardEvent = class ClipboardEvent extends dom.window.Event {
    constructor(type, init = {}) {
      super(type, init);
      this.clipboardData = init.clipboardData ?? { types: [], getData: () => '', setData: () => true, files: [], items: [] };
    }
  };
}

const { dropTableSliceContext } = await import('../dist/test/realEditor.js');

/** 取回处理后的 `data-pm-slice`，拆成 [openStart, openEnd, 祖先数组]。 */
function readSlice(html) {
  const doc = new dom.window.DOMParser().parseFromString(html, 'text/html');
  const holder = doc.querySelector('[data-pm-slice]');
  assert.ok(holder, '处理后找不到 data-pm-slice');
  const raw = holder.getAttribute('data-pm-slice');
  const match = /^(\d+) (\d+) (.*)$/.exec(raw);
  assert.ok(match, `data-pm-slice 格式不对：${raw}`);
  return { openStart: Number(match[1]), openEnd: Number(match[2]), context: JSON.parse(match[3]), raw };
}

test('选区碰到段落边界：单格表格外壳被拆掉，内容变回普通块', () => {
  // 拖选一整段（或跨多段选中）时 serializeForClipboard 的 openStart/openEnd 不再相等，
  // ProseMirror 会把内容包成 <table><tr><td>… 的「单格表格外壳」。只剪上下文，外壳还在，
  // 粘进另一个单元格时会被当成整表挪到表格后面（用户 2026-12-24 报的 bug）。
  const html =
    '<table data-pm-slice="2 1 -3 [&quot;table&quot;,null,&quot;tableRow&quot;,null]"><tbody><tr><td><p>格内容</p></td></tr></tbody></table>';
  const out = dropTableSliceContext(html);
  assert.ok(!/<table|<td|<tr/i.test(out), `单格外壳应拆掉：${out}`);
  assert.match(out, /<p>格内容<\/p>/, '内容不能丢');

  const multi =
    '<table data-pm-slice="2 2 -3 [&quot;table&quot;,null,&quot;tableRow&quot;,null]"><tbody><tr><td><p>第一段</p><p>第二段</p></td></tr></tbody></table>';
  const outMulti = dropTableSliceContext(multi);
  assert.ok(!/<table|<td|<tr/i.test(outMulti), `多段内容同样拆外壳：${outMulti}`);
  assert.match(outMulti, /<p>第一段<\/p><p>第二段<\/p>/);
});

test('真正的整行/整表复制仍是表格（上下文没有行/格，或不止一格）', () => {
  const row =
    '<table data-pm-slice="3 3 -2 [&quot;table&quot;,null]"><tbody><tr><td><p>格内容</p></td><td><p>第二格</p></td></tr></tbody></table>';
  const outRow = dropTableSliceContext(row);
  assert.match(outRow, /<table[\s>]/, '整行复制必须保持表格');

  const twoCellsInCellCtx =
    '<table data-pm-slice="1 1 -2 []"><tbody><tr><td><p>甲</p></td><td><p>乙</p></td></tr></tbody></table>';
  assert.match(dropTableSliceContext(twoCellsInCellCtx), /<table[\s>]/, '两格外壳不能拆');

  const whole = '<table><tbody><tr><th>甲</th></tr><tr><td>1</td></tr></tbody></table>';
  assert.equal(dropTableSliceContext(whole), whole, '没有 data-pm-slice 的整表一字不改');
});

test('最终拼出的 HTML 粘进另一个单元格后：仍是原表格，不多出表格', async () => {
  // 端到端回归：选区 = 单元格里一整段文字（触发单格表格外壳）。
  const { createEditor } = await import('../dist/test/realEditor.js');
  const editor = createEditor(
    document.createElement('div'),
    { mermaidTheme: 'default', mermaidLook: 'classic' },
    { onDocumentChanged: () => {}, onLinkClick: () => {} }
  );
  editor.commands.setContent('| 甲 | 乙 |\n|---|---|\n| 第一格内容 | 目标格 |\n', { contentType: 'markdown', emitUpdate: false });
  let from = -1, tgt = -1;
  editor.state.doc.descendants((n, pos) => {
    if (from < 0 && n.isText && n.text.includes('第一格内容')) from = pos;
    if (tgt < 0 && n.isText && n.text.includes('目标格')) tgt = pos + 2;
  });
  editor.commands.setTextSelection({ from: from - 1, to: from + '第一格内容'.length + 1 });
  const raw = editor.view.serializeForClipboard(editor.state.selection.content()).dom.innerHTML;
  assert.ok(raw.includes('<table'), `前提：这个选区确实产出表格外壳：${raw}`);
  editor.commands.setTextSelection(tgt);
  editor.view.pasteHTML(raw);
  let tables = 0;
  editor.state.doc.descendants(n => { if (n.type.name === 'table') tables += 1; });
  assert.equal(tables, 1, `不能多出表格：${editor.getMarkdown()}`);
  const md = editor.getMarkdown();
  assert.ok(md.includes('目标第一格内容格'), `内容要落进目标单元格：${md}`);
  editor.destroy();
});

test('单元格里复制文字：表格祖先被剪掉，内容变回段落', () => {
  const html =
    '<p data-pm-slice="1 1 [&quot;table&quot;,null,&quot;tableRow&quot;,null,&quot;tableCell&quot;,null]">第一格内容</p>';
  const out = dropTableSliceContext(html);
  const { openStart, openEnd, context } = readSlice(out);
  assert.deepEqual(context, [], '表格祖先必须全部剪掉');
  assert.equal(openStart, 0, 'openStart 必须跟着收窄到 0，否则 closeSlice 会多打开一层');
  assert.equal(openEnd, 0, 'openEnd 必须跟着收窄到 0');
  assert.match(out, /第一格内容/, '内容不能丢');
});

test('表格之外的祖先（blockquote / listItem）原样保留', () => {
  const html =
    '<p data-pm-slice="2 2 [&quot;blockquote&quot;,null,&quot;table&quot;,null,&quot;tableRow&quot;,null,&quot;tableCell&quot;,null]">引文</p>';
  const out = dropTableSliceContext(html);
  const { openStart, openEnd, context } = readSlice(out);
  assert.deepEqual(context, ['blockquote', null], '只剪表格祖先，引用上下文必须留下');
  // 原有两侧各 2 层，剪掉 2 层表格祖先 → 收到 0。
  assert.equal(openStart, 0);
  assert.equal(openEnd, 0);
});

test('真正的整表复制不受影响（上下文里没有表格祖先）', () => {
  const html = '<table><tbody><tr><th>甲</th></tr></tbody></table>';
  assert.equal(dropTableSliceContext(html), html, '没有 data-pm-slice 时必须一字不改');

  const withSlice =
    '<p data-pm-slice="1 1 [&quot;doc&quot;,null]">x</p>';
  // 祖先里没有 table/tableRow/tableCell：不碰。
  assert.equal(dropTableSliceContext(withSlice), withSlice);
});

test('非表格上下文保持原样（避免无谓的再序列化）', () => {
  const html = '<p data-pm-slice="1 1 [&quot;blockquote&quot;,null]">引文</p>';
  assert.equal(dropTableSliceContext(html), html);
});

test('openStart/openEnd 不会被减成负数', () => {
  // 上下文里三层表格祖先，但 openStart 只有 1：只能减到 0。
  const html =
    '<p data-pm-slice="1 1 [&quot;table&quot;,null,&quot;tableRow&quot;,null,&quot;tableCell&quot;,null]">文字</p>';
  const { openStart, openEnd } = readSlice(dropTableSliceContext(html));
  assert.ok(openStart >= 0, `openStart 不能为负，实际 ${openStart}`);
  assert.ok(openEnd >= 0, `openEnd 不能为负，实际 ${openEnd}`);
});

test('属性损坏时原样放行，不抛错', () => {
  const broken = '<p data-pm-slice="garbage">x</p>';
  assert.equal(dropTableSliceContext(broken), broken);
});