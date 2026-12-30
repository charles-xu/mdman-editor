/**
 * Anchored prompt: the Ctrl+K link box that must appear at the caret, not at
 * the top of the window.
 *
 * The regression this guards: the first implementation used the host's
 * `showInputBox`, which VS Code draws at the top edge of the window. On a tall
 * editor the user types a URL while looking at a box far from the text they are
 * editing, and has to hunt for it. These tests pin "the field is anchored, it
 * asks at the caret, and typing in it never leaks into the document".
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();
// jsdom reports a zero-size layout for every element; give the panel a size so
// the clamping math has something to clamp against.
dom.window.Element.prototype.getBoundingClientRect = function () {
  return { x: 0, y: 0, top: 0, left: 0, right: 320, bottom: 40, width: 320, height: 40, toJSON() {} };
};

const { showPrompt, closePrompt, promptOpen } = await import('../dist/test/anchoredPrompt.js');

test('打开即接管光标：用户不需要再点一下输入框', () => {
  // 用户的原话：「如果有输入框，光标是否可以直接定位在输入框了，而不是需要用户
  // 去点」。这条钉住它——并且钉住「工具栏那条 run 包装不能再把焦点抢回去」。
  const editorEl = document.createElement('div');
  editorEl.setAttribute('contenteditable', 'true');
  editorEl.tabIndex = 0;
  document.body.appendChild(editorEl);
  editorEl.focus();

  const handle = showPrompt({ x: 40, y: 40, value: 'https://old.example', onSubmit: () => {} });
  const input = document.querySelector('.mle-prompt-input');
  assert.equal(document.activeElement, input, '打开后焦点必须已经在输入框里');
  assert.equal(input.selectionStart, 0, '预填内容应被全选，直接打字即替换');
  assert.equal(input.selectionEnd, input.value.length, '预填内容应被全选');

  // 复现 main.ts 里 refocusEditorUnlessOverlay() 的判定：输入框开着时不能抢焦点。
  assert.equal(promptOpen(), true, 'promptOpen 必须为真，否则工具栏会把焦点抢回编辑器');
  if (!promptOpen()) editorEl.focus();
  assert.equal(document.activeElement, input, '焦点必须仍在输入框');

  handle.close();
  assert.equal(promptOpen(), false, '关闭后 promptOpen 必须转假，编辑器才能拿回键盘');
  editorEl.remove();
});

test('提示框渲染在给定的锚点位置，而不是屏幕顶端', () => {
  let submitted = null;
  const handle = showPrompt({
    x: 420,
    y: 300,
    label: '链接地址',
    placeholder: 'https://example.com',
    onSubmit: value => { submitted = value; },
  });
  const panel = document.querySelector('.mle-prompt');
  assert.ok(panel, '必须渲染出 .mle-prompt');
  assert.equal(panel.style.position, '', '位置由 CSS class 提供 fixed');
  // 锚点 y=300，下方有空间：应贴在锚点下方（300+gap），绝不是 0。
  const top = Number.parseInt(panel.style.top, 10);
  assert.ok(top >= 300, `提示框必须出现在锚点下方，实际 top=${panel.style.top}`);
  assert.equal(panel.style.left, '420px', '左边缘跟随锚点');
  assert.ok(panel.querySelector('input.mle-prompt-input'), '必须有输入框');
  handle.close();
  assert.equal(submitted, null, '取消不能提交');
});

test('回车提交，Esc 取消，且按键不冒泡到编辑器', () => {
  let submitted = null;
  let cancelled = 0;
  const handle = showPrompt({
    x: 100,
    y: 100,
    onSubmit: value => { submitted = value; },
    onCancel: () => { cancelled++; },
  });
  const input = document.querySelector('.mle-prompt-input');
  input.value = '  https://a.example  ';

  let leaked = false;
  document.addEventListener('keydown', () => { leaked = true; });
  input.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
    key: 'Enter', bubbles: true, cancelable: true,
  }));
  assert.equal(submitted, 'https://a.example', '回车提交，且首尾空白被裁掉');
  assert.equal(handle.isOpen(), false, '提交后必须关闭');
  assert.equal(leaked, false, '输入框里的按键不能冒泡出去（否则会编辑到正文）');
  void cancelled;

  // Esc 走取消分支，不提交。
  submitted = null;
  let cancelled2 = 0;
  const h2 = showPrompt({ x: 10, y: 10, onSubmit: v => { submitted = v; }, onCancel: () => { cancelled2++; } });
  const i2 = document.querySelector('.mle-prompt-input');
  i2.value = '不要提交';
  i2.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(submitted, null, 'Esc 不能提交');
  assert.equal(cancelled2, 1, 'Esc 必须触发 onCancel');
  assert.equal(h2.isOpen(), false);
});

test('点空白处关闭；同一时刻只有一个提示框', () => {
  let firstClosed = 0;
  const first = showPrompt({ x: 50, y: 50, onSubmit: () => {}, onCancel: () => { firstClosed++; } });
  assert.equal(document.querySelectorAll('.mle-prompt').length, 1);

  // 打开第二个必须先关掉第一个，否则两个输入框会叠在一起。
  const second = showPrompt({ x: 60, y: 60, onSubmit: () => {} });
  assert.equal(document.querySelectorAll('.mle-prompt').length, 1, '同时只能存在一个提示框');
  assert.equal(firstClosed, 1, '第一个必须收到 cancel');
  assert.equal(first.isOpen(), false);

  document.body.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
  assert.equal(second.isOpen(), false, '点提示框外面应关闭');
  assert.equal(document.querySelectorAll('.mle-prompt').length, 0);
});

test('closePrompt 能兜底关掉，避免视图销毁后残留', () => {
  const handle = showPrompt({ x: 10, y: 10, onSubmit: () => {} });
  assert.equal(handle.isOpen(), true);
  closePrompt();
  assert.equal(handle.isOpen(), false);
  assert.equal(document.querySelectorAll('.mle-prompt').length, 0);
});

test('预填已有链接，便于编辑而不是清空重打', () => {
  let submitted = null;
  const handle = showPrompt({
    x: 10,
    y: 10,
    value: 'https://old.example',
    onSubmit: v => { submitted = v; },
  });
  const input = document.querySelector('.mle-prompt-input');
  assert.equal(input.value, 'https://old.example', '已有 href 必须预填');
  input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.equal(submitted, 'https://old.example');
  void handle;
});

test('IME 组合输入时回车不会提前提交', () => {
  let submitted = null;
  const handle = showPrompt({ x: 10, y: 10, onSubmit: value => { submitted = value; } });
  const input = document.querySelector('.mle-prompt-input');
  input.value = '中文输入中';
  const event = new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  Object.defineProperty(event, 'isComposing', { value: true });
  input.dispatchEvent(event);
  assert.equal(submitted, null, '组合输入中的回车不能提交');
  assert.equal(handle.isOpen(), true, '提示框应保持打开');
  handle.close();
});
