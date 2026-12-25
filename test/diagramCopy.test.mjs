/**
 * 放大查看层的「复制」：把 Mermaid 图复制成 PNG 图片（失败退回 SVG 文本）。
 *
 * 这里测的是状态机与输出形态（注入 env，不碰真实剪贴板 / canvas）：
 *   - PNG 路径：用 2x 画布光栅化，写 `image/png` 的 ClipboardItem；
 *   - PNG 失败 → 退回 `navigator.clipboard.writeText(SVG 文本)`；
 *   - 两条都失败 → 'failed'；
 *   - SVG 文本带 xmlns 与像素宽高、去掉 style（否则图片加载后又被 max-width 缩回）；
 *   - 查看层按钮：顶部居中工具条里 编辑/复制/删除/退出 一排；点复制有就地反馈。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { copyDiagramImage, svgMarkupForCopy, diagramPixelSize, COPY_SCALE } = await import(
  '../dist/test/diagramCopy.js'
);
const { ruleBody, themeCss } = await import('./fixtures/cssRule.mjs');

function makeSvg(width = 400, height = 200) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('style', 'max-width: 400px');
  svg.innerHTML = '<rect width="400" height="200" fill="#fff"></rect><text>A</text>';
  return svg;
}

test('diagramPixelSize：优先读像素 width/height，退 viewBox，再退兜底', () => {
  assert.deepEqual(diagramPixelSize(makeSvg(400, 200)), { width: 400, height: 200 });
  assert.deepEqual(diagramPixelSize(makeSvg(300, 150)), { width: 300, height: 150 });
  const bare = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  assert.deepEqual(diagramPixelSize(bare), { width: 800, height: 600 });
});

test('svgMarkupForCopy：补 xmlns、写死像素宽高、去掉 style（防被 max-width 缩回）', () => {
  const svg = makeSvg(400, 200);
  const text = svgMarkupForCopy(svg);
  assert.match(text, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, '缺 xmlns 时 Image 加载会失败');
  assert.match(text, /width="400"/, '应保留像素宽');
  assert.match(text, /height="200"/, '应保留像素高');
  assert.doesNotMatch(text, /style=/, 'style 必须去掉，否则复制的图会被缩回编辑区宽度');
  assert.match(text, /<rect/, '图形内容必须保留');
});

test('PNG 路径：用 2x 画布光栅化并写 image/png 的 ClipboardItem', async () => {
  const svg = makeSvg(400, 200);
  const written = [];
  let rasterArgs = null;
  const outcome = await copyDiagramImage(svg, {
    write: async items => { written.push(items); },
    writeText: async () => { throw new Error('不该走到文本兜底'); },
    rasterize: async (text, w, h, scale) => {
      rasterArgs = { w, h, scale, hasSvg: /<svg/.test(text) };
      return new Blob(['png'], { type: 'image/png' });
    },
    ClipboardItemCtor: class { constructor(types) { this.types = types; } },
  });
  assert.equal(outcome, 'png');
  assert.equal(written.length, 1);
  assert.deepEqual(rasterArgs, { w: 400, h: 200, scale: COPY_SCALE, hasSvg: true });
  const item = written[0][0];
  assert.equal(item.types['image/png'] instanceof Blob, true, '写入的必须是以 image/png 为键的 PNG Blob');
  assert.equal(COPY_SCALE, 2, '2x 画布，字迹清晰又不至于太大');
});

test('PNG 失败（光栅化返回 null 或写剪贴板被拒）→ 退回 SVG 文本，返回 svg', async () => {
  const svg = makeSvg(400, 200);
  const texts = [];
  const outcome = await copyDiagramImage(svg, {
    write: async () => { throw new Error('无剪贴板权限'); },
    writeText: async text => { texts.push(text); },
    rasterize: async () => new Blob(['png'], { type: 'image/png' }),
    ClipboardItemCtor: class { constructor(types) { this.types = types; } },
  });
  assert.equal(outcome, 'svg');
  assert.equal(texts.length, 1);
  assert.match(texts[0], /^<svg[^>]*xmlns=/, '退回内容应是可独立打开的 SVG 文本');
});

test('两条路都走不通 → failed（不抛错，按钮据此显示复制失败）', async () => {
  const svg = makeSvg(400, 200);
  const outcome = await copyDiagramImage(svg, {
    write: undefined,
    writeText: async () => { throw new Error('被拒'); },
    rasterize: async () => null,
    ClipboardItemCtor: undefined,
  });
  assert.equal(outcome, 'failed');
});

test('没有 ClipboardItem 或没有 write 时直接走文本兜底', async () => {
  const svg = makeSvg(100, 50);
  const texts = [];
  const outcome = await copyDiagramImage(svg, {
    write: async () => { throw new Error('不应被调用'); },
    writeText: async text => { texts.push(text); },
    rasterize: async () => { throw new Error('不应被调用'); },
    ClipboardItemCtor: undefined,
  });
  assert.equal(outcome, 'svg');
  assert.match(texts[0], /width="100" height="50"/);
});

test('CSS：查看层工具条居中放顶部，按钮同一套基础样式，删除红色、退出带分隔线', () => {
  const css = themeCss();
  const chrome = ruleBody(css, '.mle-diagram-chrome');
  assert.ok(chrome, '缺少 .mle-diagram-chrome 规则');
  assert.match(chrome, /position:\s*fixed/, '工具条固定在窗口上');
  assert.match(chrome, /top:\s*14px/, '放在顶部');
  assert.match(chrome, /left:\s*50%/, '水平居中');
  assert.match(chrome, /transform:\s*translateX\(-50%\)/, 'translateX 居中');
  assert.match(chrome, /display:\s*flex/, '按钮排成一排');

  const btn = ruleBody(css, '.mle-diagram-btn');
  assert.ok(btn, '缺少 .mle-diagram-btn 基础规则');

  const del = ruleBody(css, '.mle-diagram-btn.mle-diagram-delete');
  assert.ok(del, '缺少删除按钮的语义样式');
  assert.match(del, /errorForeground/, '删除按钮用危险色');

  const quit = ruleBody(css, '.mle-diagram-btn.mle-diagram-close');
  assert.ok(quit, '缺少退出按钮样式');
  assert.match(quit, /border-left/, '退出与前面动作之间有分隔线');

  // 旧的「钉在两角」规则必须不存在（否则按钮会同时定位到角落和工具条里）。
  assert.doesNotMatch(css, /\.mle-diagram-close\s*\{[^}]*position:\s*fixed/, '旧的右上角固定定位规则应已移除');
  assert.doesNotMatch(css, /\.mle-diagram-delete\s*\{[^}]*position:\s*fixed/, '旧的左上角固定定位规则应已移除');
});
