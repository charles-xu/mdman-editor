/**
 * 探针：工具栏「平铺」按钮真的把正文撑满可用宽度、再点回到默认居中窄栏。
 *
 * 判据（先自检、后判定）：
 *   1. 默认（关）：窗口 1000 宽时，`.mle-content` 是 820px 居中窄栏（两侧留白
 *      各 ≈ (host 内宽 − 32 − 820) / 2，明显 > 16）；
 *   2. 点「平铺」：`.mle-host` 带 `is-fill-width`，内容根宽 = 宿主可用宽 − 32px
 *      （左右各 16），且左边距落到宿主左边 + 16（不再居中）；
 *   3. 表格随正文变宽：表格宽度 > 820 时也算通过（默认 820 栏里的表格更窄）；
 *   4. 再点一次：类移除、内容根回到 820 居中（宽度与进入前一致）；
 *   5. 状态写进 webview state 的 `fillWidth` 键，默认关。
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DIST, finish, report, requireEnv, withBrowser } from './lib.mjs';

const lines = ['# 平铺探针', ''];
for (let i = 1; i <= 8; i += 1) lines.push(`第 ${i} 段正文。`, '');
lines.push('| 列A | 列B |', '| --- | --- |', '| 值1 | 值2 |', '');
const content = lines.join('\n');

const options = {
  blankLines: 'preserve', imageFolder: 'assets', mermaidTheme: 'redux-color', mermaidLook: 'neo',
  fontFamily: '', fontSize: 0, lineHeight: 0, paragraphSpacing: 0, headingNumbering: 'off',
  autoPair: true, spellWords: [], spellFlag: [], minimalEditThreshold: 32768,
};

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<link rel="stylesheet" href="${pathToFileURL(path.join(DIST, 'webview.css')).href}">
<style>body{margin:0;overflow:hidden;width:100%;height:100%}</style></head><body>
<div id="live-editor"></div>
<script>
window.__state = undefined;
window.acquireVsCodeApi = function () {
  let state;
  return {
    postMessage: function (message) {
      if (message && message.type === 'ready') {
        setTimeout(function () {
          window.dispatchEvent(new MessageEvent('message', { data: {
            type: 'init', protocolVersion: message.protocolVersion, viewGeneration: message.viewGeneration,
            documentVersion: 1, resourceBase: '', loss: null,
            options: ${JSON.stringify(options)}, content: ${JSON.stringify(content)},
          } }));
        }, 40);
      }
    },
    getState: function () { return state; },
    setState: function (value) { state = value; window.__state = value; },
  };
};
</script>
<script type="module" src="${pathToFileURL(path.join(DIST, 'webview.js')).href}"></script>
</body></html>`;

const MEASURE = `(() => {
  const host = document.querySelector('.mle-host');
  const root = document.querySelector('.mle-content');
  const hr = host.getBoundingClientRect();
  const rr = root.getBoundingClientRect();
  const zoom = parseFloat(getComputedStyle(root).zoom) || 1;
  const table = root.querySelector('table');
  return {
    winW: window.innerWidth,
    hostPadL: parseFloat(getComputedStyle(host).paddingLeft),
    hostPadR: parseFloat(getComputedStyle(host).paddingRight),
    hostLeft: hr.left, hostRight: hr.right, hostW: hr.width,
    rootLeft: rr.left, rootW: rr.width / zoom,
    gapLeft: rr.left - hr.left, gapRight: hr.right - rr.right,
    tableW: table ? table.getBoundingClientRect().width / zoom : null,
    hasClass: host.classList.contains('is-fill-width'),
    fillState: (window.__state && window.__state.fillWidth) === true,
  };
})()`;

const CLICK = `(() => {
  const btn = document.querySelector('.mle-tb-btn[data-id="fill-width-toggle"]');
  if (!btn) return 'missing';
  btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  return btn.classList.contains('is-active') ? 'on' : 'off';
})()`;

let failures = 0;
await withBrowser({ html, width: 1000, height: 800, label: 'fill-width' }, async ({ evaluate, waitFor, close }) => {
  await waitFor(`!!document.querySelector('.mle-content h1')`, { what: '编辑器渲染出标题' });
  const before = await evaluate(MEASURE);
  requireEnv(before.rootW > 0, '内容根没有布局宽度');
  console.log(`  环境自检：窗口 ${before.winW}，内容根 ${before.rootW.toFixed(1)}（居中 gapL ${before.gapLeft.toFixed(1)} / gapR ${before.gapRight.toFixed(1)}）`);

  failures += report('默认关：没有 is-fill-width 类', before.hasClass === false);
  failures += report('默认关：正文是 820px 居中窄栏', Math.abs(before.rootW - 820) <= 1, `实际 ${before.rootW.toFixed(1)}`);
  failures += report('默认关：两侧有明显留白（> 16）', before.gapLeft > 16 && before.gapRight > 16, `左 ${before.gapLeft.toFixed(1)} 右 ${before.gapRight.toFixed(1)}`);

  const clicked = await evaluate(CLICK);
  failures += report('工具栏有「平铺」按钮', clicked !== 'missing', String(clicked));
  await waitFor(`document.querySelector('.mle-host').classList.contains('is-fill-width')`, { what: '进入平铺（类已加上）' });

  const after = await evaluate(MEASURE);
  const expectedW = after.hostW - 32;
  failures += report('平铺：宿主左右内边距 = 16px', Math.abs(after.hostPadL - 16) <= 0.5 && Math.abs(after.hostPadR - 16) <= 0.5, `实际 ${after.hostPadL} / ${after.hostPadR}`);
  failures += report('平铺：内容根宽 = 宿主宽 − 32（左右各 16）', Math.abs(after.rootW - expectedW) <= 1, `期望 ${expectedW.toFixed(1)}，实际 ${after.rootW.toFixed(1)}`);
  failures += report('平铺：正文靠左贴 16px（不再居中）', Math.abs(after.gapLeft - 16) <= 1 && Math.abs(after.gapRight - 16) <= 1, `左 ${after.gapLeft.toFixed(1)} 右 ${after.gapRight.toFixed(1)}`);
  failures += report('平铺：表格随正文变宽（> 820 的窄栏）', after.tableW !== null && after.tableW > 820, `表格宽 ${after.tableW?.toFixed(1)}`);
  failures += report('平铺：状态写进 webview state 的 fillWidth 键', after.fillState === true);
  failures += report('平铺：按钮点亮', (await evaluate(`document.querySelector('.mle-tb-btn[data-id="fill-width-toggle"]').classList.contains('is-active')`)) === true);

  await evaluate(CLICK);
  await waitFor(`!document.querySelector('.mle-host').classList.contains('is-fill-width')`, { what: '退出平铺' });
  const back = await evaluate(MEASURE);
  failures += report('关闭：正文回到 820px 居中窄栏', Math.abs(back.rootW - 820) <= 1 && Math.abs(back.gapLeft - before.gapLeft) <= 1, `实际 ${back.rootW.toFixed(1)}，gapL ${back.gapLeft.toFixed(1)}`);
  failures += report('关闭：fillWidth 状态为 false', back.fillState === false);
  close();
});
finish(failures);
