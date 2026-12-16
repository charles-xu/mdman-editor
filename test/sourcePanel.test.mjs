/**
 * 源码面板的开合状态机（`src/webview/extensions/sourceEdit.ts` 的 `createSourcePanel`）。
 *
 * ── 为什么专门测这一段 ──
 *
 * mermaid 与公式两个面板各写过一套「进/出编辑态要做的事」，然后**漂了**：
 * 公式用局部布尔并「先存旧状态再翻转」，mermaid 改成读
 * `dom.classList.contains('is-editing')`。同一件事两种写法，区别在于关闭时能不能
 * 拿到「关之前是否在编辑态」——公式靠它决定要不要提交，读到新状态就会把用户的
 * 修改默默丢掉（这就是公式面板第一版 Esc 丢字的 bug 形状）。
 *
 * 抽成共享控制器后，这条约束必须在**一处**被钉死。下面五条就是它的全部契约。
 * 用 jsdom 的最小 fake，不装真实编辑器：这里量的是状态机，不是排版。
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLElement = dom.window.HTMLElement;

const { createSourcePanel, editingSourceCount } = await import('../dist/test/sourceEdit.js');

/**
 * 登记表是**模块级**的（`sourceEdit.ts` 里就是如此，因为它要跨 NodeView 认领
 * Esc）。所以每个用例留下没关的面板会污染下一个——第一次跑这些测试时，
 * 「两种 kind 分开计数」读到了 3 而不是 1，正是前面两个用例各留了一个。
 * 每个用例结束后把建过的面板全部 `destroy()`，并把登记表清空当作前置条件。
 */
const created = [];
afterEach(() => {
  for (const p of created) p.destroy();
  created.length = 0;
  assert.equal(editingSourceCount(), 0, '用例结束时登记表必须清空');
});

/** 最小可用的面板：只要 `element`（判断 class）与登记项（判断是否在表里）。 */
function makePanel(kind = 'mermaid') {
  const element = document.createElement('div');
  document.body.append(element);
  const calls = { enter: [], leave: [] };
  const view = { fake: 'view' };
  const panel = createSourcePanel({
    root: element,
    kind,
    view,
    getPos: () => 3,
    nodeSize: () => 10,
    onEnter: wasEditing => calls.enter.push(wasEditing),
    onLeave: wasEditing => calls.leave.push(wasEditing),
  });
  created.push(panel);
  return { element, panel, calls, view };
}

test('打开：class 翻转、进入登记表、onEnter 收到 wasEditing=false', () => {
  const { element, panel, calls } = makePanel();
  assert.equal(panel.isEditing(), false);
  panel.open();
  assert.equal(panel.isEditing(), true);
  assert.ok(element.classList.contains('is-editing'));
  assert.ok(!element.classList.contains('is-preview'));
  assert.deepEqual(calls.enter, [false], '首次打开必须报 false');
  assert.equal(editingSourceCount('mermaid'), 1);
});

test('关闭：class 还原、移出登记表、onLeave 收到的是**翻转前**的状态', () => {
  const { element, panel, calls } = makePanel();
  panel.open();
  panel.close();
  assert.equal(panel.isEditing(), false);
  assert.ok(!element.classList.contains('is-editing'));
  assert.ok(element.classList.contains('is-preview'));
  // 关键：关闭时必须报 true。公式面板靠它决定「要不要提交」——
  // 报 false 就等于把用户的修改丢掉（公式第一版的 bug）。
  assert.deepEqual(calls.leave, [true], '关闭时必须报「关之前正在编辑」');
  assert.equal(editingSourceCount('mermaid'), 0);
});

test('重复 open 不重复登记，也不重复通知「刚打开」', () => {
  const { panel, calls } = makePanel();
  panel.open();
  panel.open();
  panel.open();
  assert.equal(panel.isEditing(), true);
  assert.equal(editingSourceCount('mermaid'), 1, '登记表里只能有一条');
  // mermaid 的渲染失败分支每敲一个字都会调 open()；光标搬运必须只发生一次，
  // 否则用户看到的仍然是「打一个字就跳到末尾」。
  assert.deepEqual(calls.enter, [false, true, true], '重复打开要标成 wasEditing=true');
});

test('重复 close 只提交一次', () => {
  const { panel, calls } = makePanel();
  panel.open();
  panel.close();
  panel.close();
  assert.deepEqual(calls.leave, [true], '关闭只该结算一次');
});

