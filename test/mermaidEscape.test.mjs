/**
 * Mermaid NodeView：默认预览态、双击展开源码、Esc / 完成 收起。
 *
 * ── 为什么这里的 Esc 要派发到 `editor.view.dom`，不是派发到 `wrap` ──
 *
 * 回归（用户报「双击图改源码，提示写着 Esc 完成，但 Esc 没作用，只能点完成」）：
 * 旧实现把 keydown 监听挂在 NodeView 的 `dom`（`.mle-mermaid-wrap`）上。真实浏览器
 * 里 keydown 的 target 是**持有焦点的元素**，而进入编辑态时
 * `editor.commands.focus()` 把焦点给了 contenteditable 根（`view.dom`）；
 * `wrap` 是它的**后代**，事件从根往**上**冒泡，永远不经过 `wrap`。所以那个监听
 * 一次都没触发过。
 *
 * 旧测试把 Esc 直接派发到 `wrap`，绕过了真实冒泡路径——那条路径在浏览器里根本
 * 不存在，所以测试是绿的而功能是坏的。这组测试改成派发到 `view.dom`：如果哪天有人
 * 又把监听挂回 NodeView 的 dom 上，这里立刻会红。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createEditor, editingMermaidCount } = await import('../dist/test/realEditor.js');

function openEditor(markdown = '```mermaid\ngraph LR\n  A --> B\n```\n') {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
  editor.commands.setContent(markdown, { contentType: 'markdown', emitUpdate: false });
  return editor;
}

/** 真实按键的目标：焦点元素。焦点在 contenteditable 根上。 */
function pressEscape(editor) {
  const event = new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  editor.view.dom.dispatchEvent(event);
  return event;
}

function dblclick(wrap) {
  wrap.querySelector('.mle-mermaid-preview').dispatchEvent(
    new dom.window.MouseEvent('dblclick', { bubbles: true, cancelable: true })
  );
}

test('mermaid 默认是预览态，源码收起', () => {
  const editor = openEditor();
  const wrap = editor.view.dom.querySelector('.mle-mermaid-wrap');
  assert.ok(wrap, '没找到 mermaid 容器');
  assert.ok(wrap.classList.contains('is-preview'), `默认应为预览态：${wrap.className}`);
  assert.ok(!wrap.classList.contains('is-editing'), '默认不应是编辑态');
  assert.ok(wrap.querySelector('.mle-mermaid-bar button'), '编辑态要有「完成」按钮');
  editor.destroy();
});

test('双击进入编辑态；Esc 派发到真实按键目标（view.dom）也能收起', () => {
  const editor = openEditor();
  const wrap = editor.view.dom.querySelector('.mle-mermaid-wrap');

  dblclick(wrap);
  assert.ok(wrap.classList.contains('is-editing'), '双击后应进入编辑态');
  assert.ok(!wrap.classList.contains('is-preview'));
  assert.equal(editingMermaidCount(), 1, '编辑态应登记在册');

  // 关键：target 是焦点元素，不是 wrap。旧实现在这里失败。
  const event = pressEscape(editor);
  assert.ok(wrap.classList.contains('is-preview'), 'Esc 后应回到预览态');
  assert.equal(editingMermaidCount(), 0, '收起后应注销登记');
  assert.equal(event.defaultPrevented, true, '真的收起了才吞掉 Esc');
  editor.destroy();
});

