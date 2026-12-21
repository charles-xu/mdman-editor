/**
 * Formatting toolbar: DOM assembly, hide/show toggle, onHide callback, and
 * button click routing. Runs in jsdom (the toolbar is a plain DOM component,
 * no ProseMirror needed).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createToolbar, isToolbarHidden } = await import('../dist/test/toolbar.js');

function group(buttons) {
  return [{ name: '格式', buttons }];
}

test('工具栏渲染出按钮与提示', () => {
  const handle = createToolbar(group([
    { id: 'bold', label: 'B', hint: 'Ctrl+B', isActive: () => false, run: () => {} },
    { id: 'italic', label: 'I', hint: 'Ctrl+I', isActive: () => false, run: () => {} },
  ]), () => {});
  const btns = handle.el.querySelectorAll('.mle-tb-btn');
  assert.equal(btns.length, 2, '应渲染 2 个按钮');
  assert.equal(btns[0].getAttribute('data-id'), 'bold');
  assert.match(btns[0].getAttribute('data-tooltip') ?? '', /Ctrl\+B/, '悬停提示必须带快捷键');
  handle.dispose();
});

test('激活态：isActive=true 时按钮点亮', () => {
  let active = false;
  const handle = createToolbar(group([
    { id: 'b', label: 'B', hint: '', isActive: () => active, run: () => {} },
  ]), () => {});
  const btn = handle.el.querySelector('[data-id="b"]');
  assert.ok(!btn.classList.contains('is-active'), '初始不激活');
  active = true;
  handle.refresh();
  assert.ok(btn.classList.contains('is-active'), 'refresh 后点亮');
  handle.dispose();
});

test('点击按钮执行 run，且不禁用时放行', () => {
  let ran = 0;
  const handle = createToolbar(group([
    { id: 'b', label: 'B', hint: '', isActive: () => false, run: () => { ran++; } },
  ]), () => {});
  const btn = handle.el.querySelector('[data-id="b"]');
  btn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(ran, 1, '点击必须触发 run');
  handle.dispose();
});

test('隐藏按钮收起工具栏，onHide(true)；再 show 恢复', () => {
  let hidden = null;
  const handle = createToolbar(group([
    { id: 'b', label: 'B', hint: '', isActive: () => false, run: () => {} },
  ]), (h) => { hidden = h; });
  assert.ok(handle.isVisible(), '初始可见');
  const toggle = handle.el.querySelector('.mle-tb-toggle');
  toggle.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.ok(!handle.isVisible(), '点隐藏后不可见');
  assert.equal(hidden, true, 'onHide 收到 true');
  assert.equal(isToolbarHidden(handle.el), true, 'el 打了隐藏 class');
  handle.show();
  assert.ok(handle.isVisible(), 'show 恢复可见');
  assert.equal(hidden, false, 'onHide 收到 false');
  handle.dispose();
});

test('隐藏按钮的点击不冒泡到编辑器', () => {
  const clicks = [];
  const handle = createToolbar(group([
    { id: 'b', label: 'B', hint: '', isActive: () => false, run: () => {} },
  ]), () => {});
  handle.el.addEventListener('click', () => clicks.push('toolbar'));
  const toggle = handle.el.querySelector('.mle-tb-toggle');
  toggle.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  // toggle 自己 stopPropagation，不应触发 toolbar 容器监听
  assert.deepEqual(clicks, [], '隐藏按钮不应冒泡到工具栏容器');
  handle.dispose();
});

test('禁用按钮点击不执行 run', () => {
  let ran = 0;
  const handle = createToolbar(group([
    { id: 'b', label: 'B', hint: '', isActive: () => false, isDisabled: () => true, run: () => { ran++; } },
  ]), () => {});
  const btn = handle.el.querySelector('[data-id="b"]');
  btn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(ran, 0, '禁用按钮点击不应生效');
  handle.dispose();
});

/**
 * 用户报「工具栏在左侧，大屏幕的时候不怎么方便」：按钮整排贴窗口左边，而正文
 * 居中在 820px 的窄栏里，宽屏上两者之间隔着一大片空白。
 *
 * 结构是「居中行 + 行尾控件」两层，因为收起按钮的 `margin-left: auto` 会吃掉
 * 全部剩余空间，让 `justify-content: center` 完全失效（按钮又贴回左边）；把收起
 * 按钮一起居中，它又会把整排按钮挤偏。这里断言两层关系确实成立。
 */
test('按钮组包在居中行里，收起按钮在行外（否则 margin-left:auto 会让居中失效）', () => {
  const handle = createToolbar([
    { name: '格式', buttons: [{ id: 'bold', label: 'B', hint: '', isActive: () => false, run: () => {} }] },
    { name: '段落', buttons: [{ id: 'h1', label: 'H1', hint: '', isActive: () => false, run: () => {} }] },
  ], () => {});
  const row = handle.el.querySelector(':scope > .mle-tb-row');
  assert.ok(row, '必须有 .mle-tb-row 容器');
  const groups = row.querySelectorAll(':scope > .mle-tb-group');
  assert.equal(groups.length, 2, '按钮组必须都在居中行里');
  const toggle = handle.el.querySelector(':scope > .mle-tb-toggle');
  assert.ok(toggle, '找不到收起按钮');
  assert.ok(!row.contains(toggle), '收起按钮不能放进居中行，否则 margin-left:auto 会吃掉居中');
  // 按钮仍在原来的组里（别的样式与提示都挂在 .mle-tb-group 上）。
  assert.equal(groups[0].querySelector('[data-id="bold"]').textContent, 'B');
  handle.dispose();
});