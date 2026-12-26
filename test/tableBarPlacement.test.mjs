/**
 * 表格控制条的摆放口径。
 *
 * **固定锚点：表格上沿上方、右边缘对齐表格右端**，在表头上方，不挡正在编辑的单元格。
 * 表格操作的主路径是右键菜单，控制条只当发现性入口。
 *
 * 纯几何，不需要布局引擎，所以走 esbuild 的单文件入口，不用真编辑器。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { placeTableBar, TABLE_GAP, EDGE_PAD } = await import('../dist/test/tableBarPlacement.js');

const BAR = { width: 300, height: 26 };
const VIEWPORT = { width: 1000, height: 800 };
/** 一张占满内容宽度的表，纵向从 300 到 500。 */
const TABLE = { top: 300, bottom: 500, left: 100, right: 900 };

const place = overrides =>
  placeTableBar({
    bar: BAR,
    table: TABLE,
    hostTop: 0,
    viewport: VIEWPORT,
    ...overrides,
  });

test('贴在表格上沿上方，右边缘与表格对齐', () => {
  const out = place({});
  assert.equal(out.top, TABLE.top - BAR.height - TABLE_GAP);
  assert.equal(out.left + BAR.width, TABLE.right);
  assert.equal(out.left, TABLE.right - BAR.width);
});

test('只夹上界：表格顶滚出视口后钉在 hostTop 下方', () => {
  const out = place({ table: { top: -200, bottom: 40, left: 100, right: 900 }, hostTop: 71 });
  assert.equal(out.top, 73);
});

test('不夹下界：表格还在视口下方时控制条跟着待在视口外，不被按在底边', () => {
  const below = { top: 1400, bottom: 1500, left: 100, right: 900 };
  const out = place({ table: below });
  assert.equal(out.top, below.top - BAR.height - TABLE_GAP);
  // 关键：不能变成「贴在底边」的 800-26-4。
  assert.notEqual(out.top, VIEWPORT.height - BAR.height - EDGE_PAD);
});

test('表格贴右边缘时控制条夹回视口内', () => {
  const out = place({ table: { top: 300, bottom: 500, left: 800, right: 1200 } });
  assert.equal(out.left, VIEWPORT.width - BAR.width - EDGE_PAD);
});

test('表格右边缘内收时控制条仍右对齐表格', () => {
  const out = place({ table: { top: 300, bottom: 500, left: -20, right: 500 } });
  assert.equal(out.left + BAR.width, 500);
  assert.equal(out.left, 200);
});

test('窄视口（比控制条还窄）不产生负数位置', () => {
  const out = place({
    table: { top: 300, bottom: 500, left: 0, right: 200 },
    viewport: { width: 200, height: 800 },
  });
  // `viewport.width - bar.width - EDGE_PAD` 是负的，`min` 取到它、`max` 再抬回 4。
  assert.equal(out.left, EDGE_PAD);
});
