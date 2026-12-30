/**
 * 查找面板本身（`src/webview/searchPanel.ts`），用桩件驱动。
 *
 * 面板不认识 ProseMirror —— 它只调 bridge。所以这里给一个**记账的 bridge**，
 * 逐个断言「按了什么键、面板调了哪几个 bridge 方法、调的顺序对不对」。
 *
 * 为什么这些断言值得写：面板与编辑器之间只有 bridge 一层契约，出了错不会有
 * 异常，只会表现成「按了没反应」或「高亮跑到别的命中上」—— 最难查的那类。
 * 真机手势另有 CDP 探针覆盖。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createSearchPanel, searchPanelOpen } = await import('../dist/test/searchPanel.js');

/**
 * 记账 bridge。`text` 是一份固定内容；`replace` 把改动真的写回 text，
 * 这样「替换后重新计数」这件事也能被测到（面板自己不重算，是编辑器那边的
 * transaction 触发的）。
 */
function makeBridge(text) {
  const calls = [];
  let content = text;
  const bridge = {
    calls,
    text: () => content,
    // 桩里没有 schema：原样返回，跨块过滤由 searchIndex 的测试单独负责。
    validMatches: matches => matches,
    selectionText: () => '',
    caretOffset: () => 0,
    highlight: (matches, current) => calls.push(['highlight', matches.length, current]),
    reveal: match => calls.push(['reveal', match.from, match.to]),
    replace: (matches, replacement) => {
      calls.push(['replace', matches.length, replacement]);
      // 从后往前替换，与产品里那一次事务的顺序一致。
      for (let at = matches.length - 1; at >= 0; at -= 1) {
        const match = matches[at];
        content = content.slice(0, match.from) + replacement + content.slice(match.to);
      }
    },
    focusEditor: () => calls.push(['focusEditor']),
  };
  bridge.content = () => content;
  return bridge;
}

function key(el, name, modifiers = {}) {
  const event = new dom.window.KeyboardEvent('keydown', {
    key: name,
    bubbles: true,
    cancelable: true,
    ctrlKey: !!modifiers.ctrl,
    shiftKey: !!modifiers.shift,
  });
  el.dispatchEvent(event);
  return event;
}

const TEXT = '苹果 香蕉 苹果 橘子 苹果';
// 命中位置（写死在这里，是因为索引本身由 searchIndex 的测试负责）：
//   苹果(0-2) 空格(2) 香蕉(3-5) 空格(5) 苹果(6-8) 空格(8) 橘子(9-11) 空格(11) 苹果(12-14)
const AT = [[0, 2], [6, 8], [12, 14]];

function panelFor(text = TEXT) {
  // 每个用例开始前清掉上一个用例可能留下的面板：一个用例在中途断言失败就
  // `panel.close()` 不到，残留的节点会让后面 `document.querySelector` 取到**旧面板**
  // 的控件，于是失败像传球一样往下滚 —— 实测过一次，六个用例连红，根因只有第一个。
  for (const stray of document.querySelectorAll('.mle-find')) stray.remove();
  const bridge = makeBridge(text);
  const panel = createSearchPanel(bridge);
  return { bridge, panel };
}

/** 找到面板上的某个控件。 */
const find = selector => document.querySelector(selector);
const findInput = () => find('.mle-find-row .mle-find-input');
const replaceInput = () => find('.mle-find-replace .mle-find-input');
const countText = () => find('.mle-find-count')?.textContent ?? '';

test('Ctrl+F 打开面板：有输入框、计数器与三个开关', () => {
  const { panel } = panelFor();
  panel.openFind();
  assert.equal(searchPanelOpen(), true);
  assert.ok(findInput(), '查找输入框必须存在');
  assert.ok(find('.mle-find-flag'), '开关按钮必须存在');
  assert.equal(document.activeElement, findInput(), '焦点该落在查找框里');
  panel.close();
  assert.equal(searchPanelOpen(), false);
});

