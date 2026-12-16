/**
 * 探针：在单元格里选中文字 → 复制 → 粘进**另一个单元格**。
 *
 * ── 用户报的（2026-12-16）──
 *
 * 「如果我在单元格里复制内容，复制到另一个单元格里，注意不是复制单元格，而是里面的
 *  内容，内容不能复制过去，并且会在表格后面添加一个表格，且复制内容是此表格的表头」
 *
 * 三条症状分别对应三件应当独立判断的事：
 *   1. 目标单元格里**没有**出现被复制的文字（内容丢失）；
 *   2. 表格**后面**多出一个表格（落点错了）；
 *   3. 多出来的那个表格里，被复制的内容在**表头行**。
 *
 * ── 为什么必须用真键盘 ──
 *
 * 复制走的是浏览器自己的选区序列化，粘贴走的是 `ClipboardEvent` 的 `text/html`。
 * 用 `DataTransfer` 手工拼 HTML（`paste-table-header.mjs` 的做法）绕过了「本产品
 * 把一段选区序列化成什么 HTML」这一步——而这一步正是本缺陷的入口：单元格里的一段
 * 文字被序列化成 `<td>`/`<tr>` 包围的片段时，ProseMirror 解析出来就是一个**表格
 * 片段**，于是走了「粘贴整表」的分支，把落点挪到表外。
 *
 * 所以这里用 CDP 真实按键：`Input.insertText` 造选区 → `Ctrl+A`-式拖选 / Shift+方向 →
 * `Ctrl+C` → 点另一格 → `Ctrl+V`。剪贴板由 Chromium 自己填。
 *
 * ── 判据 ──
 *
 * 每条症状单独判，不合并。合在一起会把「内容没粘上」和「多出一个表」混成一条，
 * 修好一个就看不出来了。
 */
import { finish, report, requireEnv, webviewPage, withBrowser } from './lib.mjs';

const content = [
  '# 表格', '',
  '| 甲 | 乙 |', '| --- | --- |', '| 第一格内容 | 第二格内容 |', '| 第三格内容 | 第四格内容 |', '',
  '表格后面的正文。', '',
].join('\n');

const html = webviewPage({ content });

const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;

await withBrowser({ html, width: 1000, height: 700, label: 'cell-copy' }, async ({ evaluate, waitFor, click, drag, press }) => {
  await waitFor(`document.querySelectorAll('.mle-content table td').length >= 4`, { what: '表格挂载' });

  /**
   * 单元格里某段**文字**的屏幕矩形。
   *
   * 必须按文字节点量、不能按整个 `<td>` 量：`<td>` 填满整格，点它的中心还算在文字上，
   * 但拖选要精确落在字符边界上，否则选中的是「整格」而不是「格里的内容」。
   */
  const textRect = (row, col, needle) =>
    evaluate(`(() => {
      const row = document.querySelectorAll('.mle-content table tr')[${row}];
      const cell = row && row.querySelectorAll('td')[${col}];
      if (!cell) return null;
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      let node, range = null;
      while ((node = walker.nextNode())) {
        const at = node.data.indexOf(${JSON.stringify(needle)});
        if (at >= 0) { range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + ${needle.length}); break; }
      }
      if (!range) return null;
      const r = range.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    })()`);

  const shapes = () => evaluate(`(() => {
    const view = document.querySelector('.ProseMirror').editor.view;
    const tables = [];
    view.state.doc.descendants(node => {
      if (node.type.name !== 'table') return;
      const rows = [];
      node.forEach(row => {
        const kinds = [];
        row.forEach(cell => kinds.push(cell.type.name === 'tableHeader' ? 'H' : 'r'));
        rows.push(kinds.join(''));
      });
      tables.push(rows);
    });
    return { tables, text: view.state.doc.textContent };
  })()`);

  const before = await shapes();
  console.log('  初始表格形态：', JSON.stringify(before.tables));

  // ── 1. 选中「第一格内容」这几个字 ──
  const src = await textRect(1, 0, '第一格内容');
  requireEnv(src, '找不到源单元格里的文字');
  await click({ x: src.x + 1, y: src.y + src.h / 2 });
  await sleep(120);
  // 拖到文字末尾选中整段（模拟用户在格子里拖选一段文字）
  await drag({ x: src.x + 1, y: src.y + src.h / 2 }, { x: src.x + src.w - 1, y: src.y + src.h / 2 });
  await sleep(200);

  const selectionText = await evaluate(`(() => {
    const view = document.querySelector('.ProseMirror').editor.view;
    return view.state.doc.textBetween(view.state.selection.from, view.state.selection.to, '\\n');
  })()`);
  failures += report('真的选中了一段文字（不是整格）', selectionText.trim() === '第一格内容',
    `选中的是「${selectionText}」`);
  if (selectionText.trim() !== '第一格内容') finish(failures); // 后面都以选区成立为前提

  // ── 2. Ctrl+C ──
  await press('c', { modifiers: 2 /* Ctrl */, code: 'KeyC', windowsVirtualKeyCode: 67 });
  await sleep(250);

  // ── 3. 光标放进「第四格内容」，Ctrl+V ──
  const dst = await textRect(2, 1, '第四格内容');
  requireEnv(dst, '找不到目标单元格里的文字');
  await click({ x: dst.x + dst.w / 2, y: dst.y + dst.h / 2 });
  await sleep(150);
  await press('v', { modifiers: 2, code: 'KeyV', windowsVirtualKeyCode: 86 });
  await sleep(400);

  const after = await shapes();
  console.log('  粘贴后表格形态：', JSON.stringify(after.tables));

  // 把视图撑大一点，让「内容还在不在」看得准（标题文本里也含「表格」两字，用全字段判）。
  // 光标落在格内文字中间，粘贴结果是「第四」+「第一格内容」+「格内容」，所以按
  // 「目标格**包含**这段文字」判，不能按整格等于什么判。
  const dstCellText = await evaluate(`(() => {
    const view = document.querySelector('.ProseMirror').editor.view;
    let found = null;
    view.state.doc.descendants(node => {
      if (node.type.name !== 'tableCell' && node.type.name !== 'tableHeader') return;
      if (node.textContent.includes('第四')) found = node.textContent;
    });
    return found;
  })()`);

  console.log('  文档全文：', JSON.stringify(await evaluate("document.querySelector('.ProseMirror').editor.view.state.doc.textContent")));
  console.log('  目标格：', JSON.stringify(await evaluate("(() => { const v=document.querySelector('.ProseMirror').editor.view; let out=[]; v.state.doc.descendants(n => { if(n.type.name==='tableCell'||n.type.name==='tableHeader') out.push(n.type.name+':'+n.textContent); }); return out; })()")));
  // 症状 1：内容没进目标单元格。
  failures += report('被复制的内容出现在目标单元格里', !!dstCellText && dstCellText.includes('第一格内容'),
    `目标格现在的内容：「${dstCellText ?? '(找不到)'}」`);

  // 症状 2：表格数量变了（在表格后面多出一个表）。
  failures += report('表格个数没有变化', after.tables.length === before.tables.length,
    `粘贴前 ${before.tables.length} 个，粘贴后 ${after.tables.length} 个：${JSON.stringify(after.tables)}`);

  // 症状 3：多出来的表里，复制内容落在表头行。
  if (after.tables.length > before.tables.length) {
    const extra = after.tables[after.tables.length - 1];
    const inHeader = extra.length > 0 && extra[0].includes('H');
    failures += report('多出来的表格没有把复制内容当表头', !inHeader,
      `多出来的表形态：${JSON.stringify(extra)}`);
  }

  finish(failures);
});