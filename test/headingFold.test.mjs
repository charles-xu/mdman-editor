import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dom, createEditor } from './fixtures/editor.mjs';
const { foldAllHeadings, unfoldAllHeadings, foldedPositions, refreshHeadingFold } =
  await import('../dist/test/headingFold.js');

function open(markdown, readOnlyEnabled = () => true) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  // 灌初始内容时不能处于只读，否则 ReadOnlyGuard 会把 setContent 拦下来。
  let seeding = true;
  const editor = createEditor(el, {
    mermaidTheme: 'default',
    mermaidLook: 'classic',
    readOnlyEnabled: () => !seeding && readOnlyEnabled(),
  }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
  editor.commands.setContent(markdown, { contentType: 'markdown', emitUpdate: false });
  seeding = false;
  refreshHeadingFold(editor);
  return editor;
}

test('点击标题折叠箭头隐藏下级章节，不改 Markdown', () => {
  const editor = open('# 一\n\n正文一\n\n## 1.1\n\n正文二\n\n# 二\n\n正文三\n');
  const markdown = editor.getMarkdown();
  const toggles = [...editor.view.dom.querySelectorAll('.mle-fold-toggle')];
  assert.equal(toggles.length, 3, '每个标题应有折叠箭头');

  toggles[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  const folded = [...editor.view.dom.querySelectorAll('.mle-folded')].map(el => el.textContent);
  assert.ok(folded.some(text => text.includes('1.1')), `应隐藏 1.1 标题：${folded}`);
  assert.ok(folded.some(text => text.includes('正文二')), '应隐藏 1.1 正文');
  assert.ok(!folded.some(text => text.includes('正文三')), '同级下一章不应被隐藏');
  assert.equal(editor.getMarkdown(), markdown, '折叠只影响显示，不改文档');
  editor.destroy();
});

test('折叠全部/展开全部，光标进入隐藏块自动展开', () => {
  const editor = open('# 一\n\n正文一\n\n## 1.1\n\n正文二\n');
  foldAllHeadings(editor);
  assert.equal(foldedPositions(editor.state).size, 2, '全部标题应折叠');
  assert.ok(editor.view.dom.querySelectorAll('.mle-folded').length > 0);

  unfoldAllHeadings(editor);
  assert.equal(foldedPositions(editor.state).size, 0);
  assert.equal(editor.view.dom.querySelectorAll('.mle-folded').length, 0);

  foldAllHeadings(editor);
  let target = -1;
  editor.state.doc.descendants((node, pos) => {
    if (target < 0 && node.isText && node.text.includes('正文二')) target = pos + 1;
    return true;
  });
  editor.commands.setTextSelection(target);
  assert.equal(foldedPositions(editor.state).size, 0, '光标进入后遮住该块的折叠应全部展开');
  assert.equal(editor.view.dom.querySelectorAll('.mle-folded').length, 0);
  editor.destroy();
});

test('编辑模式下不显示折叠箭头，折叠命令不生效', () => {
  const editor = open('# 一\n\n正文一\n\n## 1.1\n\n正文二\n', () => false);
  assert.equal(editor.view.dom.querySelectorAll('.mle-fold-toggle').length, 0, '编辑模式不该有折叠箭头');
  foldAllHeadings(editor);
  assert.equal(foldedPositions(editor.state).size, 0, '编辑模式下折叠全部应无效');
  assert.equal(editor.view.dom.querySelectorAll('.mle-folded').length, 0);
  editor.destroy();
});

test('切到只读才出现折叠箭头，退出只读清空折叠状态', () => {
  let readOnly = false;
  const editor = open('# 一\n\n正文一\n\n## 1.1\n\n正文二\n', () => readOnly);
  assert.equal(editor.view.dom.querySelectorAll('.mle-fold-toggle').length, 0);

  readOnly = true;
  refreshHeadingFold(editor);
  assert.equal(editor.view.dom.querySelectorAll('.mle-fold-toggle').length, 2, '只读模式应有折叠箭头');
  foldAllHeadings(editor);
  assert.equal(foldedPositions(editor.state).size, 2);
  assert.ok(editor.view.dom.querySelectorAll('.mle-folded').length > 0);

  readOnly = false;
  refreshHeadingFold(editor);
  assert.equal(foldedPositions(editor.state).size, 0, '退出只读必须清掉折叠状态');
  assert.equal(editor.view.dom.querySelectorAll('.mle-folded').length, 0);
  assert.equal(editor.view.dom.querySelectorAll('.mle-fold-toggle').length, 0);
  editor.destroy();
});