test('输入查询后计数与高亮同步', () => {
  const { bridge, panel } = panelFor();
  panel.openFind();
  findInput().value = '苹果';
  findInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(countText(), '1/3', `计数应为 1/3，实际 ${countText()}`);
  const last = bridge.calls.filter(call => call[0] === 'highlight').pop();
  assert.equal(last[1], 3, '三处命中都要画高亮');
  panel.close();
});

test('空查询时计数是空白而不是 0/0', () => {
  const { panel } = panelFor();
  panel.openFind();
  assert.equal(countText(), '');
  panel.close();
});

test('没有命中时显示「无结果」，按钮禁用', () => {
  const { panel } = panelFor();
  panel.openFind();
  findInput().value = '西瓜';
  findInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(countText(), '无结果');
  assert.equal(find('.mle-find-btn[aria-label="下一个（Enter）"]').disabled, true);
  assert.equal(find('.mle-find-btn[aria-label="替换当前匹配（Enter）"]').disabled, true);
  panel.close();
});

test('正则写一半：显示「正则无效」而不是报错，也不禁用上下一个', () => {
  const { panel } = panelFor();
  panel.openFind();
  // 点开 `.*` 开关
  const regexFlag = [...document.querySelectorAll('.mle-find-flag')].find(b => b.textContent === '.*');
  regexFlag.click();
  findInput().value = '[a-';
  findInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(countText(), '正则无效');
  panel.close();
});

test('输入查询就跳到第一个命中（VS Code 的查找框也这样）', () => {
  const { bridge, panel } = panelFor();
  panel.openFind();
  findInput().value = '苹果';
  findInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  const reveals = bridge.calls.filter(c => c[0] === 'reveal');
  assert.equal(reveals.length, 1, '打字的当下就该跳一次');
  assert.deepEqual(reveals[0].slice(1), AT[0], '跳到第一个命中');
  panel.close();
});

test('Enter 走下一个，Shift+Enter 走上一个', () => {
  const { bridge, panel } = panelFor();
  panel.openFind();
  findInput().value = '苹果';
  findInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  // 打字已经跳到第一个；下面的 Enter 从那里往前走。
  assert.deepEqual(bridge.calls.filter(c => c[0] === 'reveal').pop()?.slice(1), AT[0]);

  key(findInput(), 'Enter');
  assert.deepEqual(bridge.calls.filter(c => c[0] === 'reveal').pop()?.slice(1), AT[1], '第二个命中');
  key(findInput(), 'Enter');
  assert.deepEqual(bridge.calls.filter(c => c[0] === 'reveal').pop()?.slice(1), AT[2], '第三个命中');
  key(findInput(), 'Enter');
  assert.deepEqual(bridge.calls.filter(c => c[0] === 'reveal').pop()?.slice(1), AT[0], '到尾绕回第一个');

  key(findInput(), 'Enter', { shift: true });
  assert.deepEqual(bridge.calls.filter(c => c[0] === 'reveal').pop()?.slice(1), AT[2], '反方向绕回最后一个');
  panel.close();
});

test('Esc 关闭面板，并把键盘还给编辑器', () => {
  const { bridge, panel } = panelFor();
  panel.openFind();
  const event = key(findInput(), 'Escape');
  assert.equal(event.defaultPrevented, true, 'Esc 要真的被面板吃掉');
  assert.equal(searchPanelOpen(), false);
  assert.ok(bridge.calls.some(call => call[0] === 'focusEditor'), '关掉后焦点该回编辑器');
});

test('替换当前：只改一处，替换文本原样送出', () => {
  const { bridge, panel } = panelFor();
  panel.openFind();
  panel.openReplace();
  findInput().value = '苹果';
  findInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  replaceInput().value = '梨';
  key(replaceInput(), 'Enter');
  const call = bridge.calls.filter(c => c[0] === 'replace').pop();
  assert.equal(call[1], 1, '替换当前只送出一个命中');
  assert.equal(call[2], '梨');
  assert.equal(bridge.content(), '梨 香蕉 苹果 橘子 苹果');
  panel.close();
});

