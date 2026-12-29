import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { showContextMenu, contextMenuOpen } = await import('../dist/test/contextMenu.js');

function open(items) {
  return showContextMenu(10, 10, items);
}

test('带 children 的项显示 ▸，点击只打开子菜单，不执行命令', () => {
  const ran = [];
  const handle = open([
    { id: 'copy', label: '复制', run: () => ran.push('copy') },
    {
      id: 'export-menu',
      label: '导出',
      children: [
        { id: 'export-word', label: '导出为 Word…', run: () => ran.push('word') },
        { id: 'export-again', label: '再导出', run: () => ran.push('again') },
      ],
    },
  ]);
  const parent = document.querySelector('.mle-ctx-item[data-id="export-menu"]');
  assert.ok(parent.classList.contains('has-submenu'), '父项应标记为子菜单');
  assert.equal(parent.getAttribute('aria-haspopup'), 'true');
  assert.equal(parent.getAttribute('aria-expanded'), 'false');
  assert.equal(parent.querySelector('.mle-ctx-arrow').textContent, '▸');

  parent.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.deepEqual(ran, [], '点父项不应直接执行命令');
  assert.equal(parent.getAttribute('aria-expanded'), 'true');
  const sub = parent.querySelector('.mle-ctx-sub');
  assert.ok(sub && sub.classList.contains('is-open'), '子菜单应打开');

  const child = sub.querySelector('.mle-ctx-item[data-id="export-word"]');
  child.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.deepEqual(ran, ['word']);
  assert.equal(contextMenuOpen(), false, '执行后菜单关闭');
  handle.close();
});

test('悬停父项打开子菜单，移到无子项的行收起', () => {
  const handle = open([
    { id: 'a', label: '甲', run: () => {} },
    { id: 'b', label: '乙', children: [{ id: 'b1', label: '乙一', run: () => {} }] },
  ]);
  const parent = document.querySelector('.mle-ctx-item[data-id="b"]');
  parent.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true }));
  assert.ok(parent.querySelector('.mle-ctx-sub.is-open'), '悬停应打开子菜单');
  const first = document.querySelector('.mle-ctx-item[data-id="a"]');
  first.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true }));
  assert.equal(parent.querySelector('.mle-ctx-sub'), null, '移到普通行应收起子菜单');
  handle.close();
});

test('键盘：→ 进子菜单，← 退出，Esc 逐级收起，Enter 执行', () => {
  const ran = [];
  const handle = open([
    { id: 'a', label: '甲', run: () => ran.push('a') },
    {
      id: 'b',
      label: '乙',
      children: [
        { id: 'b1', label: '乙一', run: () => ran.push('b1') },
        { id: 'b2', label: '乙二', run: () => ran.push('b2') },
      ],
    },
  ]);
  const root = document.querySelector('.mle-ctx');
  const key = name => root.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));

  key('ArrowDown');
  assert.ok(root.querySelector('[data-id="b"]').classList.contains('is-active'), '↓ 应落在乙上');
  key('ArrowRight');
  const sub = root.querySelector('.mle-ctx-sub');
  assert.ok(sub.classList.contains('is-open'));
  assert.ok(sub.querySelector('[data-id="b1"]').classList.contains('is-active'), '进入子菜单第一项');

  key('ArrowDown');
  assert.ok(sub.querySelector('[data-id="b2"]').classList.contains('is-active'), '↓ 切到子菜单第二项');
  key('ArrowLeft');
  assert.equal(root.querySelector('.mle-ctx-sub'), null, '← 收起子菜单');
  assert.ok(root.querySelector('[data-id="b"]').classList.contains('is-active'), '返回父项');

  key('Enter');
  assert.ok(root.querySelector('.mle-ctx-sub.is-open'), 'Enter 打开子菜单');
  key('Escape');
  assert.equal(root.querySelector('.mle-ctx-sub'), null, '第一次 Esc 只收起子菜单');
  assert.equal(contextMenuOpen(), true, '菜单本身仍开着');
  key('Escape');
  assert.equal(contextMenuOpen(), false, '第二次 Esc 关闭整个菜单');
  assert.deepEqual(ran, []);
  handle.close();
});

test('键盘跳过禁用项', () => {
  const ran = [];
  const handle = open([
    { id: 'a', label: '甲', disabled: true, run: () => ran.push('a') },
    { id: 'b', label: '乙', run: () => ran.push('b') },
  ]);
  const root = document.querySelector('.mle-ctx');
  root.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  assert.ok(root.querySelector('[data-id="b"]').classList.contains('is-active'), '禁用项不可被选中');
  root.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.deepEqual(ran, ['b']);
  handle.close();
});

test('子菜单项禁用时点击不执行', () => {
  const ran = [];
  const handle = open([
    {
      id: 'm',
      label: '菜单',
      children: [{ id: 'c', label: '禁用项', disabled: true, run: () => ran.push('c') }],
    },
  ]);
  const parent = document.querySelector('[data-id="m"]');
  parent.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  const child = parent.querySelector('[data-id="c"]');
  child.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.deepEqual(ran, []);
  assert.equal(contextMenuOpen(), true, '禁用项点击不关闭菜单');
  handle.close();
});
