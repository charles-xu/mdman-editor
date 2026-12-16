import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
const g = {
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  Range: dom.window.Range, DOMParser: dom.window.DOMParser, MutationObserver: dom.window.MutationObserver,
  XMLSerializer: dom.window.XMLSerializer, getComputedStyle: dom.window.getComputedStyle,
  KeyboardEvent: dom.window.KeyboardEvent, requestAnimationFrame: cb => setTimeout(cb, 0),
  cancelAnimationFrame: id => clearTimeout(id), getSelection: () => dom.window.getSelection(),
};
for (const [k, v] of Object.entries(g)) {
  try { globalThis[k] = v; } catch { Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); }
}
globalThis.ClipboardEvent = class ClipboardEvent extends dom.window.Event {
  constructor(type, init = {}) {
    super(type, init);
    this.clipboardData = init.clipboardData ?? { types: [], getData: () => '', setData: () => true, files: [], items: [] };
  }
};

const { createEditor } = await import('../dist/test/realEditor.js');
const { transformOfficeHtml } = await import('../dist/test/pasteNormalize.js');

/** Excel 复制区域时剪贴板上的真实形态。 */
const EXCEL = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body>
<!--StartFragment-->
<table class="xl65" border="0"><tr><td class=xl66 width=68 style='width:51pt'>术语</td><td class=xl66>定义</td></tr>
<tr><td>API</td><td><font color="#FF0000">应用程序接口</font></td></tr>
<tr><td>CLI</td><td>命令行接口</td></td></table>
<!--EndFragment--></body></html>`;

/** Word 表格：mso 样式、单元格里套 <p>、<b>/<i>、&nbsp;、<o:p>、<br>。 */
const WORD = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body>
<table class=MsoNormalTable border=1 style='border-collapse:collapse'>
<tr><td width=113 valign=top style='padding:.75pt'><p class=MsoNormal><b>字段</b><o:p></o:p></p></td>
<td width=227 valign=top><p class=MsoNormal><i>说明</i><o:p></o:p></p></td></tr>
<tr><td valign=top><p class=MsoNormal>key&nbsp;id<o:p></o:p></p></td>
<td valign=top><p class=MsoNormal>第一行<br>第二行<o:p></o:p></p></td></tr>
</table></body></html>`;

const MERGED = `<table border=1><tr><td rowspan=2 colspan=2>合并块</td><td>右</td></tr>
<tr><td>右下</td></tr><tr><td>a</td><td>b</td><td>c</td></tr></table>`;

function paste(html) {
  const warnings = [];
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
    onPasteWarning: message => warnings.push(message),
  });
  editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
  editor.commands.focus('start');
  editor.view.pasteHTML(html);
  const out = { markdown: editor.getMarkdown(), json: JSON.stringify(editor.getJSON()), warnings };
  editor.destroy();
  return out;
}

// ---- 纯函数层 ---------------------------------------------------------

test('无 th 的表会被提升首行为表头', () => {
  const result = transformOfficeHtml(MERGED);
  assert.match(result.html, /<th/);
});

test('已有 th 的表不动它', () => {
  const html = '<table><tr><th>列1</th><th>列2</th></tr><tr><td>1</td><td>2</td></tr></table>';
  const result = transformOfficeHtml(html);
  assert.equal(result.untouched, true);
  assert.equal(result.warnings.length, 0);
});

test('合并单元格必须报出来', () => {
  const result = transformOfficeHtml(MERGED);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /合并单元格/);
});

test('非表格内容原样返回', () => {
  const result = transformOfficeHtml('<p>普通段落</p>');
  assert.equal(result.untouched, true);
  assert.equal(result.html, '<p>普通段落</p>');
});

// ---- 端到端：真实粘贴管线 ---------------------------------------------

test('Excel 粘贴：内容零丢失且首行成表头', () => {
  const { markdown, json } = paste(EXCEL);
  assert.ok(/"table"/.test(json), `没识别成表格：${markdown}`);
  for (const needle of ['术语', '定义', 'API', '应用程序接口', 'CLI', '命令行接口']) {
    assert.ok(markdown.includes(needle), `丢失 ${needle}：${markdown}`);
  }
  // 关键回归：表头行必须是真内容，不能是空行。
  const lines = markdown.split('\n').filter(line => line.trim().startsWith('|'));
  assert.match(lines[0], /\|\s*术语\s*\|\s*定义\s*\|/, `表头不对：${markdown}`);
});

