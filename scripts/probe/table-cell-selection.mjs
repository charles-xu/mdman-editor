/**
 * 探针：表格单元格选中高亮不能盖住文字。
 *
 * 为什么需要真机：这是个**绘制顺序**的问题。旧实现是
 *
 *   .selectedCell:after { position:absolute; inset:0; background: var(--vscode-editor-selectionBackground) }
 *
 * 伪元素铺满整格、画在文字**上面**，而主题变量是不透明色（深色 #264F78、
 * 浅色 #ADD6FF），于是选中后整格变成一块实色，字全被盖住。jsdom 没有布局、
 * 也不实现伪元素的 `getComputedStyle`，这条在任何单测里都看不见；只有真引擎
 * 才能回答「谁画在上面」。
 *
 * 判据（全部用真实的 shift+点击**造出** CellSelection，再量计算样式）：
 *   1. 选中后单元格真的带上 `selectedCell`（先自检交互成立）；
 *   2. `.selectedCell` 没有铺满整格的伪元素覆盖层（`::after` 不产出背景盒）；
 *   3. 单元格自己的 `background-color` 是**半透明**的主题色；
 *   4. 文字色与「半透明底叠在编辑区底色上」的对比度 ≥ 4.5:1，即内容读得清。
 */
import { finish, report, requireEnv, webviewPage, withBrowser } from './lib.mjs';

const content = [
  '选中测试前的正文。', '',
  '| 甲 | 乙 |', '| --- | --- |', '| 第一行 A | 第一行 B |', '| 第二行 A | 第二行 B |', '',
  '选中测试后的正文。', '',
].join('\n');

/**
 * 注入**真实主题色**再挂载编辑器。
 *
 * 不能靠 CSS 自带的回退值：回退的 `rgba(0,120,212,.3)` 恰好是半透明的，只有真实的、
 * 不透明的主题值才会暴露「覆盖层盖住文字」这个缺陷。
 */
const THEME = `
  :root {
    --vscode-editor-background: #1e1e1e;
    --vscode-editor-foreground: #d4d4d4;
    --vscode-editor-selectionBackground: #264f78;   /* 深色主题真实值，不透明 */
    --vscode-widget-border: #454545;
  }
`;

const html = webviewPage({ content, themeCss: THEME });

let failures = 0;

await withBrowser({ html, width: 1000, height: 700, label: 'cell-selection' }, async ({ evaluate, waitFor, click }) => {
  await waitFor(`!!document.querySelector('.mle-content table td')`, { what: '表格挂载' });

  /** 某个单元格内容区域的屏幕坐标（避开边框，取靠左的文字起始处）。 */
  const cellPoint = row =>
    evaluate(`(() => {
      const cells = document.querySelectorAll('.mle-content table tr')[${row}].querySelectorAll('td');
      const r = cells[${row === 1 ? 1 : 0}].getBoundingClientRect();
      return JSON.stringify({ x: Math.round(r.left + 10), y: Math.round(r.top + r.height / 2) });
    })()`);

  // 点进第一格，再 shift+点第二格 → prosemirror-tables 建 CellSelection。
  const first = JSON.parse(await cellPoint(1));
  const second = JSON.parse(await cellPoint(2));
  requireEnv(Number.isFinite(first.x) && Number.isFinite(second.x), '拿不到单元格的屏幕坐标');
  await click(first);
  await new Promise(r => setTimeout(r, 150));
  await click(second, { modifiers: 8 /* Shift */ });
  await new Promise(r => setTimeout(r, 200));

  const selected = await evaluate(`document.querySelectorAll('.mle-content .selectedCell').length`);
  failures += report('shift+点击确实选中了单元格', selected > 0, `选中 ${selected} 格`);
  if (selected === 0) finish(failures); // 后面的断言都以「选中成立」为前提

  const style = JSON.parse(await evaluate(`(() => {
    const cell = document.querySelector('.mle-content .selectedCell');
    const cs = getComputedStyle(cell);
    const after = getComputedStyle(cell, '::after');
    const host = getComputedStyle(document.querySelector('.mle-host'));
    return JSON.stringify({
      cellBackground: cs.backgroundColor,
      afterContent: after.content,
      afterPosition: after.position,
      afterBackground: after.backgroundColor,
      textColor: cs.color,
      hostBackground: host.backgroundColor,
    });
  })()`));

  // 1. 不再有铺满整格的伪元素覆盖层（它曾经画在文字上面）。
  const overlay = style.afterContent !== 'none' && style.afterContent !== 'normal'
    && style.afterBackground !== 'rgba(0, 0, 0, 0)';
  failures += report('选中格没有覆盖层伪元素', !overlay,
    overlay ? `::after content=${style.afterContent} bg=${style.afterBackground}` : '::after 不产出背景盒');

  // 2. 高亮落在单元格自己的背景上，而且必须是半透明的（否则深色主题下是一块实色）。
  const rgba = parseCssRgba(style.cellBackground);
  requireEnv(rgba, `解析不了背景色：${style.cellBackground}`);
  const opaque = rgba.a >= 0.999;
  failures += report('选中格背景来自单元格自身且半透明', !opaque,
    `${style.cellBackground}（alpha ${rgba.a}）`);

  // 3. 文字与「选中底色叠在编辑区底色上」的对比度 —— 内容真的读得清。
  const host = parseCssRgba(style.hostBackground) ?? { r: 30, g: 30, b: 30, a: 1 };
  const blended = {
    r: rgba.r * rgba.a + host.r * (1 - rgba.a),
    g: rgba.g * rgba.a + host.g * (1 - rgba.a),
    b: rgba.b * rgba.a + host.b * (1 - rgba.a),
  };
  const ratio = contrast(parseCssRgba(style.textColor), blended);
  failures += report('选中格文字对比度 ≥ 4.5:1', ratio >= 4.5, `${ratio.toFixed(2)}:1`);

  finish(failures);
});

/** `rgb(...)` / `rgba(...)` / `color(srgb ...)` 都收；解析不了返回 null。 */
function parseCssRgba(value) {
  if (!value) return null;
  const rgb = /rgba?\(([^)]+)\)/.exec(value);
  if (rgb) {
    const parts = rgb[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    if (parts.length < 3 || parts.some(Number.isNaN)) return null;
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  }
  const srgb = /color\(srgb\s+([^)]+)\)/.exec(value);
  if (srgb) {
    const parts = srgb[1].split(/[\s/]+/).filter(Boolean).map(Number);
    if (parts.length < 3) return null;
    return { r: parts[0] * 255, g: parts[1] * 255, b: parts[2] * 255, a: parts.length > 3 ? parts[3] : 1 };
  }
  return null;
}

/** WCAG 相对亮度对比度。 */
function contrast(fg, bg) {
  const channel = v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lum = c => 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
  const a = lum(fg);
  const b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}