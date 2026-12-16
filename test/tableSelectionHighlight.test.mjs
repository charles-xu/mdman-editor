/**
 * 表格单元格选中高亮必须落在文字**下面**。
 *
 * 回归：`CellSelection`（prosemirror-tables 给每个选中格加 `.selectedCell`）曾经用
 * `:after { position:absolute; inset:0; background: var(--vscode-editor-selectionBackground) }`
 * 画高亮。那层伪元素盖在文字上方，而主题变量是**不透明**色（深色 #264F78、
 * 浅色 #ADD6FF），于是选中整格后内容被整块盖住——用户原话「高亮色改过了内容，
 * 看不清楚选中的内容」。
 *
 * 正确的画法是用单元格自己的 `background-color`：文字永远在背景之上，颜色再深也
 * 读得出来。同时用 `color-mix` 把主题色降到半透明，免得深色主题下整格太抢眼。
 *
 * 静态断言看不出「谁盖住谁」，所以这里钉的是**画法**本身：
 *   1. 不允许再有 `.selectedCell` 的覆盖层伪元素；
 *   2. `.mle-content .selectedCell` 必须设 `background-color`；
 *   3. 该颜色必须是带 `transparent` 的半透明混合（否则只是把「盖住」换成「实色底」）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ruleBody, themeCss } from './fixtures/cssRule.mjs';

const css = themeCss();
const body = selector => ruleBody(css, selector);

test('选中格不再用 :after 覆盖层画高亮', () => {
  const overlay = body('.mle-content .selectedCell:after');
  assert.equal(overlay, null, '选中格高亮不能是盖在文字上方的伪元素');
  assert.doesNotMatch(css, /\.selectedCell:after/, 'theme.css 里不该再出现 .selectedCell:after');
});

test('选中格用 background-color 画在文字下面', () => {
  const rule = body('.mle-content .selectedCell');
  assert.ok(rule, '缺少 .mle-content .selectedCell 规则');
  assert.match(rule, /background-color:/, '必须用 background-color（文字在背景之上）');
  assert.doesNotMatch(rule, /position:\s*absolute/, '背景不该用绝对定位的覆盖层');
  assert.doesNotMatch(rule, /inset:/, '背景不该用 inset 铺满的覆盖层');
});

test('高亮是半透明的主题色，不是实色铺底', () => {
  const rule = body('.mle-content .selectedCell');
  assert.ok(rule, '缺少 .mle-content .selectedCell 规则');
  assert.match(
    rule,
    /background-color:\s*color-mix\([^;]*transparent[^;]*\)/,
    '主题色必须与 transparent 混合，否则深色主题下整格是一块实色',
  );
  // 不支持 color-mix 的旧渲染器要有退路（同一声明块里的前一条声明）。
  assert.match(rule, /background-color:\s*rgba\(/, '缺少 color-mix 不可用时的 rgba 退路');
});