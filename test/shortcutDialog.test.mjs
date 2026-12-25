/**
 * 快捷键设置面板：列出全部绑定、按键录入、保存只写覆盖项；
 * 系统默认键（复制/粘贴/替换等）与重复键必须拒绝保存。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { openShortcutDialog, closeShortcutDialog, shortcutDialogOpen } = await import('../dist/test/shortcutDialog.js');
const { SHORTCUT_BINDINGS } = await import('../dist/test/shortcuts.js');

function keydown(input, key, mods = {}) {
  input.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
    key, bubbles: true, cancelable: true,
    ctrlKey: !!mods.ctrl, altKey: !!mods.alt, shiftKey: !!mods.shift, metaKey: false,
  }));
}

function inputFor(id) {
  return document.querySelector(`.mle-shortcut-input[data-shortcut-id="${id}"]`);
}

test('快捷键设置面板：列出全部动作，按键录入并只保存改动项', () => {
  let saved = null;
  openShortcutDialog(s => { saved = s; });
  assert.equal(shortcutDialogOpen(), true);
  assert.equal(document.querySelectorAll('.mle-shortcut-input').length, SHORTCUT_BINDINGS.length, '应列出全部绑定');
  const bullet = inputFor('bulletList');
  assert.equal(bullet.value, 'Ctrl+Shift+]', '默认值应来自当前生效键位');

  keydown(bullet, 'u', { ctrl: true, alt: true });
  assert.equal(bullet.value, 'Ctrl+Alt+U', '按下组合键后应写入输入框');
  document.querySelector('.mle-shortcut-save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.deepEqual(saved, { bulletList: 'Ctrl+Alt+U' }, '只保存与默认不同的项');
  assert.equal(shortcutDialogOpen(), false, '保存后面板关闭');
});

test('快捷键设置面板：拒绝系统默认键（复制/粘贴/替换等）', () => {
  let saved = null;
  openShortcutDialog(s => { saved = s; });
  for (const [key, mods] of [['c', { ctrl: true }], ['v', { ctrl: true }], ['h', { ctrl: true }], ['f', { ctrl: true }], ['s', { ctrl: true }]]) {
    const bullet = inputFor('bulletList');
    bullet.value = 'Ctrl+Shift+]';
    keydown(bullet, key, mods);
    document.querySelector('.mle-shortcut-save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.equal(saved, null, `${bullet.value} 不应保存成功`);
    assert.match(document.querySelector('.mle-shortcut-error').textContent, /默认快捷键冲突/);
    assert.equal(shortcutDialogOpen(), true, '被拒绝后面板保持打开');
  }
  closeShortcutDialog();
  assert.equal(shortcutDialogOpen(), false);
});

test('快捷键设置面板：拒绝与插件内其他动作重复', () => {
  let saved = null;
  openShortcutDialog(s => { saved = s; });
  keydown(inputFor('italic'), '[', { ctrl: true, shift: true }); // 与有序列表默认 Ctrl+Shift+[ 重复
  document.querySelector('.mle-shortcut-save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(saved, null);
  assert.match(document.querySelector('.mle-shortcut-error').textContent, /重复/);
  closeShortcutDialog();
});

test('快捷键设置面板：清空输入框 = 禁用该快捷键', () => {
  let saved = null;
  openShortcutDialog(s => { saved = s; });
  const task = inputFor('taskList');
  keydown(task, 'Backspace');
  assert.equal(task.value, '', 'Backspace 应清空输入框');
  document.querySelector('.mle-shortcut-save').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.deepEqual(saved, { taskList: '' }, '空字符串表示禁用');
});
