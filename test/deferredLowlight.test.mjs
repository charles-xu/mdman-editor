/**
 * 延迟加载的语法高亮（deferredLowlight）。
 *
 * 模块在 chunk 到达前要当「什么语言都没有」用，不能抛错、不能丢代码块的文字；
 * chunk 到了之后要能让 ProseMirror 重算一次 decoration，否则代码一直不亮。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { deferredLowlight, attachLowlightRefresh } = await import('../dist/test/deferredLowlight.js');

test('chunk 未到：highlight 返回空数组而不是抛错', () => {
  assert.deepEqual(deferredLowlight.highlight('javascript', 'const x = 1;'), []);
  assert.deepEqual(deferredLowlight.highlightAuto('const x = 1;'), []);
});

test('chunk 未到：listLanguages 是数组、registered 返回布尔', () => {
  // 注意：前面的用例调用 highlight 会真的触发 import('lowlight')，chunk 可能已加载。
  // 这里断言「形状正确」而不是「一定为空」——空与否取决于加载时序。
  assert.ok(Array.isArray(deferredLowlight.listLanguages()));
  assert.equal(typeof deferredLowlight.registered('javascript'), 'boolean');
});

test('接口齐全：CodeBlockLowlight 需要的四个方法都在', () => {
  for (const name of ['highlight', 'highlightAuto', 'listLanguages', 'registered']) {
    assert.equal(typeof deferredLowlight[name], 'function', `缺少 ${name}`);
  }
});

test('attachLowlightRefresh 接受编辑器且不抛错', () => {
  const fake = { isDestroyed: false, state: { selection: { from: 1 }, tr: { insertText: () => ({ delete: () => ({ setMeta: () => ({}) }) }) } }, view: { dispatch: () => {} } };
  assert.doesNotThrow(() => attachLowlightRefresh(fake));
});