test('全部替换：一次把所有命中送出去（一次撤销）', () => {
  const { bridge, panel } = panelFor();
  panel.openFind();
  panel.openReplace();
  findInput().value = '苹果';
  findInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  replaceInput().value = '梨';
  [...document.querySelectorAll('.mle-find-action')].find(b => b.textContent === '全部替换').click();
  const call = bridge.calls.filter(c => c[0] === 'replace').pop();
  assert.equal(call[1], 3, '三处命中一起送出去');
  assert.equal(bridge.content(), '梨 香蕉 梨 橘子 梨');
  panel.close();
});

test('替换全部后计数跟着归零（面板自己会重算）', () => {
  const { panel } = panelFor();
  panel.openFind();
  panel.openReplace();
  findInput().value = '苹果';
  findInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  replaceInput().value = '梨';
  [...document.querySelectorAll('.mle-find-action')].find(b => b.textContent === '全部替换').click();
  // 文档已变，重跑一次查询（产品里由编辑器 transaction 触发）。
  assert.equal(countText(), '无结果', `替换完该没有残留命中，实际 ${countText()}`);
  panel.close();
});

test('切换 Aa / W 开关会重跑查询：切到区分大小写后计数变小', () => {
  const { bridge, panel } = panelFor('Apple apple APPLE');
  panel.openFind();
  findInput().value = 'apple';
  findInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(countText(), '1/3', '不区分大小写时三处都中');

  [...document.querySelectorAll('.mle-find-flag')].find(b => b.textContent === 'Aa').click();
  assert.equal(countText(), '1/1', `切到区分大小写后只该剩一处，实际 ${countText()}`);
  void bridge;
  panel.close();
});

test('Ctrl+F 再按一次：面板还在、计数不丢（只是把焦点放回查找框）', () => {
  const { panel } = panelFor();
  panel.openFind();
  findInput().value = '苹果';
  findInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  key(findInput(), 'Enter'); // 走到第二个命中
  assert.equal(countText(), '2/3');

  panel.openFind();
  assert.equal(searchPanelOpen(), true);
  assert.equal(countText(), '2/3', '再按 Ctrl+F 不该把用户的位置重置');  assert.equal(document.activeElement, findInput());
  panel.close();
});

test('Ctrl+H 展开替换行并把焦点放进替换框', () => {
  const { panel } = panelFor();
  panel.openFind();
  assert.equal(find('.mle-find-replace').classList.contains('is-visible'), false, '默认收起');
  panel.openReplace();
  assert.equal(find('.mle-find-replace').classList.contains('is-visible'), true);
  assert.equal(document.activeElement, replaceInput(), 'Ctrl+H 的意思是「我要打字替换」');
  panel.close();
});

test('替换行开着时再按 Ctrl+F 不会把它收起来', () => {
  const { panel } = panelFor();
  panel.openFind();
  panel.openReplace();
  panel.openFind();
  assert.equal(find('.mle-find-replace').classList.contains('is-visible'), true, 'Ctrl+F 不是「收起我正在做的事」');
  assert.equal(document.activeElement, findInput());
  panel.close();
});

test('Tab 从查找框跳到替换框，Shift+Tab 跳回查找框', () => {
  const { panel } = panelFor();
  panel.openFind();
  panel.openReplace();
  const first = findInput();
  const replaceField = replaceInput();
  first.focus();
  const forward = key(first, 'Tab');
  assert.equal(forward.defaultPrevented, true, 'Tab 应由面板处理');
  assert.equal(document.activeElement, replaceField, 'Tab 应把焦点移到替换框');
  const back = key(replaceField, 'Tab', { shift: true });
  assert.equal(back.defaultPrevented, true, 'Shift+Tab 应由面板处理');
  assert.equal(document.activeElement, first, 'Shift+Tab 应回到查找框');
  panel.close();
});