/**
 * `promote()`：把「查找临时露出」升格成真正的编辑态。
 *
 * 用户报的：「搜索内容到了 mermaid 编辑区，修改，没修改完，但因为没匹配了，直接关了
 * mermaid 编辑器，都找不到刚才在那修的」。查找露出源码是纯 CSS
 * （`:has(.mle-find-hit)`），一改字就不匹配、源码被收回。升格之后露出与否不再取决于
 * 查找结果。
 *
 * 关键：升格**不能**被当成「刚打开」——那会让 mermaid 把光标搬到源码末尾，用户点的
 * 位置就丢了。所以 `onEnter` 会收到 `reason='promote'`。
 */
test('promote：从「未编辑」升格，onEnter 收到 reason=promote', () => {
  const el = document.createElement('div');
  const reasons = [];
  const p = createSourcePanel({
    root: el,
    kind: 'mermaid',
    view: { fake: 'view2' },
    getPos: () => 3,
    nodeSize: () => 10,
    onEnter: (wasEditing, reason) => reasons.push([wasEditing, reason]),
  });
  created.push(p);

  assert.equal(p.isEditing(), false);
  p.promote();
  assert.equal(p.isEditing(), true, '升格之后必须是真的编辑态');
  assert.ok(el.classList.contains('is-editing'));
  assert.ok(!el.classList.contains('is-preview'), '预览类必须摘掉，否则源码仍是 display:none');
  assert.deepEqual(reasons, [[false, 'promote']]);
  assert.equal(editingSourceCount('mermaid'), 1, '升格也要进登记表，Esc 才能关掉它');
});

test('promote 在已经编辑时是空操作（幂等，可以每次按键都调）', () => {
  const el = document.createElement('div');
  const reasons = [];
  const p = createSourcePanel({
    root: el,
    kind: 'mermaid',
    view: { fake: 'view3' },
    getPos: () => 3,
    nodeSize: () => 10,
    onEnter: (wasEditing, reason) => reasons.push([wasEditing, reason]),
  });
  created.push(p);
  p.promote();
  p.promote();
  p.promote();
  assert.equal(p.isEditing(), true);
  // 第 2、3 次报 wasEditing=true，调用方据此跳过搬光标。
  assert.deepEqual(reasons, [[false, 'promote'], [true, 'promote'], [true, 'promote']]);
});

test('open 之后再 promote 仍是编辑态，登记表里也只有一条', () => {
  const el = document.createElement('div');
  const p = createSourcePanel({
    root: el,
    kind: 'mermaid',
    view: { fake: 'view4' },
    getPos: () => 3,
    nodeSize: () => 10,
  });
  created.push(p);
  p.open();
  p.promote();
  assert.equal(p.isEditing(), true);
  assert.equal(editingSourceCount('mermaid'), 1);
});

test('promote 之后 Esc 能关掉（升格过的面板仍然可收回）', () => {
  const el = document.createElement('div');
  const reasons = [];
  const p = createSourcePanel({
    root: el,
    kind: 'mermaid',
    view: { fake: 'view5' },
    getPos: () => 3,
    nodeSize: () => 10,
    onLeave: wasEditing => reasons.push(wasEditing),
  });
  created.push(p);
  p.promote();
  p.close();
  assert.equal(p.isEditing(), false);
  assert.deepEqual(reasons, [true], '关闭时仍要报「关之前正在编辑」，调用方才不会丢改动');
});

test('未打开就 close：不通知、不进登记表（幂等）', () => {
  const { panel, calls } = makePanel();
  panel.close();
  assert.equal(panel.isEditing(), false);
  assert.deepEqual(calls.leave, []);
  assert.equal(editingSourceCount(), 0);
});

test('destroy：摘掉登记项但不提交（节点已经没了，写回去是错的）', () => {
  const { panel, calls } = makePanel();
  panel.open();
  panel.destroy();
  assert.equal(panel.isEditing(), false);
  assert.equal(editingSourceCount('mermaid'), 0, '销毁后不能留在表里，否则 Esc 会去关一个不存在的面板');
  assert.deepEqual(calls.leave, [], '销毁不是「关闭」，不能触发提交');
});

test('destroy 之后再 close 不会把已摘掉的登记项加回来', () => {
  const { panel } = makePanel();
  panel.open();
  panel.destroy();
  panel.close();
  assert.equal(editingSourceCount(), 0);
});

test('两种 kind 分开计数，互不干扰', () => {
  const a = makePanel('mermaid');
  const b = makePanel('math');
  a.panel.open();
  b.panel.open();
  assert.equal(editingSourceCount('mermaid'), 1);
  assert.equal(editingSourceCount('math'), 1);
  assert.equal(editingSourceCount(), 2);
  a.panel.close();
  b.panel.close();
});