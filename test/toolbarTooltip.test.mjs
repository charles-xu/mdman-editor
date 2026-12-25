/**
 * 工具栏悬停提示必须带上快捷键，并且真的渲染出来：仅有 data-tooltip 属性和
 * `position: relative` 不够，CSS 必须提供 `::after` 的可见呈现。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createToolbar } = await import('../dist/test/toolbar.js');
const { ruleBody: ruleBodyIn, themeCss } = await import('./fixtures/cssRule.mjs');
const css = themeCss();
const ruleBody = selector => ruleBodyIn(css, selector);

function build(buttons) {
  return createToolbar([{ name: '格式', buttons }], () => {});
}

test('每个按钮都带 data-tooltip，内容含按钮名与快捷键', () => {
  const handle = build([
    { id: 'bold', label: '加粗', hint: 'Ctrl+B', isActive: () => false, run: () => {} },
    { id: 'italic', label: '斜体', hint: 'Ctrl+I', isActive: () => false, run: () => {} },
  ]);
  const btn = handle.el.querySelector('[data-id="bold"]');
  const tip = btn.getAttribute('data-tooltip') ?? '';
  assert.match(tip, /加粗/, '提示必须含按钮名');
  assert.match(tip, /Ctrl\+B/, '提示必须含快捷键');
  handle.dispose();
});

test('CSS 真的有 ::after 呈现（不是只有 position: relative 的死代码）', () => {
  const shown = ruleBody('.mle-tb-btn[data-tooltip]::after');
  assert.ok(shown, '缺少 .mle-tb-btn[data-tooltip]::after 规则');
  // 提示文本通过 content: attr(data-tooltip) 从属性取，所以这条样式是必需的。
  assert.match(shown, /content:\s*attr\(data-tooltip\)/, '缺少 content: attr(data-tooltip)，提示永远不会显示');
  // hover 时必须真的可见。
  const hover = ruleBody('.mle-tb-btn[data-tooltip]:hover::after');
  assert.ok(hover, '缺少 hover 规则');
  assert.match(hover, /visibility:\s*visible/, 'hover 时提示没有变为可见');
  assert.match(hover, /opacity:\s*1/, 'hover 时提示没有变为不透明');
});

test('提示在按钮下方，且不吃点击', () => {
  const body = ruleBody('.mle-tb-btn[data-tooltip]::after');
  assert.ok(body, '找不到 ::after 规则');
  // 需求原话：「在按钮下提示这个按钮的快捷方式」——必须出现在按钮下方。
  assert.match(body, /top:\s*calc\(100%\s*\+\s*\d+px\)/, '提示必须定位在按钮下方（top: calc(100% + …)）');
  // 提示盖住按钮会吃掉 hover，按钮就再也点不动。
  assert.match(body, /pointer-events:\s*none/, '提示不能拦截鼠标事件');
});

test('首尾按钮的提示会被夹取，不溢出工具栏', () => {
  // 居中定位会让每组第一个/最后一个的提示超出容器。
  assert.match(css, /\.mle-tb-group\s*>\s*\.mle-tb-btn\[data-tooltip\]:first-child::after\s*\{[^}]*left:\s*0/,
    '每组第一个按钮的提示需要靠左对齐');
  assert.match(css, /\.mle-tb-group\s*>\s*\.mle-tb-btn\[data-tooltip\]:last-child::after\s*\{[^}]*right:\s*0/,
    '每组最后一个按钮的提示需要靠右对齐');
});

test('隐藏按钮也走同一套提示（不再用 title，避免两套出现速度/外观）', () => {
  const handle = build([{ id: 'bold', label: '加粗', hint: 'Ctrl+B', isActive: () => false, run: () => {} }]);
  const hide = handle.el.querySelector('.mle-tb-hide');
  assert.ok(hide, '找不到隐藏按钮');
  assert.ok(hide.classList.contains('mle-tb-btn'), '隐藏按钮复用 .mle-tb-btn 的提示样式');
  assert.ok(hide.getAttribute('data-tooltip'), '隐藏按钮也必须有 data-tooltip');
  assert.match(hide.getAttribute('data-tooltip') ?? '', /Ctrl\+Alt\+H/, '提示里要带切换快捷键');
  assert.equal(hide.getAttribute('title'), null, '不该同时留 title（两套提示会打架）');
  handle.dispose();
});

/**
 * 整排按钮（含最后一个隐藏按钮）都在居中的 `.mle-tb-row` 里。
 */
test('CSS：居中行真的居中，隐藏按钮放在行内最后', () => {
  const row = ruleBody('.mle-tb-row');
  assert.ok(row, '缺少 .mle-tb-row 规则');
  assert.match(row, /justify-content:\s*center/, '按钮行必须居中');
  // min-width: 0 让这一行在窄窗口里可以被压缩，而不是把工具栏撑出横向滚动条。
  assert.match(row, /min-width:\s*0/, '居中行必须允许收缩');
  assert.equal(ruleBody('.mle-tb-toggle'), null, '不应存在独立的行尾收起按钮样式');
});
