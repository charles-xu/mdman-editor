import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();
const { createToolbarWiring } = await import('../dist/test/toolbarWiring.js');

function makeWiring(overrides = {}) {
  document.body.replaceChildren();
  const root = document.createElement('div');
  const editorHost = document.createElement('div');
  root.append(editorHost);
  document.body.append(root);
  let toolbar;
  let state = {};
  const calls = { zoom: [], spell: [], toast: [] };
  const zoom = {
    level: 1,
    restore() {},
    apply(level) { calls.zoom.push(level); zoom.level = level; },
  };
  const editor = {
    isActive: () => false,
    getAttributes: () => ({}),
    chain: () => ({ focus: () => ({ toggleHeading: () => ({ run() {} }) }) }),
  };
  const options = {
    getEditor: () => editor,
    getToolbar: () => toolbar,
    setToolbar: handle => { toolbar = handle; },
    root,
    editorHost,
    getReadOnly: () => false,
    toggleReadOnly() {},
    hostBridge: { editLink() {}, insertImage() {}, toggleSourceMode() {}, toggleSidebar() {} },
    refocusEditor() {},
    spellState: { enabled: false, ignored: {}, flagged: {} },
    setSpellEnabled: async enabled => { calls.spell.push(enabled); },
    toast: (...args) => calls.toast.push(args),
    headingNumberingOn: () => false,
    setHeadingNumbering() {},
    fillWidthOn: () => false,
    setFillWidth() {},
    lintPanel: { isOpen: () => false, toggle() {}, refresh() {} },
    getLintIssueCount: () => 0,
    reviewPanel: { isOpen: () => false, toggle() {} },
    metaPanel: { isOpen: () => false, toggle() {} },
    zoom,
    getState: () => state,
    setState: next => { state = next; },
    ...overrides,
  };
  return { wiring: createToolbarWiring(options), root, editorHost, getToolbar: () => toolbar, calls, zoom, options };
}

test('工具栏按钮列表快照：分组、顺序与 ID 保持稳定', () => {
  const { wiring, getToolbar, editorHost } = makeWiring();
  wiring.setup();
  const toolbar = getToolbar();
  const ids = [...toolbar.el.querySelectorAll('.mle-tb-btn')].map(btn => btn.getAttribute('data-id'));
  assert.deepEqual(ids, [
    'bold', 'italic', 'underline', 'strike', 'inlineCode', 'clearFormat',
    'heading-1', 'heading-2', 'heading-3', 'paragraph', 'blockquote',
    'bulletList', 'orderedList', 'taskList',
    'link', 'insertImage', 'insertTable', 'codeBlock', 'formula', 'mermaid', 'plantuml', 'page-break',
    'spell-toggle', 'heading-numbering', 'fill-width-toggle', 'meta-toggle', 'readonly-toggle',
    'lint-toggle', 'review-toggle', 'zoom-out', 'zoom-reset', 'zoom-in', 'hide-toolbar',
  ]);
  assert.equal(ids[ids.length - 1], 'hide-toolbar', '隐藏按钮始终在最后');
  assert.equal(toolbar.el.querySelectorAll('.mle-tb-group').length, 6, '5 个格式组 + 隐藏按钮组');
  assert.equal(toolbar.el.nextElementSibling, editorHost, 'toolbar 插入在 editorHost 前');
});

test('setup 创建工具栏并插入 editorHost 之前', () => {
  const { wiring, root, editorHost, getToolbar } = makeWiring();
  wiring.setup();
  const toolbar = getToolbar();
  assert.ok(toolbar, 'setup 应创建 toolbar');
  assert.equal(root.firstElementChild, toolbar.el, 'toolbar 应位于 root 第一个子节点');
  assert.equal(toolbar.el.nextElementSibling, editorHost, 'toolbar 应在 editorHost 前');
  assert.equal(toolbar.isVisible(), true);
});

test('rebuild 重建工具栏但保留隐藏状态', () => {
  const { wiring, getToolbar } = makeWiring();
  wiring.setup();
  const first = getToolbar();
  first.hide();
  assert.equal(first.isVisible(), false);
  wiring.rebuild();
  const second = getToolbar();
  assert.notEqual(second, first, 'rebuild 应创建新的 toolbar handle');
  assert.equal(second.isVisible(), false, '隐藏状态应保留');
  second.show();
  wiring.rebuild();
  assert.equal(getToolbar().isVisible(), true, '可见状态应保留');
});

test('缩放按钮行为与动态文案：点击缩放按钮会调用 zoom.apply', () => {
  const { wiring, getToolbar, calls, zoom } = makeWiring();
  wiring.setup();
  const toolbar = getToolbar();
  const zoomIn = toolbar.el.querySelector('[data-id="zoom-in"]');
  zoomIn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(calls.zoom.length, 1, '点击 zoom-in 应调用 zoom.apply');
  assert.ok(zoom.level > 1, 'zoom.level 应提升');
  toolbar.refresh();
  const reset = toolbar.el.querySelector('[data-id="zoom-reset"]');
  assert.notEqual(reset.textContent, '100%', '非 100% 档位应显示当前百分比');
  assert.match(reset.getAttribute('data-tooltip'), /点击恢复 100%/);
});

test('拼写开关行为：点击后调用 setSpellEnabled 并提示', async () => {
  const { wiring, getToolbar, calls } = makeWiring();
  wiring.setup();
  const spell = getToolbar().el.querySelector('[data-id="spell-toggle"]');
  spell.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(calls.spell, [true]);
  assert.match(calls.toast.at(-1)?.[0] ?? '', /拼写检查已开启/);
});
