/**
 * 大纲里的标题自动编号：与编辑区、导出同一套规则与同一份编号。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { OutlineProvider } = await import('../dist/test/outline.js');

function fakeDoc(path, text) {
  const uri = { toString: () => `file://${path}`, fsPath: path, path, scheme: 'file' };
  return { uri, getText: () => text, lineCount: text.split('\n').length };
}

/** 大纲树按先序摊平，只取 label。 */
function labels(outline) {
  const out = [];
  const walk = items => {
    for (const item of items) {
      out.push(item.label);
      walk(outline.getChildren(item));
    }
  };
  walk(outline.getChildren());
  return out;
}

const DOC = fakeDoc('/tmp/spec.md', [
  '# 规范',
  '',
  '## 范围',
  '',
  '### 细则',
  '',
  '## 1. 已编号',
  '',
  '## 附录',
  '',
].join('\n'));

test('编号开启时大纲显示编号，已带编号与主标题不重复，编号仍按顺序推进', () => {
  const outline = new OutlineProvider(() => true);
  outline.refresh(DOC);
  // `## 1. 已编号` 自己带号不重复显示，但它在编号序列里占第 2 位，附录因此是 3
  // —— 与导出 `applyNumbering` 的行为一致。
  assert.deepEqual(labels(outline), ['规范', '1 范围', '1.1 细则', '1. 已编号', '3 附录']);
});

test('编号关闭时大纲保持原文显示', () => {
  const outline = new OutlineProvider(() => false);
  outline.refresh(DOC);
  assert.deepEqual(labels(outline), ['规范', '范围', '细则', '1. 已编号', '附录']);
});

test('设置切换后 refreshNumbering 重建标签，不依赖文档变化', () => {
  let enabled = false;
  const outline = new OutlineProvider(() => enabled);
  outline.refresh(DOC);
  const root = outline.getChildren()[0];
  const before = outline.getChildren(root)[0];
  assert.equal(before.label, '范围');

  enabled = true;
  outline.refreshNumbering();
  const after = outline.getChildren(outline.getChildren()[0])[0];
  assert.equal(after.label, '1 范围');
  assert.equal(after, before, '同一标题项应复用，避免选中状态丢失');
  assert.equal(after.tooltip, '## 1 范围');

  enabled = false;
  outline.refreshNumbering();
  assert.equal(outline.getChildren(outline.getChildren()[0])[0].label, '范围');
});

test('文档内容变化后编号跟随重算', () => {
  const outline = new OutlineProvider(() => true);
  outline.refresh(DOC);
  outline.refresh(fakeDoc('/tmp/spec.md', '# 规范\n\n## 新增\n\n## 范围\n'));
  assert.deepEqual(labels(outline), ['规范', '1 新增', '2 范围']);
});

test('编号开关按文档取：同一窗口里两个文件互不影响', () => {
  const overrides = new Map([['file:///tmp/a.md', false]]);
  const outline = new OutlineProvider(doc => overrides.get(doc.uri.toString()) ?? true);
  const A = fakeDoc('/tmp/a.md', '# A\n\n## 子\n');
  const B = fakeDoc('/tmp/b.md', '# B\n\n## 子\n');

  outline.refresh(A);
  assert.deepEqual(labels(outline), ['A', '子'], 'A 被工具栏关掉编号');
  outline.refresh(B);
  assert.deepEqual(labels(outline), ['B', '1 子'], 'B 仍跟随设置显示编号');
});

test('同一文档的覆盖值变化后，refresh 即使文本没变也重建标签', () => {
  let enabled = false;
  const outline = new OutlineProvider(() => enabled);
  outline.refresh(DOC);
  assert.ok(labels(outline).includes('范围'));

  enabled = true;
  outline.refresh(DOC);
  assert.ok(labels(outline).includes('1 范围'), '文本没变但开关变了，不能沿用旧缓存');
});
