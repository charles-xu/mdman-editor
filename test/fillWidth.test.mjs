/**
 * 平铺显示（工具栏「平铺」按钮，默认关）：
 *   - 状态按文件记在 webview state 的 `fillWidth` 键里，默认关；
 *   - `.mle-host` 上切换 `is-fill-width` 类；
 *   - CSS：宿主左右 16px 呼吸边距，内容根取消 820 上限并取消居中（margin 归零）。
 *
 * 模式类是 CSS 的单一开关，所以「类名、呼吸边距数值」三处（TS 常量、CSS 规则、
 * 本测试）必须一致 —— 这里按真实 theme.css 的规则体断言，谁改了一处就红。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { applyFillWidth, isFillWidthOn, FILL_WIDTH_CLASS, FILL_WIDTH_PAD } = await import(
  '../dist/test/fillWidth.js'
);
const { ruleBody, themeCss } = await import('./fixtures/cssRule.mjs');
const css = themeCss();

test('FILL_WIDTH_PAD 是 16，FILL_WIDTH_CLASS 是 is-fill-width', () => {
  assert.equal(FILL_WIDTH_PAD, 16);
  assert.equal(FILL_WIDTH_CLASS, 'is-fill-width');
});

test('默认关：undefined / 空对象 / 别的键都返回 false，只有 true 才算开', () => {
  assert.equal(isFillWidthOn(undefined), false);
  assert.equal(isFillWidthOn({}), false);
  assert.equal(isFillWidthOn({ zoom: 1.5, fillWidth: 'yes' }), false, '字符串 true 不算');
  assert.equal(isFillWidthOn({ fillWidth: 1 }), false, '数字 1 不算');
  assert.equal(isFillWidthOn({ fillWidth: true }), true);
  assert.equal(isFillWidthOn({ zoom: 1.5, fillWidth: true }), true, '兄弟键不影响');
});

test('applyFillWidth 在宿主元素上开/关同一个类，且可反复切换', () => {
  const host = document.createElement('div');
  assert.ok(!host.classList.contains(FILL_WIDTH_CLASS), '初始不带类');
  applyFillWidth(host, true);
  assert.ok(host.classList.contains(FILL_WIDTH_CLASS), '开启后带类');
  applyFillWidth(host, true);
  assert.ok(host.classList.contains(FILL_WIDTH_CLASS), '重复开启幂等');
  applyFillWidth(host, false);
  assert.ok(!host.classList.contains(FILL_WIDTH_CLASS), '关闭后类移除');
});

test('CSS：平铺态的宿主左右内边距 = 16px（与 FILL_WIDTH_PAD 一致）', () => {
  const body = ruleBody(css, `.mle-host.${FILL_WIDTH_CLASS}`);
  assert.ok(body, `缺少 .mle-host.${FILL_WIDTH_CLASS} 规则`);
  assert.match(body, new RegExp(`padding-left:\\s*${FILL_WIDTH_PAD}px`), '左呼吸边距与常量一致');
  assert.match(body, new RegExp(`padding-right:\\s*${FILL_WIDTH_PAD}px`), '右呼吸边距与常量一致');
});

test('CSS：平铺态内容根取消 820 上限、取消左右居中', () => {
  const body = ruleBody(css, `.mle-host.${FILL_WIDTH_CLASS} .mle-content`);
  assert.ok(body, '缺少平铺态内容根规则');
  assert.match(body, /max-width:\s*none/, '必须去掉默认的 820px 窄栏上限');
  assert.match(body, /margin-left:\s*0/, '左边距归零');
  assert.match(body, /margin-right:\s*0/, '右边距归零');
});

test('CSS：默认居中窄栏仍在（平铺只加覆盖规则，不删默认）', () => {
  const base = ruleBody(css, '.mle-content');
  assert.ok(base, '缺少基础 .mle-content 规则');
  assert.match(base, /max-width:\s*820px/, '默认仍是 820 居中栏');
  assert.match(base, /margin:\s*0 auto/, '默认仍居中');
});