test('Word 粘贴：格式与换行都保住', () => {
  const { markdown } = paste(WORD);
  for (const needle of ['字段', '说明', '第一行', '第二行']) {
    assert.ok(markdown.includes(needle), `丢失 ${needle}：${markdown}`);
  }
  assert.ok(markdown.includes('**字段**'), `<b> 没变成粗体：${markdown}`);
  assert.ok(markdown.includes('*说明*'), `<i> 没变成斜体：${markdown}`);
  assert.ok(markdown.includes('<br>'), `单元格内换行丢了：${markdown}`);
  assert.ok(!markdown.includes('o:p'), `<o:p> 残留：${markdown}`);
  assert.ok(markdown.includes('key id') || markdown.includes('key\u00a0id'), `&nbsp; 处理异常：${markdown}`);
});

test('合并单元格：内容不丢，且明确警告用户', () => {
  const { markdown, warnings } = paste(MERGED);
  for (const needle of ['合并块', '右', '右下', 'a', 'b', 'c']) {
    assert.ok(markdown.includes(needle), `丢失 ${needle}：${markdown}`);
  }
  assert.equal(warnings.length, 1, `必须警告合并单元格被展平：${JSON.stringify(warnings)}`);
  assert.match(warnings[0], /GFM 管道表无法表达合并/);
});

test('粘贴出来的表能原样存回 Markdown 并再解析', () => {
  const first = paste(EXCEL);
  const roundTripped = paste(first.markdown);
  for (const needle of ['术语', 'API', '命令行接口']) {
    assert.ok(roundTripped.markdown.includes(needle), `二次往返丢失 ${needle}`);
  }
});

// ---- 光标在表格里粘贴表格 ------------------------------------------------
//
// 用户 2026-12-16 报的：「从其他 markdown 复制一个表格，贴到现有表格上面，复制过来的
// 内容第一行会使用表头的样式，结果就是一个表格，有两个表头了，并且第二个表头还在
// 表格内部。」
//
// 根因：ProseMirror 的 `replaceSelection(slice)` 把一个 table 插进另一个 table 的
// 单元格时，外层表格会把粘贴进来的行**展平**进来，于是被粘贴表格的表头行变成了外层
// 表格的第二行表头。修法在 `editor.ts` 的 `handlePaste`：含 table 且光标在表格内时，
// 先把落点挪到表格之后，再粘。
//
// 这里量的是**结构**（每个表格恰好一个表头行、且在首行），不是表格个数
// ——用户在意的正是「第二个表头跑到表格内部」。

const ONE_TABLE = '<table><tbody><tr><th>术语</th><th>定义</th></tr><tr><td>API</td><td>接口</td></tr></tbody></table>';

/** 数每个表格的表头行数与第一个表头所在行。 */
function tableShapes(editor) {
  const out = [];
  editor.state.doc.descendants(node => {
    if (node.type.name !== 'table') return;
    const rows = [];
    node.forEach(row => {
      let first = null;
      row.forEach(cell => { if (!first) first = cell.type.name; });
      rows.push(first);
    });
    out.push({ headerCount: rows.filter(k => k === 'tableHeader').length, headerAt: rows.indexOf('tableHeader') });
  });
  return out;
}

function pasteIntoCaret(html, place) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {}, onLinkClick: () => {},
  });
  editor.commands.setContent('| 甲 | 乙 |\n|---|---|\n| 1 | 2 |\n', { contentType: 'markdown', emitUpdate: false });
  place(editor);
  editor.view.pasteHTML(html);
  const shapes = tableShapes(editor);
  const markdown = editor.getMarkdown();
  editor.destroy();
  el.remove();
  return { shapes, markdown };
}

/** 光标放进现有表格的第一个单元格——用户复现 bug 时的位置。 */
function intoFirstCell(editor) {
  let cell = -1;
  editor.state.doc.descendants((n, pos) => { if (cell < 0 && n.type.name === 'tableCell') cell = pos + 1; });
  editor.commands.setTextSelection(cell);
}

