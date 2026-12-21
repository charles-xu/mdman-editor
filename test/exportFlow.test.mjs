import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createEditor } = await import('../dist/test/realEditor.js');

function openMermaid() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
  editor.commands.setContent('```mermaid\ngraph LR\n  A --> B\n```\n', { contentType: 'markdown', emitUpdate: false });
  return editor;
}

/**
 * 回归：mermaid 默认只显示图，源码收起。
 * 之前源码常驻可见，用户报"代码不该默认露出来"。
 */
test('mermaid 默认是预览态，源码收起', () => {
  const editor = openMermaid();
  const wrap = editor.view.dom.querySelector('.mle-mermaid-wrap');
  assert.ok(wrap, '没找到 mermaid 容器');
  assert.ok(wrap.classList.contains('is-preview'), `默认应为预览态：${wrap.className}`);
  assert.ok(!wrap.classList.contains('is-editing'), '默认不应是编辑态');
  assert.ok(wrap.querySelector('.mle-mermaid-bar button'), '编辑态要有「完成」按钮');
  editor.destroy();
});

test('双击图切到编辑态，点完成回到预览态', async () => {
  const editor = openMermaid();
  const wrap = editor.view.dom.querySelector('.mle-mermaid-wrap');
  const preview = wrap.querySelector('.mle-mermaid-preview');

  preview.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  assert.ok(wrap.classList.contains('is-editing'), '双击后应进入编辑态');
  assert.ok(!wrap.classList.contains('is-preview'));

  wrap.querySelector('.mle-mermaid-bar button').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.ok(wrap.classList.contains('is-preview'), '点「完成」后应回到预览态');
  editor.destroy();
});

/*
 * Esc 不在这里测。旧版测试把 Esc 派发到 `wrap`，而真实浏览器里 keydown 的 target 是
 * 持有焦点的元素（contenteditable 根 = `view.dom`）——`wrap` 是它的后代，事件从根
 * 往**上**冒泡，永远不经过 `wrap`。那条路径不存在，所以测试是绿的而功能是坏的
 * （用户报「Esc 没作用，只能点完成」）。真实路径的断言在
 * `test/mermaidEscape.test.mjs`。
 */

test('contentDOM 始终留在文档里（只是隐藏，不能移除）', () => {
  // ProseMirror 靠 contentDOM 渲染节点内容；移除它会让节点画不出来。
  const editor = openMermaid();
  const wrap = editor.view.dom.querySelector('.mle-mermaid-wrap');
  const code = wrap.querySelector('.mle-mermaid-source code');
  assert.ok(code, '预览态下源码元素也必须存在');
  assert.ok(wrap.contains(code), 'contentDOM 不能从 NodeView 里摘掉');
  editor.destroy();
});
