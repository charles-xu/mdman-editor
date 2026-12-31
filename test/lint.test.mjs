import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { openTestEditor } from './fixtures/editor.mjs';
const { runLint, collectRelativeTargets } = await import('../dist/test/lint.js');

const open = markdown => openTestEditor(markdown);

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
  assert.ok(targets.every(t => t.to > t.pos), '每个目标都带出可高亮的结束位置');
  editor.destroy();
});

test('表格列数不一致带出问题行范围', () => {
  const editor = open('');
  const { schema } = editor;
  const p = text => schema.nodes.paragraph.create(null, text ? schema.text(text) : null);
  const c = (type, text) => schema.nodes[type].create(null, p(text));
  const table = schema.nodes.table.create(null, [
    schema.nodes.tableRow.create(null, [c('tableHeader', 'a'), c('tableHeader', 'b')]),
    schema.nodes.tableRow.create(null, [c('tableCell', '1'), c('tableCell', '2')]),
    schema.nodes.tableRow.create(null, [c('tableCell', '3')]),
  ]);
  // TipTap 的表格插件会自动补齐单元格；直接拿构造好的 doc 驱动体检。
  const fake = { state: { doc: schema.nodes.doc.create(null, [table]) }, view: { nodeDOM: () => null } };
  const issues = runLint(fake);
  const issue = issues.find(i => i.message.includes('表格列数不一致'));
  assert.ok(issue && issue.from !== undefined && issue.to !== undefined && issue.to > issue.from, '应带出问题行范围');
  assert.ok(fake.state.doc.textBetween(issue.from, issue.to).includes('3'), '范围应落在问题行');
  editor.destroy();
});

test('占位内容带出精确文本范围', () => {
  const editor = open('段落 TODO 后续文字\n');
  const issues = runLint(editor);
  const placeholder = issues.find(i => i.message.includes('占位/待办'));
  assert.ok(placeholder && placeholder.from !== undefined && placeholder.to !== undefined, '占位问题应带出精确范围');
  assert.equal(editor.state.doc.textBetween(placeholder.from, placeholder.to), 'TODO');
  editor.destroy();
});

test('列表与表格里的占位内容也精确到文本，不覆盖整块', () => {
  for (const markdown of ['- 第一项\n- TODO 在列表里\n', '| a | b |\n| --- | --- |\n| TODO | x |\n']) {
    const editor = open(markdown);
    const issues = runLint(editor);
    const placeholder = issues.find(i => i.message.includes('占位/待办'));
    assert.ok(placeholder && placeholder.from !== undefined && placeholder.to !== undefined, `应报告占位：${markdown}`);
    assert.equal(editor.state.doc.textBetween(placeholder.from, placeholder.to), 'TODO', `范围应只覆盖 TODO：${markdown}`);
    assert.equal(placeholder.inline, true);
    editor.destroy();
  }
});

test('标题问题只做块定位，不启用行内范围高亮', () => {
  const editor = open('# 一\n\n### 三\n');
  const skip = runLint(editor).find(i => i.message.includes('标题跳级'));
  assert.ok(skip);
  assert.ok(!skip.inline, '标题问题应与大纲跳转一致，只高亮标题块');
  editor.destroy();
});

test('修订删除的标题（整段 ~~...~~）不触发重复锚点，DOCX 导入不中止', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-lint-deleted-heading-'));
  try {
    const md = path.join(dir, 'doc.md');
    fs.writeFileSync(md, '# 标题\n\n## ~~DP_SPEC_数据使用_3~~\n\n## DP_SPEC_数据使用_3\n', 'utf8');
    const r = spawnSync(process.execPath, [path.resolve('resources/document-pipeline/scripts/lint.mjs'), md], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /结构自检通过/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('文档体检：内部锚点不存在、图表编号重复、表头重复与全空列', () => {
  const editor = open('# 一\n\n## 二\n\n[好](#二) [坏](#不存在)\n\n图1 标题\n\n图1 标题\n\n| 字段 | 字段 |  |\n| --- | --- | --- |\n| a | b |  |\n');
  const issues = runLint(editor);
  assert.ok(issues.some(i => i.message.includes('内部锚点不存在：#不存在')));
  assert.ok(issues.some(i => i.message.includes('图表编号重复：图1')));
  assert.ok(issues.some(i => i.message.includes('表头重复：「字段」')));
  assert.ok(issues.some(i => i.message.includes('第 3 列整列为空')));
  assert.ok(!issues.some(i => i.message.includes('内部锚点不存在：#二')), '有效锚点不应误报');
  editor.destroy();
});