test('光标在表格内粘贴一个表格：不能变成「一个表格两个表头」', () => {
  const { shapes, markdown } = pasteIntoCaret(ONE_TABLE, intoFirstCell);
  // 每个表格都必须恰好一个表头行、且在首行。
  for (const shape of shapes) {
    assert.equal(shape.headerCount, 1, `有表格含 ${shape.headerCount} 个表头行：${markdown}`);
    assert.equal(shape.headerAt, 0, `表头不在首行：${markdown}`);
  }
  // 粘贴的表格要真的多出来，而不是被并进原表格。
  assert.ok(shapes.length >= 2, `粘贴的表格被吞了，只剩 ${shapes.length} 个：${markdown}`);
  // 内容也在。
  assert.ok(markdown.includes('术语') && markdown.includes('API'), `内容丢了：${markdown}`);
});

test('光标在表格内粘贴多个表格：每个都独立、各有且仅有一个表头', () => {
  const two = ONE_TABLE + '<table><tbody><tr><th>名称</th><th>说明</th></tr><tr><td>A</td><td>甲</td></tr></tbody></table>';
  const { shapes, markdown } = pasteIntoCaret(two, intoFirstCell);
  for (const shape of shapes) {
    assert.equal(shape.headerCount, 1, `有表格含 ${shape.headerCount} 个表头行：${markdown}`);
    assert.equal(shape.headerAt, 0, `表头不在首行：${markdown}`);
  }
  assert.ok(shapes.length >= 3, `应有原表 + 两个粘贴的表格，实际 ${shapes.length}：${markdown}`);
});

test('光标在表格外粘贴表格：行为不变（不因为我们改了落点而挪位置）', () => {
  const { shapes, markdown } = pasteIntoCaret(ONE_TABLE, editor => editor.commands.setTextSelection(1));
  for (const shape of shapes) {
    assert.equal(shape.headerCount, 1, `有表格含 ${shape.headerCount} 个表头行：${markdown}`);
  }
  assert.ok(shapes.length >= 2, `粘贴的表格没出现：${markdown}`);
});

test('往表格里粘贴普通文字：不触发「跳出表格」，仍然粘在单元格里', () => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {}, onLinkClick: () => {},
  });
  editor.commands.setContent('| 甲 | 乙 |\n|---|---|\n| 1 | 2 |\n', { contentType: 'markdown', emitUpdate: false });
  intoFirstCell(editor);
  editor.view.pasteHTML('<p>追加</p>');
  const markdown = editor.getMarkdown();
  const shapes = tableShapes(editor);
  editor.destroy();
  el.remove();
  assert.equal(shapes.length, 1, `纯文字粘贴不该多出表格：${markdown}`);
  assert.ok(markdown.includes('追加'), `文字没粘进去：${markdown}`);
  // 仍然在原表格内部（同一张表里多了一行/格内容）
  assert.equal(shapes[0].headerCount, 1, `表头被破坏：${markdown}`);
});

// ---- 表格表头唯一性（归一化兜底） ----------------------------------------
//
// 用户 2026-12-16 的补充观察，这条把整件事说清楚了：
//   「当时显示两个表头，如果我保存，重新打开，就变成一个表格了，感觉纯粹是渲染的问题」
//
// 也就是说：**Markdown 只能表达一个表头**。当时内存里是一个表格、两行都是
// `tableHeader`——ProseMirror 允许、GFM 表达不了的结构。渲染层照实画出两个表头；
// 一存盘第二行被写成数据行；重开就「正常」了。
//
// 所以修法不能只挡粘贴入口：任何路径造出这种结构都要当场归一化。见
// `src/webview/extensions/tableHeaderNormalize.ts`。

const TWO_HEADERS = [
  '<table><tbody>',
  '<tr><th>甲</th><th>乙</th></tr>',
  '<tr><th>术语</th><th>定义</th></tr>',
  '<tr><td>API</td><td>接口</td></tr>',
  '</tbody></table>',
].join('');

test('粘贴一个含两行表头的表格：只保留第一行表头，其余降级', () => {
  const { shapes, markdown } = pasteIntoCaret(TWO_HEADERS, editor => editor.commands.setTextSelection(1));
  for (const shape of shapes) {
    assert.equal(shape.headerCount, 1, `表格里还有 ${shape.headerCount} 个表头行：${markdown}`);
  }
  // 内容不能丢：第二行表头的文字要作为数据行留下来。
  assert.ok(markdown.includes('术语') && markdown.includes('API'), `内容丢了：${markdown}`);
});

