/**
 * 删除图表 / 公式，以及图表的放大查看层。
 *
 * 用户报的问题：删一张 mermaid 图要双击进编辑态再删文字，而语言标记在节点上、
 * 不在文字里，所以删完还留 ``` 围栏；公式同理，要双击进编辑再清空。
 *
 * 现在的分工：
 *   - 图：单击打开放大查看层（层内「删除图表」整块删），双击编辑源码，
 *     右键「删除图表」；无论哪条路径都连围栏一起删。
 *   - 公式：单击整块选中，Delete 删整块；双击改 LaTeX。
 *
 * 这里钉住：查看层的打开/关闭/删除、Esc 不误删、开关查看层不移动滚动位置、
 * 双击复位，以及整块删除后不留空围栏 / 空公式块。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createEditor } = await import('../dist/test/realEditor.js');
const { rememberPreDeleteAnchor, undoRestoringAnchor } = await import('../dist/test/undoAnchor.js');

function open(content) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {}, onLinkClick: () => {},
  });
  editor.commands.setContent(content, { contentType: 'markdown', emitUpdate: false });
  return editor;
}

/**
 * 打开文档但**不污染 undo 历史**。
 *
 * `commands.setContent` 会记一步 history，于是测试里按一次 Ctrl+Z 撤的是「装载文档」
 * 而不是用户的删除，文档直接变空、选区落到 1。真实应用走
 * `applyExternalContent`（addToHistory: false），撤销测试必须走同一条路。
 */
async function openWithExternalContent(content) {
  const { applyExternalContent } = await import('../dist/test/externalContent.js');
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {}, onLinkClick: () => {},
  });
  applyExternalContent(editor, content);
  return editor;
}

const MERMAID = '前文\n\n```mermaid\ngraph LR\n  A --> B\n```\n\n后文\n';
const MATH = '前文\n\n$$\na = b\n$$\n\n后文\n';

test('单击 mermaid 预览 → 打开放大查看层（并带上删除按钮）', async () => {
  const editor = open(MERMAID);
  const preview = editor.view.dom.querySelector('.mle-mermaid-preview');
  assert.ok(preview, '预览区不存在');
  // jsdom 不渲染 mermaid（没有 chunk 加载能力），这里注入一个假 SVG，
  // 因为查看层只在「真的有图」时才开——空图点开没有任何意义。
  preview.innerHTML = '<svg width="200" height="100" viewBox="0 0 200 100"></svg>';
  preview.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  await new Promise(resolve => setTimeout(resolve, 400));

  const viewer = document.querySelector('.mle-diagram-viewer');
  assert.ok(viewer, '单击没有打开放大层');
  const stageSvg = viewer.querySelector('.mle-diagram-stage svg');
  assert.ok(stageSvg, '放大层里没有图');
  // 尺寸必须来自图自身（viewBox / 编辑器里的渲染尺寸），而不是被压成 100%。
  const width = Number(stageSvg.getAttribute('width'));
  assert.ok(width >= 200, `放大层宽度 ${width} 小于编辑器里的渲染宽度 200`);

  // 删除入口就在查看层上，免得用户为了删图还得先关掉放大。
  const remove = viewer.querySelector('.mle-diagram-delete');
  assert.ok(remove, '查看层缺少删除按钮');
  remove.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.ok(!document.querySelector('.mle-diagram-viewer'), '删除后查看层应关闭');
  assert.ok(!editor.getMarkdown().includes('```'), '删除后围栏应一并消失');
});

test('放大层：Esc 关闭且不误删', async () => {
  const editor = open(MERMAID);
  const preview = editor.view.dom.querySelector('.mle-mermaid-preview');
  preview.innerHTML = '<svg width="200" height="100"></svg>';
  preview.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.ok(document.querySelector('.mle-diagram-viewer'));
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.ok(!document.querySelector('.mle-diagram-viewer'), 'Esc 没有关闭放大层');
  assert.ok(editor.getMarkdown().includes('```mermaid'), 'Esc 不应该删图');
});

