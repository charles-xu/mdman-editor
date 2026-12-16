/**
 * 探针：粘贴表格到已有表格上，不能产生「一个表格里两个表头」。
 *
 * ── 用户报的 ──
 *
 * 「从其他 markdown 复制一个表格，贴到现有表格上面，复制过来的内容第一行会使用表头
 * 的样式，结果就是一个表格，有两个表头了，并且第二个表头还在表格内部。」
 *
 * ── 为什么只能这样量 ──
 *
 * 第一次用 jsdom 复现，结果全是「通过」——后来发现那次能"复现"是我把选区设置写错了
 * （`TextSelection` 构造抛错，走了另一条路径）。jsdom 里的粘贴是手工拼的，与真实
 * 浏览器的 contenteditable 输入管线不是一回事。
 *
 * 所以改成：真实 Chromium + 真实 `ClipboardEvent`，并且**逐个试剪贴板 HTML 的形状**。
 * 不同 Markdown 编辑器复制出来的结构不一样（有没有 `<thead>`、外层有没有套 `<div>`/
 * `<p>`、有没有 `<colgroup>`、有没有 Fragment 注释），用户说的是「从其他 markdown
 * 复制」，形状未知——只有让每种形状都过一遍，才知道是哪种触发的。
 *
 * ── 判据 ──
 *
 * 按**每个表格恰好一个表头行、且在表格第一行**判，不按表格个数判——用户在意的正是
 * 「表头跑到表格内部」。
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DIST, finish, report, requireEnv, withBrowser } from './lib.mjs';

const options = {
  blankLines: 'preserve', imageFolder: 'assets', mermaidTheme: 'redux-color', mermaidLook: 'neo',
  fontFamily: '', fontSize: 0, lineHeight: 0, paragraphSpacing: 0,
  spellWords: [], spellFlag: [], minimalEditThreshold: 32768,
};

/**
 * 剪贴板 HTML 的真实变体。
 *
 * 每个变体都是「两个表格」，模拟用户从别处复制来的一大段内容。用户说贴到现有表格
 * **上面**，所以光标放在现有表格里（也是最容易触发合并的位置）。
 */