test('没有任何表头的表格会被补出第一行表头（GFM 必须有表头）', () => {
  const noHeader = '<table><tbody><tr><td>API</td><td>接口</td></tr><tr><td>CLI</td><td>命令行</td></tr></tbody></table>';
  const { shapes } = pasteIntoCaret(noHeader, editor => editor.commands.setTextSelection(1));
  for (const shape of shapes) {
    assert.equal(shape.headerCount, 1, '每个表格都该有且仅有一个表头行');
  }
});

test('拖选整行粘进表格：表头被降级，替换当前行，不产生第二个表头', () => {
  const headerRow = '<tr><th>术语</th><th>定义</th></tr>';
  const { shapes, markdown } = pasteIntoCaret(headerRow, intoFirstCell);
  // 用户明确要「替换当前行」：合并进原表格，不应该是两个表格。
  assert.equal(shapes.length, 1, `不该多出表格：${markdown}`);
  assert.equal(shapes[0].headerCount, 1, `出现多个表头行：${markdown}`);
  assert.ok(markdown.includes('术语'), `粘贴内容丢了：${markdown}`);
});

// ---- 选区替换：不能因为处理表头而破坏覆盖范围 ----------------------------
//
// 用户 2026-12-16 第三次报的：「选择了四列一行的表格片段，复制到另一个表格相同的区域，
// 没有完整覆盖，表格乱了。但，两个表头没有出现。」
//
// 这条把第一版的修法否掉了：当时在 `handlePaste` 里自己重建 slice、自己
// `replaceSelection`、然后 `return true`——等于**接管了插入过程**，把 ProseMirror
// 的选区替换语义丢掉了。表头是没了，但复制粘贴的覆盖范围坏了。
//
// 修法改成 `transformPasted`：只改 slice，插入仍由 ProseMirror 做。

/** 造一个 2x2 的表格，返回 editor 与用它构造的选区辅助。 */
function tableEditor(markdown) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {}, onLinkClick: () => {},
  });
  editor.commands.setContent(markdown, { contentType: 'markdown', emitUpdate: false });
  return { editor, cleanup: () => { editor.destroy(); el.remove(); } };
}

test('选中整行粘贴同名行：覆盖范围正确，内容真的被替换', () => {
  const { editor, cleanup } = tableEditor('| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n');
  // 选中第二行（「1 | 2」那行）的整行，粘贴一行新数据。
  let cellPos = -1;
  let seen = 0;
  editor.state.doc.descendants((n, pos) => {
    if (n.type.name === 'tableCell') {
      seen += 1;
      if (seen === 1) cellPos = pos + 1; // 第 1 个数据格
    }
  });
  editor.commands.setTextSelection(cellPos);
  editor.view.pasteHTML('<tr><td>X</td><td>Y</td></tr>');
  const markdown = editor.getMarkdown();
  cleanup();

  assert.ok(markdown.includes('X') && markdown.includes('Y'), `新内容没粘进去：${markdown}`);
  assert.ok(!markdown.includes('| 1 |') && !markdown.includes('1 | 2'), `旧内容没被替换：${markdown}`);
  // 表格结构必须还在，且只有一个表头。
  const rows = markdown.split('\n').filter(line => line.trim().startsWith('|'));
  assert.ok(rows.length >= 3, `表格行数异常：${markdown}`);
});

test('粘贴整行不影响「表头唯一」这条不变量', () => {
  const { editor, cleanup } = tableEditor('| a | b |\n|---|---|\n| 1 | 2 |\n');
  let cellPos = -1;
  editor.state.doc.descendants((n, pos) => { if (cellPos < 0 && n.type.name === 'tableCell') cellPos = pos + 1; });
  editor.commands.setTextSelection(cellPos);
  editor.view.pasteHTML('<tr><th>H1</th><th>H2</th></tr>');
  const shapes = tableShapes(editor);
  cleanup();
  for (const shape of shapes) {
    assert.equal(shape.headerCount, 1, '表格里只能有一个表头行');
  }
});
