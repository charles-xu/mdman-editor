/**
 * 撤销回到删除前的光标位置（undoAnchor）。
 *
 * 回归的是用户报的：「删除了 mermaid 图片，Ctrl+Z 恢复，文档跳到开头了」。
 *
 * 根因是 prosemirror-history 用 `Selection.near(doc.resolve(被删范围的末端))` 决定
 * 撤销后的选区；整块删除时那个位置靠近文档开头，`near()` 解析成 1，随后的
 * `scrollIntoView()` 就把视图拉到顶部。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createEditor } = await import('../dist/test/realEditor.js');
const { applyExternalContent } = await import('../dist/test/externalContent.js');
const {
  rememberPreDeleteAnchor,
  undoRestoringAnchor,
  hasPreDeleteAnchor,
  clearPreDeleteAnchor,
} = await import('../dist/test/undoAnchor.js');

const filler = Array.from({ length: 60 }, (_, i) => `第 ${i} 段。`).join('\n\n');
const DOC = '# 标题\n\n' + filler + '\n\n```mermaid\ngraph LR\n  A --> B\n```\n\n' + filler + '\n';

/** 装载文档但不污染 undo 历史（真实应用也是这条路）。 */
function open() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {}, onLinkClick: () => {},
  });
  applyExternalContent(editor, DOC);
  return editor;
}

function findMermaid(editor) {
  let pos = -1;
  editor.state.doc.descendants((node, nodePos) => {
    if (node.type.name === 'mermaid') { pos = nodePos; return false; }
    return true;
  });
  return pos;
}

test('记住/清除锚点的状态机', () => {
  clearPreDeleteAnchor();
  assert.equal(hasPreDeleteAnchor(), false);
  const editor = open();
  const pos = findMermaid(editor);
  editor.commands.setTextSelection(pos + 1);
  rememberPreDeleteAnchor(editor);
  assert.equal(hasPreDeleteAnchor(), true);
  clearPreDeleteAnchor();
  assert.equal(hasPreDeleteAnchor(), false);
});

test('删整块后撤销：选区回到删除前的位置，不是文档开头', () => {
  const editor = open();
  const pos = findMermaid(editor);
  assert.ok(pos > 100, `mermaid 应在文档中部，实际 ${pos}`);

  // 光标停在图所在处（用户刚看完这里）
  editor.commands.setTextSelection(pos + 1);
  const wanted = editor.state.selection.from;
  rememberPreDeleteAnchor(editor);

  editor.commands.setNodeSelection(pos);
  editor.commands.deleteSelection();
  assert.ok(!editor.getMarkdown().includes('```mermaid'), '图没删掉');

  // 真实 Ctrl+Z：history 先执行，我们的钩子随后把选区放回去。
  editor.commands.undo();
  undoRestoringAnchor(editor);

  const after = editor.state.selection.from;
  assert.ok(after > 1, `撤销后选区落在 ${after}（1 = 文档开头）`);
  assert.ok(Math.abs(after - wanted) < 40, `撤销后 ${after} 离删除前 ${wanted} 太远`);
  assert.ok(editor.getMarkdown().includes('```mermaid'), '撤销后图应恢复');
});

test('锚点超出当前文档时宁可不改，也不夹到开头', () => {
  const editor = open();
  const pos = findMermaid(editor);
  editor.commands.setTextSelection(pos + 1);
  rememberPreDeleteAnchor(editor);

  // 构造一个「锚点远大于文档」的情形：把文档缩到很小。
  editor.commands.setContent('短', { contentType: 'markdown', emitUpdate: false });

  const before = editor.state.selection.from;
  const applied = undoRestoringAnchor(editor);
  assert.equal(applied, false, '锚点无效时不应声称已应用');
  assert.equal(editor.state.selection.from, before, '不应把选区夹到 1（那正是要修的 bug）');
});

test('没有锚点时是空操作（普通输入的撤销不该被干扰）', () => {
  const editor = open();
  clearPreDeleteAnchor();
  const before = editor.state.selection.from;
  assert.equal(undoRestoringAnchor(editor), false);
  assert.equal(editor.state.selection.from, before);
});
test('撤销同时恢复滚动位置（只恢复选区不够）', () => {
  // 回归：用户报「删图后 Ctrl+Z，文档跳到开头」。根因有两层 ——
  // history 把选区放在被删范围末端，且 undo 自带 scrollIntoView() 已经把容器
  // 滚到顶部；只把选区改回去，视图仍在顶部。
  const host = document.createElement('div');
  host.className = 'mle-host';
  document.body.appendChild(host);

  const editor = open();
  const pos = findMermaid(editor);
  editor.commands.setTextSelection(pos + 1);

  host.scrollTop = 4321;
  rememberPreDeleteAnchor(editor);

  editor.commands.setNodeSelection(pos);
  editor.commands.deleteSelection();

  // 模拟 undo 的 scrollIntoView 把容器滚到顶
  host.scrollTop = 0;
  undoRestoringAnchor(editor);

  assert.equal(host.scrollTop, 4321, `滚动位置没有恢复: ${host.scrollTop}`);
  host.remove();
});
