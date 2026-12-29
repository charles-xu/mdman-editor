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

test('工具栏渲染出按钮与提示，最后一个按钮是隐藏工具栏', () => {
  const handle = createToolbar(group([
    { id: 'bold', label: 'B', hint: 'Ctrl+B', isActive: () => false, run: () => {} },
    { id: 'italic', label: 'I', hint: 'Ctrl+I', isActive: () => false, run: () => {} },
  ]), () => {});
  const btns = handle.el.querySelectorAll('.mle-tb-btn');
  assert.equal(btns.length, 3, '应渲染 2 个格式按钮 + 隐藏按钮');
  assert.equal(btns[0].getAttribute('data-id'), 'bold');
  assert.equal(btns[2].getAttribute('data-id'), 'hide-toolbar', '隐藏按钮必须排在最后');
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
  const toggle = handle.el.querySelector('.mle-tb-hide');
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
  const toggle = handle.el.querySelector('.mle-tb-hide');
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
 * 整排按钮（含最后一个「隐藏」）都放在居中的 `.mle-tb-row` 里。
 */
test('隐藏按钮在居中行内且排最后，所有按钮组都在居中行里', () => {
  const handle = createToolbar([
    { name: '格式', buttons: [{ id: 'bold', label: 'B', hint: '', isActive: () => false, run: () => {} }] },
    { name: '段落', buttons: [{ id: 'h1', label: 'H1', hint: '', isActive: () => false, run: () => {} }] },
  ], () => {});
  const row = handle.el.querySelector(':scope > .mle-tb-row');
  assert.ok(row, '必须有 .mle-tb-row 容器');
  const groups = row.querySelectorAll(':scope > .mle-tb-group');
  assert.equal(groups.length, 3, '2 个格式组 + 隐藏按钮组都必须在居中行里');
  const hide = row.querySelector('.mle-tb-hide');
  assert.ok(hide, '找不到隐藏按钮');
  const buttons = row.querySelectorAll('.mle-tb-btn');
  assert.equal(buttons[buttons.length - 1], hide, '隐藏按钮必须是最后一个按钮');
  assert.equal(handle.el.querySelector(':scope > .mle-tb-toggle'), null, '行尾不应再有独立的 ▾ 收起按钮');
  // 按钮仍在各自的组里（样式与提示都挂在 .mle-tb-group 上）。
  assert.equal(groups[0].querySelector('[data-id="bold"]').textContent, 'B');
  handle.dispose();
});

test('隐藏按钮提示使用传入的当前快捷键（自定义后跟着变）', () => {
  const def = createToolbar([], () => {});
  assert.match(def.el.querySelector('.mle-tb-hide').getAttribute('data-tooltip'), /Ctrl\+Alt\+H/);
  def.dispose();

  const custom = createToolbar([], () => {}, true, 'Ctrl+Alt+J');
  const tip = custom.el.querySelector('.mle-tb-hide').getAttribute('data-tooltip');
  assert.match(tip, /Ctrl\+Alt\+J/);
  assert.doesNotMatch(tip, /Ctrl\+Alt\+H/, '旧默认键位不应再出现在提示里');
  custom.dispose();
});

test('带 icon 的按钮显示图标而非文字，提示与 aria-label 仍保留名称', () => {
  const handle = createToolbar(group([
    {
      id: 'bold',
      label: '加粗',
      icon: '<span class="mle-tb-glyph is-bold">B</span>',
      hint: 'Ctrl+B',
      isActive: () => false,
      run: () => {},
    },
  ]), () => {});
  const btn = handle.el.querySelector('[data-id="bold"]');
  assert.ok(btn.classList.contains('mle-tb-iconbtn'), '图标按钮应有专门的紧凑样式类');
  assert.equal(btn.getAttribute('aria-label'), '加粗');
  assert.match(btn.getAttribute('data-tooltip'), /加粗 \(Ctrl\+B\)/);
  assert.equal(btn.querySelector('.mle-tb-glyph').textContent, 'B');
  assert.ok(!btn.textContent.includes('加粗'), '图标按钮不应再渲染文字标签');
  assert.ok(handle.el.querySelector('.mle-tb-hide .mle-tb-svg'), '隐藏按钮也用图标');
  handle.dispose();
});

test('图标按钮的动态提示会更新，但不会抹掉图标', () => {
  let issues = 0;
  const handle = createToolbar(group([
    {
      id: 'lint-toggle',
      label: '文档体检',
      icon: '<svg class="mle-tb-svg"></svg>',
      hint: '检查',
      isActive: () => false,
      dynamicLabel: () => ({ label: '文档体检', hint: issues > 0 ? `${issues} 项问题` : '检查' }),
      run: () => {},
    },
  ]), () => {});
  const btn = handle.el.querySelector('[data-id="lint-toggle"]');
  issues = 3;
  handle.refresh();
  assert.ok(btn.querySelector('.mle-tb-svg'), 'refresh 后图标必须还在');
  assert.match(btn.getAttribute('data-tooltip'), /文档体检 \(3 项问题\)/);
  handle.dispose();
});