test('mermaid 整块删除后不留 ``` 围栏', () => {
  const editor = open(MERMAID);
  // 选中整块用 NodeSelection 直接构造：这条测的是「删整块的结果」，不是选中
  // 手势本身（上一条已经钉住）。走 UI 点击会触发 mermaid 异步渲染，而 jsdom
  // 没有布局，那条路径的报错与本题无关。
  let pos = -1;
  editor.state.doc.descendants((node, nodePos) => {
    if (node.type.name === 'mermaid') { pos = nodePos; return false; }
    return true;
  });
  assert.ok(pos >= 0, '找不到 mermaid 节点');
  editor.commands.setNodeSelection(pos);
  editor.commands.deleteSelection();
  const markdown = editor.getMarkdown();
  assert.ok(!markdown.includes('```'), `围栏残留：${JSON.stringify(markdown)}`);
  assert.ok(!markdown.includes('graph LR'), '源码残留');
  assert.ok(markdown.includes('前文') && markdown.includes('后文'), '正文被误删');
});

test('双击 mermaid 仍然是编辑源码，不是删除', () => {
  const editor = open(MERMAID);
  const preview = editor.view.dom.querySelector('.mle-mermaid-preview');
  // 双击的第二次 click 带 detail=2，不能把选择切成整块盖掉编辑态。
  preview.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 2 }));
  const wrap = editor.view.dom.querySelector('.mle-mermaid-wrap');
  assert.ok(wrap, '节点没了');
  // mousedown detail>1 不应产生 NodeSelection。
  assert.notEqual(editor.state.selection.constructor.name.replace(/^_/, ''), 'NodeSelection');
});

test('公式整块删除后不留 $$ 空块', () => {
  const editor = open(MATH);
  let pos = -1;
  editor.state.doc.descendants((node, nodePos) => {
    if (node.type.name === 'blockMath') { pos = nodePos; return false; }
    return true;
  });
  assert.ok(pos >= 0, '找不到公式节点');
  editor.commands.setNodeSelection(pos);
  assert.equal(editor.state.selection.constructor.name.replace(/^_/, ''), 'NodeSelection');
  editor.chain().deleteSelection().run();
  const markdown = editor.getMarkdown();
  assert.ok(!markdown.includes('$$'), `公式残留：${JSON.stringify(markdown)}`);
  assert.ok(markdown.includes('前文') && markdown.includes('后文'), '正文被误删');
});
/**
 * 单击公式不再「整块选中」——删除现在在双击展开的源码面板里（与 mermaid 一致），
 * 所以单击没有需要表达的东西，而 force-select 会让用户只是看一眼公式时闪一次选中框。
 * 这里钉住「单击不改变选区」，同时钉住「面板里的删除按钮真的连 $$ 一起删」。
 */
test('单击公式不再整块选中（选区不被抢走）', () => {
  const editor = open(MATH);
  const node = editor.view.dom.querySelector('[data-type="block-math"]');
  assert.ok(node, '公式节点不存在');
  editor.commands.setTextSelection(1);
  node.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  assert.notEqual(
    editor.state.selection.constructor.name.replace(/^_/, ''),
    'NodeSelection',
    '单击不该产生整块选区'
  );
});

test('公式源码面板里的「删除公式」连 $$ 一起删', () => {
  const editor = open(MATH);
  const node = editor.view.dom.querySelector('[data-type="block-math"]');
  assert.ok(node, '公式节点不存在');
  node.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  const remove = editor.view.dom.querySelector('.mle-math-remove, .mle-source-remove');
  assert.ok(remove, '面板里必须有删除按钮');
  remove.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  remove.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  const markdown = editor.getMarkdown();
  assert.ok(!markdown.includes('$$'), `公式残留：${JSON.stringify(markdown)}`);
  assert.ok(markdown.includes('前文') && markdown.includes('后文'), '正文被误删');
});

test('放大层开关不改变编辑器滚动位置', async () => {
  const editor = open(MERMAID);
  // 真实应用里 `.mle-host` 由 main.ts 创建并负责滚动；这个测试只挂载编辑器，
  // 所以补一个同名的滚动容器。查看层按这个类名找回位置。
  const host = document.createElement('div');
  host.className = 'mle-host';
  document.body.appendChild(host);
  document.body.appendChild(editor.view.dom);

  // jsdom 没有布局，scrollTop 是普通属性；这里只钉住「我们没有主动改它」。
  host.scrollTop = 250;
  const preview = editor.view.dom.querySelector('.mle-mermaid-preview');
  preview.innerHTML = '<svg width="200" height="100" viewBox="0 0 200 100"></svg>';
  preview.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.ok(document.querySelector('.mle-diagram-viewer'), '查看层没打开');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.ok(!document.querySelector('.mle-diagram-viewer'), '查看层没关闭');
  assert.equal(host.scrollTop, 250, `滚动位置被改动: ${host.scrollTop}`);
  host.remove();
});

