/**
 * Mermaid NodeView 的交互：默认预览，双击进入全窗口分屏编辑层，
 * 完成提交源码并关闭，取消丢弃修改；Esc 只关闭补全候选，不退出编辑层。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dom, openTestEditor } from './fixtures/editor.mjs';

const openEditor = (markdown = '```mermaid\ngraph LR\n  A --> B\n```\n') => {
  document.querySelectorAll('.mle-diagram-editor').forEach(node => node.remove());
  return openTestEditor(markdown);
};

function dblclick(wrap) {
  wrap.querySelector('.mle-mermaid-preview').dispatchEvent(
    new dom.window.MouseEvent('dblclick', { bubbles: true, cancelable: true })
  );
}

function editorOverlay() {
  return document.querySelector('.mle-diagram-editor');
}

function editorTextarea() {
  return editorOverlay()?.querySelector('.mle-diagram-editor-textarea');
}

function mermaidText(editor) {
  let found = null;
  editor.state.doc.forEach(node => {
    if (node.type.name === 'mermaid') found = node.textContent;
  });
  return found;
}

function pressEscape() {
  const event = new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  document.dispatchEvent(event);
  return event;
}

function clickButton(overlay, text) {
  const button = [...overlay.querySelectorAll('button')].find(node => node.textContent === text);
  assert.ok(button, `找不到按钮：${text}`);
  button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
}

test('mermaid 默认是预览态，源码收起', () => {
  const editor = openEditor();
  const wrap = editor.view.dom.querySelector('.mle-mermaid-wrap');
  assert.ok(wrap, '没找到 mermaid 容器');
  assert.ok(wrap.classList.contains('is-preview'), `默认应为预览态：${wrap.className}`);
  assert.ok(!wrap.classList.contains('is-editing'), '默认不应是编辑态');
  editor.destroy();
});

test('双击打开分屏编辑层，Esc 不关闭编辑层，完成才提交', () => {
  const editor = openEditor();
  const wrap = editor.view.dom.querySelector('.mle-mermaid-wrap');

  dblclick(wrap);
  const overlay = editorOverlay();
  assert.ok(overlay, '双击后应打开分屏编辑层');
  const textarea = editorTextarea();
  assert.ok(textarea, '应有源码输入框');
  assert.equal(textarea.value, 'graph LR\n  A --> B');

  textarea.value = 'graph TD\n  X --> Y';
  const event = pressEscape();
  assert.equal(event.defaultPrevented, true, 'Esc 应由编辑层认领');
  assert.ok(editorOverlay(), 'Esc 不应关闭编辑层');
  assert.equal(mermaidText(editor), 'graph LR\n  A --> B', 'Esc 不应提交修改');

  clickButton(overlay, '完成');
  assert.equal(editorOverlay(), null, '点完成才关闭编辑层');
  assert.equal(mermaidText(editor), 'graph TD\n  X --> Y', '完成应提交修改');
  assert.ok(wrap.classList.contains('is-preview'), '关闭后节点仍是预览态');
  editor.destroy();
});

test('Esc 关闭补全候选后不退出编辑层，连续按 Esc 也不退出', () => {
  const editor = openEditor();
  const wrap = editor.view.dom.querySelector('.mle-mermaid-wrap');
  dblclick(wrap);
  const overlay = editorOverlay();
  const textarea = editorTextarea();
  textarea.focus();
  textarea.value = 'sub';
  textarea.setSelectionRange(3, 3);
  textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(overlay.querySelector('.mle-diagram-suggest').hidden, false, '应弹出补全');
  const first = new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  textarea.dispatchEvent(first);
  assert.equal(first.defaultPrevented, true);
  assert.equal(overlay.querySelector('.mle-diagram-suggest').hidden, true, 'Esc 应关闭补全');
  assert.ok(editorOverlay(), '关闭补全后编辑层仍在');
  const second = new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  textarea.dispatchEvent(second);
  assert.ok(editorOverlay(), '再按 Esc 也不退出编辑层');
  clickButton(overlay, '取消');
  editor.destroy();
});

test('取消丢弃修改，文档不变', () => {
  const editor = openEditor();
  const wrap = editor.view.dom.querySelector('.mle-mermaid-wrap');
  dblclick(wrap);
  const overlay = editorOverlay();
  const textarea = editorTextarea();
  textarea.value = 'graph TD\n  changed --> no';
  clickButton(overlay, '取消');
  assert.equal(editorOverlay(), null);
  assert.equal(mermaidText(editor), 'graph LR\n  A --> B');
  editor.destroy();
});

test('完成提交修改并关闭', () => {
  const editor = openEditor();
  const wrap = editor.view.dom.querySelector('.mle-mermaid-wrap');
  dblclick(wrap);
  const overlay = editorOverlay();
  const textarea = editorTextarea();
  textarea.value = 'flowchart LR\n  A --> C';
  clickButton(overlay, '完成');
  assert.equal(editorOverlay(), null);
  assert.equal(mermaidText(editor), 'flowchart LR\n  A --> C');
  editor.destroy();
});

test('多张图：每次只打开一张，关闭后仍可编辑另一张', () => {
  const editor = openEditor('```mermaid\ngraph LR\n  A --> B\n```\n\n```mermaid\ngraph TD\n  C --> D\n```\n');
  const wraps = [...editor.view.dom.querySelectorAll('.mle-mermaid-wrap')];
  assert.equal(wraps.length, 2, '应有两张图');

  dblclick(wraps[0]);
  assert.ok(editorOverlay(), '第一张应打开编辑层');
  clickButton(editorOverlay(), '取消');
  assert.equal(editorOverlay(), null);

  dblclick(wraps[1]);
  assert.ok(editorOverlay(), '第二张应打开编辑层');
  assert.equal(editorTextarea().value, 'graph TD\n  C --> D');
  clickButton(editorOverlay(), '取消');
  assert.equal(editorOverlay(), null);
  editor.destroy();
});

test('没有图在编辑时，Esc 不被吞掉（要留给别的功能）', () => {
  const editor = openEditor('普通段落\n');
  const event = new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  editor.view.dom.dispatchEvent(event);
  assert.equal(event.defaultPrevented, false, '没图可关时不该吞 Esc');
  editor.destroy();
});

test('contentDOM 始终留在文档里（只是隐藏，不能移除）', () => {
  const editor = openEditor();
  const wrap = editor.view.dom.querySelector('.mle-mermaid-wrap');
  const code = wrap.querySelector('.mle-mermaid-source code');
  assert.ok(code, '预览态下源码元素也必须存在');
  assert.ok(wrap.contains(code), 'contentDOM 不能从 NodeView 里摘掉');
  editor.destroy();
});


test('plantuml 双击同样打开分屏编辑层', () => {
  document.querySelectorAll('.mle-diagram-editor').forEach(node => node.remove());
  const editor = openTestEditor('```plantuml\n@startuml\nAlice -> Bob\n@enduml\n```\n');
  const wrap = editor.view.dom.querySelector('.mle-plantuml-wrap');
  assert.ok(wrap, '没找到 plantuml 容器');
  wrap.querySelector('.mle-plantuml-preview').dispatchEvent(
    new dom.window.MouseEvent('dblclick', { bubbles: true, cancelable: true })
  );
  const overlay = editorOverlay();
  assert.ok(overlay, 'PlantUML 双击后应打开分屏编辑层');
  assert.match(overlay.querySelector('.mle-diagram-editor-title').textContent, /PlantUML/);
  assert.equal(editorTextarea().value, '@startuml\nAlice -> Bob\n@enduml');
  clickButton(overlay, '取消');
  assert.equal(editorOverlay(), null);
  editor.destroy();
});
