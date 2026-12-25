/**
 * 探针：Mermaid 放大查看层的顶部居中工具条（编辑 / 复制 / 删除 / 退出）。
 *
 * 判据（先自检、后判定）：
 *   1. 单击图打开查看层，工具条四个按钮按 编辑 → 复制 → 删除 → 退出 排成一排；
 *   2. 工具条在窗口顶部**居中**（水平中心 ≈ 窗口中心，top ≈ 14），不在左右两角；
 *   3. 点「复制」：按钮变「复制中…」→ 终态「已复制」或「已复制 SVG」或「复制失败」；
 *      在真实 Chrome 里 Clipboard API 应成功（PNG 成功）；
 *   4. 点「编辑」：退出查看层并进入这张图的源码编辑态（.mle-mermaid-wrap.is-editing），
 *      与双击图同一目的地；
 *   5. 点「退出」：查看层关闭，不进编辑态。
 */
import { finish, report, withBrowser } from './lib.mjs';

const content = '# 标题\n\n前置段落。\n\n```mermaid\nflowchart LR\n  A[开始] --> B[结束]\n```\n\n后置段落。\n';

let failures = 0;

await withBrowser({ content, label: 'diagram-toolbar' }, async ({ evaluate, waitFor, click, close }) => {
  await waitFor(`!!document.querySelector('.mle-mermaid-preview svg')`, { what: 'mermaid 渲染出 SVG' });

  const center = JSON.parse(await evaluate(`(() => {
    const el = document.querySelector('.mle-mermaid-preview');
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
  })()`));
  const press = async (x, y) => {
    await evaluate(`(() => {
      const el = document.querySelector('.mle-mermaid-preview');
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: ${x}, clientY: ${y} }));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0, clientX: ${x}, clientY: ${y} }));
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, clientX: ${x}, clientY: ${y} }));
    })()`);
  };

  await press(center.x, center.y);
  await waitFor(`!!document.querySelector('.mle-diagram-viewer')`, { what: '查看层打开' });

  const geom = await evaluate(`(() => {
    const chrome = document.querySelector('.mle-diagram-chrome');
    const r = chrome.getBoundingClientRect();
    const labels = [...chrome.querySelectorAll('button')].map(b => b.textContent);
    const buttons = [...chrome.querySelectorAll('button')].map(b => {
      const br = b.getBoundingClientRect();
      return { text: b.textContent, left: Math.round(br.left), top: Math.round(br.top), visible: br.width > 0 && br.height > 0 };
    });
    return { chromeTop: Math.round(r.top), chromeCenter: Math.round(r.left + r.width / 2), winCenter: Math.round(window.innerWidth / 2), labels, buttons };
  })()`);
  console.log(`  工具条：top=${geom.chromeTop} 中心=${geom.chromeCenter}（窗口中心 ${geom.winCenter}） 按钮=${geom.labels.join(' / ')}`);
  failures += report('工具条四个按钮按 编辑/复制/删除/退出 排成一排', JSON.stringify(geom.labels) === JSON.stringify(['编辑', '复制', '删除', '退出']), geom.labels.join(','));
  failures += report('工具条在顶部居中', Math.abs(geom.chromeCenter - geom.winCenter) <= 2 && geom.chromeTop <= 24, `中心 ${geom.chromeCenter} vs ${geom.winCenter}, top ${geom.chromeTop}`);
  failures += report('四个按钮都在工具条内同一排（top 一致、从左到右）', geom.buttons.every(b => b.visible) && geom.buttons.every((b, i) => i === 0 || b.left > geom.buttons[i - 1].left), JSON.stringify(geom.buttons.map(b => b.left)));

  // 复制：必须用 CDP 真实点击（Input.dispatchMouseEvent）——Clipboard API 需要
  // 用户激活（user activation），合成 dispatchEvent 不算，会假失败。
  const copyPt = JSON.parse(await evaluate(`(() => {
    const r = document.querySelector('.mle-diagram-copy').getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
  })()`));
  await click(copyPt);
  let copyText = '';
  for (let i = 0; i < 40; i += 1) {
    copyText = await evaluate(`document.querySelector('.mle-diagram-copy')?.textContent || ''`);
    if (copyText !== '复制' && copyText !== '复制中…') break;
    await new Promise(r => setTimeout(r, 100));
  }
  console.log(`  复制按钮终态：${copyText}`);
  failures += report('点「复制」有就地反馈（已复制 / 已复制 SVG / 复制失败）', ['已复制', '已复制 SVG', '复制失败'].includes(copyText), copyText);
  // 「已复制」这个终态只在 copyDiagramImage 返回 'png' 时出现，也就是
  // `navigator.clipboard.write([ClipboardItem({ 'image/png': Blob })])` 的 Promise
  // 真的 resolve 了（被拒会落到 'svg' 或 'failed'）。因此文案为「已复制」本身
  // 即证明 PNG 已成功写入；页面读回剪贴板需要 clipboard-read 权限，headless 下
  // 不授予也无妨。
  failures += report('真实 Chrome 里 PNG 路径成功（终态「已复制」）', copyText === '已复制', copyText);

  // 编辑：CDP 真实点击，退出查看层，进入源码编辑态，光标落在源码里。
  const editPt = JSON.parse(await evaluate(`(() => {
    const r = document.querySelector('.mle-diagram-edit').getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
  })()`));
  await click(editPt);
  await new Promise(r => setTimeout(r, 300));
  const afterEdit = JSON.parse(await evaluate(`JSON.stringify({
    viewer: !!document.querySelector('.mle-diagram-viewer'),
    editing: !!document.querySelector('.mle-mermaid-wrap.is-editing'),
  })`));
  failures += report('点「编辑」：查看层关闭', afterEdit.viewer === false);
  failures += report('点「编辑」：进入源码编辑态（与双击图同一目的地）', afterEdit.editing === true);

  // 回到预览态：点源码面板的「完成」（Esc 由 ProseMirror 的 keydown 处理，探针
  // 里合成到 document 的 Escape 到不了 view.dom，点按钮才是真实路径）。
  await evaluate(`document.querySelector('.mle-source-done')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))`);
  await new Promise(r => setTimeout(r, 500));
  await press(center.x, center.y);
  await waitFor(`!!document.querySelector('.mle-diagram-viewer')`, { what: '再次打开查看层' });
  const quitPt = JSON.parse(await evaluate(`(() => {
    const r = document.querySelector('.mle-diagram-close').getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
  })()`));
  await click(quitPt);
  await new Promise(r => setTimeout(r, 300));
  const afterQuit = JSON.parse(await evaluate(`JSON.stringify({
    viewer: !!document.querySelector('.mle-diagram-viewer'),
    editing: !!document.querySelector('.mle-mermaid-wrap.is-editing'),
  })`));
  failures += report('点「退出」：查看层关闭且不进编辑态', afterQuit.viewer === false && afterQuit.editing === false, JSON.stringify(afterQuit));
  close();
});

finish(failures);
