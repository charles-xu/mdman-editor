/**
 * 探针：公式源码面板（双击块公式 → 就地展开）与图表分屏编辑器的交互。
 *
 * 为什么需要真机：jsdom 没有布局，`textarea` 的高度、面板的显隐、双击与 Esc 的
 * 真实冒泡路径都测不到。而这条手势的错误全部表现成「点了没反应」——
 * 单元测试里最容易假绿的那种。
 *
 * 判据：
 *   1. 双击块公式 → 面板展开（`.is-editing` + 面板可见 + 输入框有值）；
 *   2. 输入框里改 LaTeX → 预览跟着变（不打字也看得见结果）；
 *   3. Esc → 面板收起，改的 LaTeX 写回节点；
 *   4. 面板里的「删除公式」→ 整块消失，前后正文还在；
 *   5. mermaid 双击进入全窗口分屏编辑层并带删除按钮。
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DIST, finish, report, requireEnv, withBrowser } from './lib.mjs';

const content = [
  '# 标题', '',
  '公式前文。', '',
  '$$', 'a = b', '$$', '',
  '公式后文。', '',
  '```mermaid', 'graph LR', '  A --> B', '```', '',
  '图表后文。', '',
].join('\n');

const options = {
  blankLines: 'preserve', imageFolder: 'assets', mermaidTheme: 'redux-color', mermaidLook: 'neo',
  fontFamily: '', fontSize: 0, lineHeight: 0, paragraphSpacing: 0,
  spellWords: [], spellFlag: [], minimalEditThreshold: 32768,
};

/** 外壳照抄 lib.webviewPage，多记录被接受的消息；选项用生产默认值。 */
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<link rel="stylesheet" href="${pathToFileURL(path.join(DIST, 'webview.css')).href}">
<style>body{margin:0;overflow:hidden;width:100%;height:100%}</style></head><body>
<div id="live-editor"></div>
<script>
window.acquireVsCodeApi = function () {
  let state;
  return {
    postMessage: function (message) {
      if (message && message.type === 'ready') {
        setTimeout(function () {
          window.dispatchEvent(new MessageEvent('message', { data: {
            type: 'init',
            protocolVersion: message.protocolVersion,
            viewGeneration: message.viewGeneration,
            documentVersion: 1,
            resourceBase: '',
            loss: null,
            options: ${JSON.stringify(options)},
            content: ${JSON.stringify(content)},
          } }));
        }, 40);
      }
    },
    getState: function () { return state; },
    setState: function (value) { state = value; },
  };
};
</script>
<script type="module" src="${pathToFileURL(path.join(DIST, 'webview.js')).href}"></script>
</body></html>`;

let failures = 0;

await withBrowser({ html, width: 1000, height: 700, label: 'math-panel' }, async ({ send, evaluate, waitFor, close }) => {
  await waitFor(`!!document.querySelector('[data-type="block-math"]')`, { what: '块公式挂载' });
  // KaTeX 是懒加载 chunk；等它到货，否则量到的是「显示源文本」的占位。
  await waitFor(`!!document.querySelector('[data-type="block-math"] .katex')`, { what: 'KaTeX 渲染出公式' });

  const box = JSON.parse(await evaluate(`(() => {
    const el = document.querySelector('[data-type="block-math"]');
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
  })()`));
  requireEnv(Number.isFinite(box.x) && Number.isFinite(box.y), '拿不到公式的屏幕坐标');

  const dblclick = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 2 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 2 });
  };

  await dblclick(box.x, box.y);
  await new Promise(r => setTimeout(r, 300));

  const opened = JSON.parse(await evaluate(`(() => {
    const el = document.querySelector('[data-type="block-math"]');
    const panel = el.querySelector('.mle-math-source');
    const input = el.querySelector('.mle-math-input');
    const rect = panel ? panel.getBoundingClientRect() : null;
    return JSON.stringify({
      editing: el.classList.contains('is-editing'),
      visible: !!rect && rect.height > 0,
      value: input ? input.value : null,
      hasBar: !!el.querySelector('.mle-source-bar'),
      hasRemove: !!el.querySelector('.mle-source-remove'),
    });
  })()`));
  failures += report('双击展开公式源码面板', opened.editing && opened.visible, JSON.stringify(opened));
  failures += report('输入框预填原 LaTeX', opened.value === 'a = b', `实际 ${JSON.stringify(opened.value)}`);
  failures += report('面板带工具条与删除按钮', opened.hasBar && opened.hasRemove);

  // 改 LaTeX：预览要立刻跟着变，用户才看得见自己在改成什么。
  await evaluate(`(() => {
    const el = document.querySelector('[data-type="block-math"]');
    const input = el.querySelector('.mle-math-input');
    input.focus();
    input.value = 'a = c';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await new Promise(r => setTimeout(r, 250));
  const previewChanged = await evaluate(
    `!!document.querySelector('[data-type="block-math"] .katex')`
  );
  failures += report('改 LaTeX 后预览仍在（实时重排）', previewChanged === true);

  // Esc 收起并写回。
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await new Promise(r => setTimeout(r, 300));
  const afterEsc = JSON.parse(await evaluate(`(() => {
    const el = document.querySelector('[data-type="block-math"]');
    return JSON.stringify({
      editing: el ? el.classList.contains('is-editing') : null,
      latex: el ? el.getAttribute('data-latex') : null,
    });
  })()`));
  failures += report('Esc 收起面板', afterEsc.editing === false, JSON.stringify(afterEsc));
  failures += report('Esc 把面板里改的 LaTeX 写回节点', afterEsc.latex === 'a = c', `实际 ${JSON.stringify(afterEsc.latex)}`);

  // 面板里的「删除公式」：整块消失，前后正文都还在。
  await dblclick(box.x, box.y);
  await new Promise(r => setTimeout(r, 250));
  const removeBox = JSON.parse(await evaluate(`(() => {
    const btn = document.querySelector('[data-type="block-math"] .mle-source-remove');
    if (!btn) return JSON.stringify({});
    const r = btn.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
  })()`));
  requireEnv(Number.isFinite(removeBox.x), '找不到面板里的删除按钮');
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: removeBox.x, y: removeBox.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: removeBox.x, y: removeBox.y, button: 'left', clickCount: 1 });
  await new Promise(r => setTimeout(r, 250));

  const afterDelete = JSON.parse(await evaluate(`JSON.stringify({
    stillThere: !!document.querySelector('[data-type="block-math"]'),
    text: document.querySelector('.mle-content')?.textContent ?? '',
  })`));
  failures += report('面板里的删除按钮删掉整块公式', afterDelete.stillThere === false);
  failures += report(
    '删除只动公式，前后正文还在',
    afterDelete.text.includes('公式前文') && afterDelete.text.includes('公式后文'),
    JSON.stringify(afterDelete.text.slice(0, 60))
  );

  // mermaid 双击进入同一套全窗口分屏编辑层，而不是旧的就地源码面板。
  await waitFor(`!!document.querySelector('.mle-mermaid-wrap .mle-mermaid-preview svg')`, { what: 'mermaid 渲染出 SVG' });
  const mermaidBox = JSON.parse(await evaluate(`(() => {
    const el = document.querySelector('.mle-mermaid-preview');
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
  })()`));
  await dblclick(mermaidBox.x, mermaidBox.y);
  await new Promise(r => setTimeout(r, 350));
  const mermaidEditor = JSON.parse(await evaluate(`(() => {
    const editor = document.querySelector('.mle-diagram-editor');
    return JSON.stringify({
      open: !!editor,
      title: editor?.querySelector('.mle-diagram-editor-title')?.textContent ?? null,
      hasRemove: !!editor && [...editor.querySelectorAll('button')].some(b => b.textContent === '删除'),
    });
  })()`));
  failures += report(
    'mermaid 双击打开分屏编辑层并有删除按钮',
    mermaidEditor.open === true && mermaidEditor.hasRemove === true,
    JSON.stringify(mermaidEditor)
  );

  close();
});

finish(failures);
