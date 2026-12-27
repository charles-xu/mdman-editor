import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createEditor } = await import('../dist/test/realEditor.js');
const { collectDocFigures } = await import('../dist/test/figureNumbering.js');
const { extractFigureEntries, applyFigureNumbering } = await import('../dist/test/figure-numbering.js');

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

test('编辑区给 Mermaid 图与表格自动编号，并渲染图目录/表目录', () => {
  const md = '# 设计\n\n```mermaid\ngraph LR\n  A --> B\n```\n\n| 字段 | 说明 |\n| --- | --- |\n| id | 主键 |\n\n[figures]\n\n[tables]\n';
  const editor = open(md);
  const labels = [...editor.view.dom.querySelectorAll('.mle-fig-label')].map(el => el.textContent);
  assert.ok(labels.some(text => text.startsWith('图 1')), `应显示图 1 编号：${labels}`);
  assert.ok(labels.some(text => text.startsWith('表 1')), `应显示表 1 编号：${labels}`);
  const blocks = [...editor.view.dom.querySelectorAll('.mle-fig-list-block')];
  assert.equal(blocks.length, 2, '应渲染图目录与表目录块');
  assert.match(blocks[0].textContent, /图目录[\s\S]*图 1 · graph LR/);
  assert.match(blocks[1].textContent, /表目录[\s\S]*表 1 · 字段 \/ 说明/);
  const entries = collectDocFigures(editor.state.doc);
  assert.equal(entries.filter(e => e.kind === 'figure').length, 1);
  assert.equal(entries.filter(e => e.kind === 'table').length, 1);
  assert.match(editor.getMarkdown(), /\[figures\]/, '图目录标记应原样序列化');
  assert.match(editor.getMarkdown(), /\[tables\]/, '表目录标记应原样序列化');
  editor.destroy();
});

test('Word 导出辅助：表上图下标题、独立图片、图目录与引用解析', () => {
  const source = '# 标题\n\n```mermaid\ngraph LR\nA-->B\n```\n\n图: 系统架构\n\n表: 字段说明\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n![架构](assets/a.png)\n\n图: 部署图\n\n见 {{图:系统架构}}、{{表:字段说明}}、{{图:部署图}}。\n\n[figures]\n\n[tables]\n';
  const entries = extractFigureEntries(source);
  assert.deepEqual(entries.map(e => `${e.kind}${e.index}:${e.detail}`), ['figure1:系统架构', 'table1:字段说明', 'figure2:部署图']);
  const withImages = source.replace(/```mermaid[\s\S]*?```/, '![图](assets/f1.png)');
  const out = applyFigureNumbering(withImages, source);
  assert.match(out, /表 1 字段说明\n\n\| a \| b \|/);
  assert.match(out, /!\[图\]\(assets\/f1\.png\)\n\n图 1 系统架构/);
  assert.match(out, /!\[架构\]\(assets\/a\.png\)\n\n图 2 部署图/);
  assert.match(out, /见 图 1、表 1、图 2。/);
  assert.match(out, /\*\*图目录\*\*[\s\S]*图 1 · 系统架构[\s\S]*图 2 · 部署图/);
  assert.match(out, /\*\*表目录\*\*[\s\S]*表 1 · 字段说明/);
  assert.ok(!out.includes('[figures]') && !out.includes('[tables]'), '标记应被替换');
});

test('图表标题：表上、图下，图目录优先用标题', () => {
  const md = '# 设计\n\n```mermaid\ngraph LR\n  A --> B\n```\n\n图: 系统架构\n\n表: 字段说明\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n[figures]\n';
  const editor = open(md);
  const labels = [...editor.view.dom.querySelectorAll('.mle-fig-label')].map(el => el.textContent);
  assert.ok(labels.every(text => !text.includes('图 1') && !text.includes('表 1')), '有标题时不再显示独立编号标签');
  const captions = [...editor.view.dom.querySelectorAll('.mle-fig-caption')];
  assert.equal(captions.length, 2, '应有图标题与表标题');
  assert.equal(captions[0].querySelector('.mle-fig-caption-label').textContent, '图 1');
  assert.match(captions[0].textContent, /系统架构/);
  assert.equal(captions[1].querySelector('.mle-fig-caption-label').textContent, '表 1');
  assert.match(editor.view.dom.querySelector('.mle-fig-list-block').textContent, /图 1 · 系统架构/);
  assert.match(editor.getMarkdown(), /图: 系统架构/);
  assert.match(editor.getMarkdown(), /表: 字段说明/);
  editor.destroy();
});

