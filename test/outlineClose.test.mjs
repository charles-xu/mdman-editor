/**
 * 大纲面板在文档关闭后的行为（`OutlineProvider`）。
 *
 * ── 用户报的 ──
 *
 * 「当文档关闭时，大纲窗口和内容都还在。」——关掉文件后，大纲树仍然列着那个文件
 * 的标题，点进去也跳不动。
 *
 * ── 为什么是 `clear()` 而不是 `refresh(undefined)` ──
 *
 * `refresh()` 的契约是「没有新文档就别动」——滚动时每一帧都会调它，若把
 * `undefined` 当成「清空」，滚一下大纲就空了。所以关闭文档必须走一个**语义相反**的
 * 方法。这两条测试钉住的正是这个区别。
 *
 * 另外 `OutlineProvider` 是**单例**，服务所有文档。关掉 B 时 A 的大纲必须留着，
 * 所以 `isShowing()` 判断的是「面板当前指向的是不是被关的那一个」。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

/**
 * `outline.ts` 只在模块顶层用到 `vscode.TreeItem` / `EventEmitter`，
 * 用最小桩把它顶住即可——这里测的是状态机，不是渲染。
 */
const stub = {
  EventEmitter: class {
    constructor() {
      this.listeners = [];
      this.event = listener => {
        this.listeners.push(listener);
        return { dispose() {} };
      };
    }
    fire(value) {
      for (const listener of this.listeners) listener(value);
    }
    dispose() {}
  },
  TreeItem: class {
    constructor(label, state) {
      this.label = label;
      this.collapsibleState = state;
    }
  },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  ThemeIcon: class {
    constructor(id) {
      this.id = id;
    }
  },
};

const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const Module = require('node:module');
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return stub;
  return originalLoad.call(this, request, parent, isMain);
};

const { OutlineProvider } = await import('../dist/test/outline.js');

/** 假文档：只需要 `uri` 与 `getText`。 */
function fakeDoc(path, text) {
  const uri = { toString: () => `file://${path}`, fsPath: path, path, scheme: 'file' };
  return { uri, getText: () => text, lineCount: text.split('\n').length };
}

const DOC_A = fakeDoc('/tmp/a.md', '# A 标题\n\n正文\n');
const DOC_B = fakeDoc('/tmp/b.md', '# B 标题\n\n正文\n');

test('指向文档后，大纲列出它的标题', () => {
  const outline = new OutlineProvider();
  outline.refresh(DOC_A);
  assert.deepEqual(outline.getChildren().map(item => item.label), ['A 标题']);
  assert.equal(outline.isShowing(DOC_A), true);
  assert.equal(outline.isShowing(DOC_B), false);
});

test('refresh(undefined) 保留当前文档（滚动时不能清空）', () => {
  const outline = new OutlineProvider();
  outline.refresh(DOC_A);
  outline.refresh(undefined);
  assert.equal(outline.isShowing(DOC_A), true, 'undefined 不是「清空」的意思');
  assert.deepEqual(outline.getChildren().map(item => item.label), ['A 标题']);
});

test('clear() 真的清空：大纲不再指向任何文档', () => {
  const outline = new OutlineProvider();
  outline.refresh(DOC_A);
  outline.clear();
  assert.equal(outline.isShowing(DOC_A), false);
  assert.deepEqual(outline.getChildren(), [], '关闭后不该再列出标题');
  // 清空后还能重新指向另一份文档。
  outline.refresh(DOC_B);
  assert.deepEqual(outline.getChildren().map(item => item.label), ['B 标题']);
});

test('关掉 B 时 A 的大纲必须留着（单例，服务所有文档）', () => {
  const outline = new OutlineProvider();
  outline.refresh(DOC_A);
  // 模拟「关闭 B」：面板指向的是 A，`isShowing(B)` 为 false，不该清空。
  assert.equal(outline.isShowing(DOC_B), false);
  assert.deepEqual(outline.getChildren().map(item => item.label), ['A 标题']);
});

test('clear() 在已经清空时是空操作（幂等）', () => {
  const outline = new OutlineProvider();
  outline.clear();
  assert.deepEqual(outline.getChildren(), []);
  outline.refresh(DOC_A);
  outline.clear();
  outline.clear();
  assert.deepEqual(outline.getChildren(), []);
});

test('clear() 会通知视图刷新，而不是只改内部状态', () => {
  const outline = new OutlineProvider();
  outline.refresh(DOC_A);
  let fired = 0;
  outline.onDidChangeTreeData(() => {
    fired += 1;
  });
  outline.clear();
  assert.equal(fired, 1, '清空必须触发 onDidChangeTreeData，否则 UI 不会重画');
});

test('标题失去子标题后，复用的树项必须去掉折叠箭头', () => {
  const outline = new OutlineProvider();
  outline.refresh(fakeDoc('/tmp/tree.md', '# 标题\n\n## 子标题\n'));
  const root = outline.getChildren()[0];
  assert.equal(root.collapsibleState, stub.TreeItemCollapsibleState.Expanded);
  // 子标题升为同级：父标题自身没变，但不再有 children。
  outline.refresh(fakeDoc('/tmp/tree.md', '# 标题\n\n# 子标题\n'));
  const after = outline.getChildren()[0];
  assert.equal(after, root, '同一标题项应复用');
  assert.equal(after.collapsibleState, stub.TreeItemCollapsibleState.None, '没有子标题后不应保留下拉箭头');
});