const VARIANTS = {
  '裸 table（无 thead）': [
    '<table><tbody><tr><th>术语</th><th>定义</th></tr><tr><td>API</td><td>接口</td></tr></tbody></table>',
    '<table><tbody><tr><th>名称</th><th>说明</th></tr><tr><td>A</td><td>甲</td></tr></tbody></table>',
  ].join(''),

  '带 thead': [
    '<table><thead><tr><th>术语</th><th>定义</th></tr></thead><tbody><tr><td>API</td><td>接口</td></tr></tbody></table>',
    '<table><thead><tr><th>名称</th><th>说明</th></tr></thead><tbody><tr><td>A</td><td>甲</td></tr></tbody></table>',
  ].join(''),

  '外层套 div': [
    '<div><table><tbody><tr><th>术语</th><th>定义</th></tr><tr><td>API</td><td>接口</td></tr></tbody></table></div>',
    '<div><table><tbody><tr><th>名称</th><th>说明</th></tr><tr><td>A</td><td>甲</td></tr></tbody></table></div>',
  ].join(''),

  '外层套 span': [
    '<span><table><tbody><tr><th>术语</th><th>定义</th></tr><tr><td>API</td><td>接口</td></tr></tbody></table></span>',
    '<span><table><tbody><tr><th>名称</th><th>说明</th></tr><tr><td>A</td><td>甲</td></tr></tbody></table></span>',
  ].join(''),

  '带 colgroup': [
    '<table><colgroup><col><col></colgroup><tbody><tr><th>术语</th><th>定义</th></tr><tr><td>API</td><td>接口</td></tr></tbody></table>',
    '<table><colgroup><col><col></colgroup><tbody><tr><th>名称</th><th>说明</th></tr><tr><td>A</td><td>甲</td></tr></tbody></table>',
  ].join(''),

  '带 Fragment 注释': '<!--StartFragment-->' + [
    '<table><tbody><tr><th>术语</th><th>定义</th></tr><tr><td>API</td><td>接口</td></tr></tbody></table>',
    '<table><tbody><tr><th>名称</th><th>说明</th></tr><tr><td>A</td><td>甲</td></tr></tbody></table>',
  ].join('') + '<!--EndFragment-->',

  '表格之间隔 <br>': [
    '<table><tbody><tr><th>术语</th><th>定义</th></tr><tr><td>API</td><td>接口</td></tr></tbody></table>',
    '<br>',
    '<table><tbody><tr><th>名称</th><th>说明</th></tr><tr><td>A</td><td>甲</td></tr></tbody></table>',
  ].join(''),

  '整段套一个 meta 结构': [
    '<meta charset="utf-8"><table><tbody><tr><th>术语</th><th>定义</th></tr><tr><td>API</td><td>接口</td></tr></tbody></table>',
    '<table><tbody><tr><th>名称</th><th>说明</th></tr><tr><td>A</td><td>甲</td></tr></tbody></table>',
  ].join(''),

  /**
   * 只有纯文本（Markdown 源码）。用户说的是「从**其他 markdown** 复制」——
   * 很多 Markdown 编辑器（包括 Typora 的源码模式）在剪贴板上只提供源码文本，
   * 而不是渲染后的 HTML 表格。这是与上面那些变体完全不同的解析路径。
   */
  '纯文本 markdown（两个表格）': [
    '| 术语 | 定义 |',
    '| --- | --- |',
    '| API | 接口 |',
    '',
    '| 名称 | 说明 |',
    '| --- | --- |',
    '| A | 甲 |',
  ].join('\n'),

  '纯文本 markdown（单表格）': [
    '| 术语 | 定义 |',
    '| --- | --- |',
    '| API | 接口 |',
  ].join('\n'),
};

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<link rel="stylesheet" href="${pathToFileURL(path.join(DIST, 'webview.css')).href}">
<style>body{margin:0;overflow:hidden;width:100%;height:100%}</style></head><body>
<div id="live-editor"></div>
<script>
window.acquireVsCodeApi = function () {
  let state;
  return {
    postMessage: function (message) {
      if (message && message.type === 'ready') {
        setTimeout(function () {
          window.dispatchEvent(new MessageEvent('message', { data: {
            type: 'init', protocolVersion: message.protocolVersion,
            viewGeneration: message.viewGeneration, documentVersion: 1,
            resourceBase: '', loss: null,
            options: ${JSON.stringify(options)},
            content: '# 表格\\n\\n| 甲 | 乙 |\\n|---|---|\\n| 1 | 2 |\\n',
          } }));
        }, 40);
      }
    },
    getState: function () { return state; },
    setState: function (value) { state = value; },
  };
};
</script>
<script type="module" src="${pathToFileURL(path.join(DIST, 'webview.js')).href}"></script>
</body></html>`;

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * 每个变体的期望形态：
 *   `html`  —— 剪贴板里有 HTML 表格，正确行为是**多出一个独立表格**（落点被挪到表外）；
 *   `plain` —— 只有纯文本（Markdown 源码），粘贴后变成普通段落，不产生表格；
 *   `merge` —— 剪贴板里是**纯数据行**（`<tr><td>`）。这是正常操作：合并进当前表格，
 *              不产生新表格，也**不应**被挪到表外。
 *
 * 三者分开声明，是因为「正确行为」本来就不同。拿同一把尺子去量，得到的全是假失败
 * ——这轮已经踩过两次（纯文本、数据行）。
 */
const EXPECTATIONS = {
  '纯文本 markdown（两个表格）': 'plain',
  '纯文本 markdown（单表格）': 'plain',
  '只复制一行 tr': 'merge',
  '只复制单元格 td': 'merge',
  // 拖选表格的一整行（可能是表头行）粘进另一表格，用户要的是「替换当前行」：
  // 表头必须被降级后合并进去，而不是挪到表外变成一个没有表头的孤儿表格。
  '只复制表头行': 'merge',
};

let failures = 0;

await withBrowser({ html, width: 1000, height: 700, label: 'paste-table' }, async ({ evaluate, waitFor }) => {
  await waitFor(`!!document.querySelector('.ProseMirror')`, { what: '编辑器挂载' });

  // 拿到底层 EditorView：直接读文档结构比解析 DOM class 准。
  // tiptap 把 Editor 实例挂在 contenteditable 元素的 `editor` 属性上
  // （@tiptap/core 里 `dom.editor = this`）。ProseMirror 的 view 在上面是
  // `editor.view`——它不可枚举，遍历 Object.keys 拿不到（实测会抓错）。
  requireEnv(
    await evaluate(`(() => {
      const el = document.querySelector('.ProseMirror');
      if (!el || !el.editor || !el.editor.view) return false;
      window.__mleEditor = el.editor;
      window.__mleView = el.editor.view;
      return true;
    })()`),
    '拿不到 EditorView（el.editor.view 不存在）'
  );


  // 从**本产品渲染结果**里复制：取页面上真实表格的 outerHTML。
  // 用户选中的是渲染后的表格，剪贴板里就是这一段 DOM 序列化，而不是手写的表格 HTML。
  const liveTableHtml = await evaluate(`(() => {
    const t = document.querySelector('.ProseMirror table');
    return t ? t.outerHTML : null;
  })()`);
  requireEnv(!!liveTableHtml, '页面上没有可复制的表格');
  console.log('  页面表格 HTML 片段：', JSON.stringify(liveTableHtml.slice(0, 200)));
  VARIANTS['复制本产品渲染的表格'] = liveTableHtml;

  /**
   * 拆解：本产品表格与手写表格的差别有两处——`<colgroup>` 与 `<th><p>…</p></th>`
   * 的段落包裹。逐项去掉，看是哪一项让粘贴路径产出「一个表格两个表头」。
   */
  const stripColgroup = html => html.replace(/<colgroup>[\s\S]*?<\/colgroup>/, '');
  const flattenPs = html => html.replace(/<(th|td)><p>([\s\S]*?)<\/p><\/\1>/g, '<$1>$2</$1>');
  VARIANTS['本产品表格 去 colgroup'] = stripColgroup(liveTableHtml);
  VARIANTS['本产品表格 th 内 p 压平'] = flattenPs(liveTableHtml);
  VARIANTS['本产品表格 两者都去'] = flattenPs(stripColgroup(liveTableHtml));

  // 一个手写单表格，作为「单表格」对照（前面的变体都是两个表格）
  // 复制**行**而不是整表：在渲染后的表格里拖选一整行，剪贴板里可能是 <tr> 而不是 <table>。
  VARIANTS['只复制一行 tr'] = '<tr><td>API</td><td>接口</td></tr>';
  VARIANTS['只复制表头行'] = '<tr><th>术语</th><th>定义</th></tr>';
  VARIANTS['只复制 tbody'] = '<tbody><tr><td>API</td><td>接口</td></tr><tr><td>CLI</td><td>命令行</td></tr></tbody>';
  VARIANTS['只复制单元格 td'] = '<td>API</td>';
  VARIANTS['单个手写表格'] = '<table><tbody><tr><th>术语</th><th>定义</th></tr><tr><td>API</td><td>接口</td></tr></tbody></table>';

  const variantNames = Object.keys(VARIANTS);
  for (const name of variantNames) {
    /**
     * 每个变体都从**同一初始状态**开始，否则前一次的粘贴会污染后一次。
     *
     * 重置走 `setContent` 而不是 `location.reload()`：reload 会重新走一遍 chunk
     * 加载，每个变体多等一两秒，八个变体就把探针拖成几十秒；而且 `__mleView`
     * 要重新抓。setContent 是产品自己也用的外部内容入口，等价且够快。
     */
    await evaluate(`(() => {
      const view = window.__mleView;
      const { EditorState } = view.state.constructor;
      // 用 slice 重建整篇：把文档换回初始那行表格。
      const doc = view.state.schema.nodeFromJSON({
        type: 'doc',
        content: [
          { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '表格' }] },
          {
            type: 'table',
            content: [
              { type: 'tableRow', content: [
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '甲' }] }] },
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '乙' }] }] },
              ] },
              { type: 'tableRow', content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '1' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '2' }] }] },
              ] },
            ],
          },
        ],
      });
      view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content).setMeta('addToHistory', false));
      return true;
    })()`);
    await sleep(80);

    const payload = VARIANTS[name];
    const plainOnly = name.startsWith('纯文本');
    // 包一层 try/catch：页面里的异常会让 evaluate 返回 undefined，那样报错信息
    // 就丢了（实测表现为「Cannot read properties of undefined」）。
    const pasted = await evaluate(`(() => {
      try {
        const view = window.__mleView;
        // 光标放进现有表格的第一个单元格
        let cell = -1;
        view.state.doc.descendants((n, pos) => { if (cell < 0 && n.type.name === 'tableCell') cell = pos + 1; });
        if (cell < 0) return { error: 'no-cell' };
        const $pos = view.state.doc.resolve(cell);
        const SEL = Object.getPrototypeOf(view.state.selection).constructor;
        view.dispatch(view.state.tr.setSelection(new SEL($pos)));
        view.focus();

        const dt = new DataTransfer();
        dt.setData('text/plain', ${JSON.stringify(payload)});
        // 「纯文本」变体只放 text/plain（模拟从别的 Markdown 编辑器复制源码），
        // 其余变体放 text/html（模拟从富文本/Excel 复制）。
        if (!${JSON.stringify(name.startsWith('纯文本'))}) {
          dt.setData('text/html', ${JSON.stringify(payload)});
        }
        const event = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
        return { ok: view.dom.dispatchEvent(event) };
      } catch (e) {
        return { error: String((e && e.stack) || e) };
      }
    })()`);
    requireEnv(pasted && !pasted.error, `变体「${name}」粘贴失败：${pasted && pasted.error}`);
    await sleep(500);

    const state = await evaluate(`(() => {
      const view = window.__mleView;
      const tables = [];
      view.state.doc.descendants(node => {
        if (node.type.name !== 'table') return;
        const rows = [];
        node.forEach(row => {
          let first = null;
          row.forEach(cell => { if (!first) first = cell.type.name; });
          rows.push(first);
        });
        tables.push(rows);
      });
      return { tables, text: view.state.doc.textContent };
    })()`);

    const headerCounts = state.tables.map(rows => rows.filter(k => k === 'tableHeader').length);
    const headerPositions = state.tables.map(rows => rows.findIndex(k => k === 'tableHeader'));
    const shapes = state.tables.map(rows => rows.map(k => (k === 'tableHeader' ? 'H' : 'r')).join(''));

    const oneHeaderEach = headerCounts.every(n => n === 1);
    const headerFirst = headerPositions.every(p => p === 0);

    /**
     * 判据分三层，缺一不可：
     *
     * 1. **结构对**：每个表格恰好一个表头行，且在首行。这是用户报的那条。
     * 2. **没被吞**：粘贴的表格必须多出来。纯文本变体是例外——它根本不是表格
     *    （见下面 EXPECTATIONS），粘贴后内容变成普通段落，不该要求表格数增加。
     * 3. **内容在**：粘贴的单元格文字还在，没有静默丢内容。
     *
     * 1 与 2 必须分开判：「一个表格、两个表头」两者都违反，但「表格没多出来、
     * 内容却变成了数据行」只违反第 2 条——这两种坏法修法不同，混在一起会看不出来。
     */
    const expected = EXPECTATIONS[name] ?? 'html';
    /**
     * 「内容还在」查**这个变体粘贴的内容**。不能统一查「API」：从本产品复制出来的
     * 那个变体，其表格内容是初始文档的「甲/乙/1/2」，根本没有「API」。
     * 按变体声明要查的词，才不会把正确的实现判成丢内容。
     *
     * `merge` 变体（纯数据行）查它自己那一行——`只复制一行 tr` 是 `API/接口`，
     * `只复制单元格 td` 只有 `API`。
     */
    const mustKeep = name.includes('本产品') ? ['甲', '乙']
      : name === '只复制单元格 td' ? ['API']
      : name === '只复制表头行' ? ['术语', '定义']
      : name === '只复制 tbody' ? ['API', '命令行']
      : ['API', '接口'];
    const kept = mustKeep.every(word => state.text.includes(word));
    const structureOk = oneHeaderEach && headerFirst;
    /**
     * 表格数该怎么变：
     *   `plain` —— 不产生表格，要求不变；
     *   `merge` —— 合并进原表格，要求**不变**（不是「必须多出来」！数据行不该跳出表格）；
     *   `html`  —— 落点被挪到表外，要求多出一个独立表格。
     */
    const grew = expected === 'html' ? state.tables.length >= 2 : state.tables.length === 1;
    const ok = structureOk && kept && grew;

    console.log(`  ${ok ? '✓' : '✗'} ${name.padEnd(22)} 表格=${state.tables.length} 形状=${JSON.stringify(shapes)}`);
    if (!ok) {
      const why = [];
      if (!structureOk) why.push('结构不对（有表格含多个表头行，或表头不在首行）');
      if (!grew) why.push('粘贴的表格没多出来（被并进原表格）');
      if (!kept) why.push('单元格内容丢了');
      failures += report(
        `「${name}」：${why.join('；')}`,
        false,
        `表头行数=${JSON.stringify(headerCounts)} 位置=${JSON.stringify(headerPositions)} 形状=${JSON.stringify(shapes)}`
      );
    }
  }
});

finish(failures);