test('点击「＋标题」给图表插入标题块', () => {
  const editor = open('```mermaid\ngraph LR\n  A --> B\n```\n\n正文\n');
  const add = editor.view.dom.querySelector('.mle-fig-add-caption');
  assert.ok(add, '无标题时应显示添加标题按钮');
  add.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  const caption = editor.view.dom.querySelector('.mle-fig-caption');
  assert.ok(caption, '点击后应插入标题块');
  assert.equal(caption.querySelector('.mle-fig-caption-label').textContent, '图 1');
  assert.match(editor.getMarkdown(), /图:/, '标题块应序列化为图: 行');
  editor.destroy();
});

test('独立图片段落参与图编号；正文引用显示为图号并可解析', () => {
  const md = '![架构](assets/a.png)\n\n图: 架构图\n\n```mermaid\ngraph LR\n  A --> B\n```\n\n图: 流程图\n\n见表 {{表:字段}} 与 {{图:架构图}}、{{图:流程图}}、{{图:不存在}}。\n\n表: 字段\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n';
  const editor = open(md);
  const labels = [...editor.view.dom.querySelectorAll('.mle-fig-label')].map(el => el.textContent);
  assert.ok(labels.every(text => !text.includes('图 1') && !text.includes('图 2')), '有标题的图不应显示占位标签');
  const refs = [...editor.view.dom.querySelectorAll('.mle-fig-ref')];
  assert.deepEqual(refs.map(el => el.textContent), ['表 1', '图 1', '图 2', '图 ?']);
  assert.ok(refs[3].classList.contains('is-missing'), '找不到目标应显示缺失样式');
  assert.match(editor.getMarkdown(), /\{\{图:架构图\}\}/, '引用应原样序列化');
  editor.destroy();
});

test('点击「＋标题」后占位标签立即消失（原地变成可编辑标题）', () => {
  const editor = open('表: \n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n');
  // Empty caption block already counts as a caption: no duplicate placeholder.
  assert.equal(editor.view.dom.querySelectorAll('.mle-fig-label').length, 0, '已有标题块时不再显示占位编号');
  assert.ok(editor.view.dom.querySelector('.mle-fig-caption'), '应显示标题编辑行');
  editor.destroy();

  const table = open('| a | b |\n| --- | --- |\n| 1 | 2 |\n');
  const add = table.view.dom.querySelector('.mle-fig-add-caption');
  assert.ok(add);
  add.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(table.view.dom.querySelectorAll('.mle-fig-label').length, 0, '点击添加标题后占位标签应立即消失');
  assert.equal(table.view.dom.querySelectorAll('.mle-fig-caption').length, 1, '只出现一个标题编辑行');
  table.destroy();
});

test('输入 {{ 打开引用选择器时不会残留多余的 }', async () => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  let opened = 0;
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
    onFigureRefPicker: () => { opened += 1; },
  });
  editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
  editor.commands.focus('start');
  for (const ch of '{{') {
    const { from, to } = editor.state.selection;
    const consumed = editor.view.someProp('handleTextInput', f =>
      f(editor.view, from, to, ch, () => editor.state.tr.insertText(ch, from, to))
    );
    if (!consumed) editor.view.dispatch(editor.state.tr.insertText(ch, from, to));
  }
  assert.equal(opened, 1, '输入 {{ 应打开选择器');
  assert.equal(editor.state.doc.textContent, '', `不应残留多余的括号：${JSON.stringify(editor.state.doc.textContent)}`);
  editor.destroy();
});
