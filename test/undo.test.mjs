import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createEditor } = await import('../dist/test/realEditor.js');
const { applyExternalContent } = await import('../dist/test/externalContent.js');

function open(content = '原始文本\n') {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
  // 宿主推内出走这条路径（与产品同一个函数），否则 setContent 会把外部状态写进撤销栈，
  // 第一条 Ctrl+Z 就不是在撤销用户自己的编辑。
  applyExternalContent(editor, content.endsWith('\n') ? content.slice(0, -1) : content);
  return editor;
}

function press(editor, key, modifiers = {}) {
  const event = new dom.window.KeyboardEvent('keydown', {
    key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    bubbles: true, cancelable: true,
    ctrlKey: !!modifiers.ctrl, shiftKey: !!modifiers.shift, altKey: !!modifiers.alt,
  });
  editor.view.dom.dispatchEvent(event);
  return event;
}

test('Ctrl+Z 撤销上一次编辑', () => {
  const editor = open('原始文本\n');
  editor.commands.focus('end');
  editor.commands.insertContent(' 追加的内容');
  assert.ok(editor.getMarkdown().includes('追加的内容'), '前置条件：内容已插入');

  press(editor, 'z', { ctrl: true });
  const after = editor.getMarkdown();
  editor.destroy();
  assert.equal(after.trim(), '原始文本', `Ctrl+Z 没撤销，当前是 ${JSON.stringify(after)}`);
});

test('Ctrl+Shift+Z 与 Ctrl+Y 重做', () => {
  for (const [key, modifiers] of [['z', { ctrl: true, shift: true }], ['y', { ctrl: true }]]) {
    const editor = open('原始文本\n');
    editor.commands.focus('end');
    editor.commands.insertContent(' 追加');
    press(editor, 'z', { ctrl: true });
    press(editor, key, modifiers);
    const after = editor.getMarkdown();
    editor.destroy();
    assert.ok(after.includes('追加'), `${key} 重做失败: ${JSON.stringify(after)}`);
  }
});

test('撤销必须真的回到上一个状态，而不是只吞掉按键', () => {
  const editor = open('一\n');
  editor.commands.focus('end');
  editor.commands.insertContent('\n二');
  editor.commands.insertContent('\n三');
  press(editor, 'z', { ctrl: true });
  const once = editor.getMarkdown();
  press(editor, 'z', { ctrl: true });
  const twice = editor.getMarkdown();
  editor.destroy();
  assert.ok(!once.includes('三'), `第一次撤销应去掉"三": ${JSON.stringify(once)}`);
  assert.ok(!twice.includes('二'), `第二次撤销应去掉"二": ${JSON.stringify(twice)}`);
});