test('放大层：双击复位到初始缩放', async () => {
  const editor = open(MERMAID);
  const preview = editor.view.dom.querySelector('.mle-mermaid-preview');
  preview.innerHTML = '<svg width="200" height="100" viewBox="0 0 200 100"></svg>';
  preview.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  await new Promise(resolve => setTimeout(resolve, 400));
  const stage = document.querySelector('.mle-diagram-stage');
  assert.ok(stage, '查看层没打开');
  const initial = stage.style.transform;
  // 滚轮放大一格
  document.querySelector('.mle-diagram-viewer').dispatchEvent(
    new WheelEvent('wheel', { deltaY: -100, clientX: 100, clientY: 100, bubbles: true, cancelable: true })
  );
  assert.notEqual(stage.style.transform, initial, '滚轮没有缩放');
  document.querySelector('.mle-diagram-viewer').dispatchEvent(
    new MouseEvent('dblclick', { bubbles: true, cancelable: true })
  );
  assert.equal(stage.style.transform, initial, '双击没有复位');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
});

test('查看层点「删除图表」真的删掉（mousedown 不能先关掉按钮）', async () => {
  const editor = open(MERMAID);
  const preview = editor.view.dom.querySelector('.mle-mermaid-preview');
  preview.innerHTML = '<svg width="200" height="100" viewBox="0 0 200 100"></svg>';
  preview.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  await new Promise(resolve => setTimeout(resolve, 400));
  const viewer = document.querySelector('.mle-diagram-viewer');
  assert.ok(viewer, '查看层没打开');
  const remove = viewer.querySelector('.mle-diagram-delete');
  assert.ok(remove, '缺少删除按钮');

  // 真实点击顺序：mousedown 先于 click。之前 mousedown 的「点背景就关」
  // 会在 click 之前把按钮连同查看层一起移除，于是删除永远不生效。
  remove.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  assert.ok(document.querySelector('.mle-diagram-viewer'), 'mousedown 就把查看层关掉了');
  remove.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

  assert.ok(!document.querySelector('.mle-diagram-viewer'), '删除后查看层应关闭');
  const markdown = editor.getMarkdown();
  assert.ok(!markdown.includes('```'), `围栏残留：${JSON.stringify(markdown)}`);
  assert.ok(!markdown.includes('graph LR'), '图表源码残留');
});

test('放大层：点图周围的空白不关闭（只有舞台外才关）', async () => {
  const editor = open(MERMAID);
  const preview = editor.view.dom.querySelector('.mle-mermaid-preview');
  preview.innerHTML = '<svg width="200" height="100" viewBox="0 0 200 100"></svg>';
  preview.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  await new Promise(resolve => setTimeout(resolve, 400));
  const viewer = document.querySelector('.mle-diagram-viewer');
  assert.ok(viewer, '查看层没打开');

  // 点舞台容器（图的留白区）——之前会被当成「点背景」而关闭。
  const stage = viewer.querySelector('.mle-diagram-stage');
  stage.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  assert.ok(document.querySelector('.mle-diagram-viewer'), '点图周围空白不应关闭');

  // 点真正的背景（overlay 自身）仍然关闭。
  viewer.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  assert.ok(!document.querySelector('.mle-diagram-viewer'), '点背景应当关闭');
});

test('删除块后 Undo 回到删除前的位置，而不是文档开头', async () => {
  const editor = await openWithExternalContent(MERMAID);
  let pos = -1;
  editor.state.doc.descendants((node, nodePos) => {
    if (node.type.name === 'mermaid') { pos = nodePos; return false; }
    return true;
  });
  assert.ok(pos >= 0, '找不到 mermaid 节点');
  // 光标停在删除位置附近
  editor.commands.setTextSelection(pos + 1);
  const before = editor.state.selection.from;

  rememberPreDeleteAnchor(editor);
  editor.commands.setNodeSelection(pos);
  editor.commands.deleteSelection();
  // 真实路径：Ctrl+Z 由 history 先执行（选区落在被删范围末端），随后
  // undoRestoringAnchor 把选区放回删除前的位置。修复前这里总是 1。
  editor.commands.undo();
  undoRestoringAnchor(editor);
  const after = editor.state.selection.from;
  assert.ok(after > 1, `Undo 后选区落在 ${after}（1 = 文档开头）`);
  assert.ok(Math.abs(after - before) < 40, `Undo 后选区 ${after} 离删除前 ${before} 太远`);
});
