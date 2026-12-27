import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

installDom();

const { createEditor } = await import('../dist/test/realEditor.js');
const { diffTopBlocks, mapOldBlockIndex, applyExternalUpdate } = await import('../dist/test/externalUpdate.js');

test('顶层块 diff：前缀/后缀复用，中间用 LCS 对齐', () => {
  const diff = diffTopBlocks(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd']);
  assert.deepEqual(diff.changedNew, [1]);
  assert.deepEqual(diff.removedOld, [1]);
  assert.deepEqual(diff.matched, [[0, 0], [2, 2], [3, 3]]);
  assert.equal(mapOldBlockIndex(0, diff, 4), 0);
  assert.equal(mapOldBlockIndex(2, diff, 4), 2);
});

test('外部更新：保留阅读块、标记变化块并返回变化数量', () => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
  editor.commands.setContent('# 标题\n\n第一段\n\n第二段\n', { contentType: 'markdown', emitUpdate: false });
  let target = -1;
  editor.state.doc.descendants((node, pos) => {
    if (target < 0 && node.isText && node.text.includes('第二段')) target = pos + 1;
    return true;
  });
  editor.commands.setTextSelection(target);

  const result = applyExternalUpdate(editor, '# 标题\n\n新增段\n\n第一段\n\n第二段\n');
  assert.equal(result.changed, true);
  assert.equal(result.changedCount, 1, '只新增了一个块');
  assert.match(editor.getMarkdown(), /新增段/);
  const flashed = [...editor.view.dom.querySelectorAll('.mle-external-changed')].map(n => n.textContent);
  assert.ok(flashed.some(text => text.includes('新增段')), `应高亮新增块：${flashed}`);
  assert.equal(editor.state.selection.$from.parent.textContent, '第二段', '光标应仍落在原来的阅读块');
  editor.destroy();
});
