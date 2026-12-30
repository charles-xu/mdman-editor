import { test } from 'node:test';
import assert from 'node:assert/strict';

const { OutlineProvider } = await import('../dist/test/outline.js');
const { FigureProvider } = await import('../dist/test/figures.js');
const { AssetProvider } = await import('../dist/test/assetProvider.js');

function fakeDoc(file, text) {
  const uri = { toString: () => `file://${file}`, fsPath: file, path: file, scheme: 'file' };
  return { uri, getText: () => text, lineCount: text.split('\n').length };
}

const DOC_A = fakeDoc('/tmp/sidebar-a/a.md', '# A\n\n## 子\n\n```mermaid\ngraph LR\nA-->B\n```\n\n![图](assets/a.png)\n');
const DOC_B = fakeDoc('/tmp/sidebar-b/b.md', '# B\n\n```mermaid\ngraph TD\nC-->D\n```\n\n![图](assets/b.png)\n');

test('切换文档后侧栏复用缓存项，不重新创建 TreeItem', () => {
  const outline = new OutlineProvider();
  outline.refresh(DOC_A);
  const outlineA = outline.getChildren()[0];
  outline.refresh(DOC_B);
  const outlineB = outline.getChildren()[0];
  assert.notEqual(outlineA, outlineB);
  outline.refresh(DOC_A);
  assert.equal(outline.getChildren()[0], outlineA, '大纲应复用 A 的缓存项');

  const figures = new FigureProvider();
  figures.refresh(DOC_A);
  const figureA = figures.getChildren()[0];
  figures.refresh(DOC_B);
  const figureB = figures.getChildren()[0];
  assert.notEqual(figureA, figureB);
  figures.refresh(DOC_A);
  assert.equal(figures.getChildren()[0], figureA, '图表索引应复用 A 的缓存项');

  const assets = new AssetProvider();
  assets.refresh(DOC_A);
  const assetA = assets.getChildren()[0];
  assets.refresh(DOC_B);
  const assetB = assets.getChildren()[0];
  assert.notEqual(assetA, assetB);
  assets.refresh(DOC_A);
  assert.equal(assets.getChildren()[0], assetA, '资源索引应复用 A 的缓存项');
});

test('同一文档内容变化时缓存失效并重建', () => {
  const outline = new OutlineProvider();
  outline.refresh(DOC_A);
  const before = outline.getChildren()[0];
  const changed = fakeDoc('/tmp/sidebar-a/a.md', '# A2\n');
  outline.refresh(changed);
  const after = outline.getChildren()[0];
  assert.notEqual(after, before, '文本变化后不能复用旧标题项');
  assert.equal(after.label, 'A2');
});
