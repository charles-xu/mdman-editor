import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

installDom();

const { createEditor } = await import('../dist/test/realEditor.js');
const { runLint, collectRelativeTargets } = await import('../dist/test/lint.js');

function open(markdown) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
  editor.commands.setContent(markdown, { contentType: 'markdown', emitUpdate: false });
  return editor;
}

test('标题跳级可一键修正，重复标题与占位内容会报告', () => {
  const editor = open('# 一\n\n### 三\n\n### 三\n\nTODO: 待补充\n');
  const issues = runLint(editor);
  const skip = issues.find(issue => issue.message.includes('标题跳级'));
  assert.ok(skip, `应报告标题跳级：${issues.map(i => i.message).join(' | ')}`);
  assert.equal(skip.fixLabel, '改为 H2');
  assert.ok(issues.some(issue => issue.message.includes('重复标题')));
  assert.ok(issues.some(issue => issue.message.includes('占位/待办')));

  skip.fix();
  const fixed = runLint(editor);
  assert.ok(!fixed.some(issue => issue.message.includes('标题跳级')), '修正后不应再有跳级');
  assert.match(editor.getMarkdown(), /^## 三/m, '跳级标题应改为 H2');
  editor.destroy();
});

test('空图片地址会被体检报告', () => {
  const editor = open('段落\n');
  const image = editor.schema.nodes.image.create({ src: '', alt: '图', title: null, width: null, height: null });
  const paragraph = editor.state.doc.child(0);
  editor.view.dispatch(editor.state.tr.insert(paragraph.nodeSize - 1, image));
  const issues = runLint(editor);
  assert.ok(issues.some(issue => issue.message.includes('图片地址为空')), `应报告空图片：${issues.map(i => i.message).join(' | ')}`);
  editor.destroy();
});

test('收集相对链接与图片路径，跳过外部 URL 与锚点', () => {
  const editor = open('文字 [文档](./docs/a.md) 与 [外链](https://example.com/x) 和 [锚点](#标题)\n\n![图](assets/a.png)\n');
  const targets = collectRelativeTargets(editor.state.doc);
  assert.deepEqual(targets.map(t => t.path).sort(), ['assets/a.png', './docs/a.md'].sort());
  editor.destroy();
});