test('Esc 事件的目标确实是 contenteditable 根，而不是 NodeView 的 dom', () => {
  // 这条是给未来的自己看的：如果哪天 PM 把焦点放进内容区，上面的派发方式就该跟着改。
  const editor = openEditor();
  const wrap = editor.view.dom.querySelector('.mle-mermaid-wrap');
  dblclick(wrap);
  const viewDom = editor.view.dom;
  assert.ok(viewDom.contains(wrap), 'wrap 是 view.dom 的后代');
  assert.equal(viewDom.getAttribute('contenteditable'), 'true', '焦点所在的是 contenteditable 根');
  // 冒泡方向：从 view.dom 往上。wrap 在下游，挂在它上面的监听收不到。
  let reachedWrap = false;
  const spy = () => { reachedWrap = true; };
  wrap.addEventListener('keydown', spy);
  pressEscape(editor);
  wrap.removeEventListener('keydown', spy);
  assert.equal(reachedWrap, false, 'wrap 收不到从 view.dom 冒泡的按键（这就是旧实现失效的原因）');
  editor.destroy();
});

test('多张图：Esc 只关掉光标所在的那一张', () => {
  const editor = openEditor('```mermaid\ngraph LR\n  A --> B\n```\n\n```mermaid\ngraph TD\n  C --> D\n```\n');
  const wraps = [...editor.view.dom.querySelectorAll('.mle-mermaid-wrap')];
  assert.equal(wraps.length, 2, '应有两张图');

  dblclick(wraps[0]);
  dblclick(wraps[1]);
  assert.equal(editingMermaidCount(), 2, '两张都开着');
  assert.ok(wraps[0].classList.contains('is-editing') && wraps[1].classList.contains('is-editing'));

  // 把光标放进第一张图的源码里，再按 Esc。
  let firstPos = -1;
  editor.state.doc.forEach((node, pos) => {
    if (node.type.name === 'mermaid' && firstPos < 0) firstPos = pos;
  });
  editor.commands.setTextSelection(firstPos + 1);
  pressEscape(editor);

  assert.ok(wraps[0].classList.contains('is-preview'), '光标所在那张应被收起');
  assert.ok(wraps[1].classList.contains('is-editing'), '另一张不该被动');
  assert.equal(editingMermaidCount(), 1);
  editor.destroy();
});

test('没有图在编辑时，Esc 不被吞掉（要留给别的功能）', () => {
  const editor = openEditor('普通段落\n');
  const event = pressEscape(editor);
  assert.equal(event.defaultPrevented, false, '没图可关时不该吞 Esc');
  assert.equal(editingMermaidCount(), 0);
  editor.destroy();
});

test('点「完成」同样收起，并注销登记', () => {
  const editor = openEditor();
  const wrap = editor.view.dom.querySelector('.mle-mermaid-wrap');
  dblclick(wrap);
  assert.equal(editingMermaidCount(), 1);
  wrap.querySelector('.mle-mermaid-bar button').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.ok(wrap.classList.contains('is-preview'), '点「完成」后应回到预览态');
  assert.equal(editingMermaidCount(), 0, '点完成也要注销（否则 Esc 会去关一个不存在的图）');
  editor.destroy();
});

test('NodeView 被销毁后，Esc 不会去找那张已经不存在的图', () => {
  const editor = openEditor();
  const wrap = editor.view.dom.querySelector('.mle-mermaid-wrap');
  dblclick(wrap);
  assert.equal(editingMermaidCount(), 1);

  // 把整段内容换掉：旧 NodeView 被销毁。
  editor.commands.setContent('换成别的段落\n', { contentType: 'markdown', emitUpdate: false });
  assert.equal(editingMermaidCount(), 0, '销毁时必须从登记表里摘掉');
  const event = pressEscape(editor);
  assert.equal(event.defaultPrevented, false, '没有图在编辑，不该吞 Esc');
  editor.destroy();
});

test('contentDOM 始终留在文档里（只是隐藏，不能移除）', () => {
  // ProseMirror 靠 contentDOM 渲染节点内容；移除它会让节点画不出来。
  const editor = openEditor();
  const wrap = editor.view.dom.querySelector('.mle-mermaid-wrap');
  const code = wrap.querySelector('.mle-mermaid-source code');
  assert.ok(code, '预览态下源码元素也必须存在');
  assert.ok(wrap.contains(code), 'contentDOM 不能从 NodeView 里摘掉');
  editor.destroy();
});
