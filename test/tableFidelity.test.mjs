import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';
import MarkdownIt from 'markdown-it';

const dom = installDom();

const { serializeDocument } = await import('../dist/test/roundtripHarness.js');
const md = new MarkdownIt({ html: true });

const cells = source => {
  const row = md
    .render(source)
    .match(/<td[^>]*>([\s\S]*?)<\/td>/g);
  return (row ?? []).map(cell => cell.replace(/<[^>]+>/g, '').trim());
};

test('单元格里的转义竖线不丢内容', () => {
  const source = ['| a | b |', '| --- | --- |', '| x \\| y | z |', ''].join('\n');
  const serialized = serializeDocument(source);
  assert.deepEqual(cells(serialized), cells(source), `输出:\n${serialized}`);
});

test('多余的单元格按 GFM 截断，与渲染结果一致（不是额外丢失）', () => {
  // GFM: a row is truncated to the header's column count. markdown-it renders
  // `| x | y | z |` under a 2-column header as two cells, dropping `z`.
  // So dropping it here matches what a reader already sees - the property we
  // actually need to guarantee is render-equivalence, not byte-preservation of
  // malformed input.
  const source = ['| a | b |', '| --- | --- |', '| x | y | z |', ''].join('\n');
  const serialized = serializeDocument(source);
  assert.equal(md.render(serialized), md.render(source), `输出:\n${serialized}`);
  assert.deepEqual(cells(serialized), ['x', 'y']);
});

test('对齐标记读写一致', () => {
  const source = ['| 左 | 中 | 右 |', '| :--- | :---: | ---: |', '| a | b | c |', ''].join('\n');
  const serialized = serializeDocument(source);
  assert.ok(serialized.includes(':---'), `左对齐丢了:\n${serialized}`);
  assert.ok(serialized.includes(':---:'), `居中丢了:\n${serialized}`);
  assert.ok(serialized.includes('---:'), `右对齐丢了:\n${serialized}`);
  assert.equal(serializeDocument(serialized), serialized, '对齐不幂等');
});

test('单元格内的 <br> 保留', () => {
  const source = ['| a | b |', '| --- | --- |', '| 第一行<br>第二行 | z |', ''].join('\n');
  const serialized = serializeDocument(source);
  assert.ok(serialized.includes('第一行<br>第二行'), serialized);
});

test('列宽属性不写进 Markdown', () => {
  const source = ['| a | b |', '| --- | --- |', '| 1 | 2 |', ''].join('\n');
  const serialized = serializeDocument(source);
  assert.ok(!/style=|colgroup|width/i.test(serialized), `宽度泄漏到源码:\n${serialized}`);
});
