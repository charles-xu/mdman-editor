/**
 * 探针：查找能搜到 mermaid 源码里的文字，并且**看得见**。
 *
 * 用户 2026-12-15 报的：在一份规格文档里搜一个英文缩写，显示有 1 个匹配，但没有高亮。
 * 那个词唯一出现的地方是 mermaid 的 `participant ...` 一行。
 *
 * 根因不是索引漏了这块（索引读节点的文本内容，mermaid 的文本就是它的源码，搜得到），
 * 而是默认视图把源码设成 `display:none`：高亮装饰画在一个看不见的元素上。计数说
 * 「找到了」，眼睛说「在哪？」。
 *
 * 判据：
 *   1. 搜索 mermaid 源码里的词，计数为 1（索引本身没坏）；
 *   2. 该命中所在的 mermaid 块，其源码区变得可见（`display` 不是 none）；
 *   3. 命中高亮的元素真实可见（rect 有高度）；
 *   4. 清空查询后，源码区收回隐藏，恢复成「只看图」。
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DIST, finish, report, requireEnv, withBrowser } from './lib.mjs';

const content = [
  '# 图里也有文字', '',
  '正文里有 XDC 这个词。', '',
  '```mermaid',
  'sequenceDiagram',
  '    participant HPC as HPC / XDC',
  '    HPC->>HPC: 自检',
  '```', '',
  ...Array.from({ length: 20 }, (_, i) => `填充段落 ${i + 1}，让文档长过一屏。`, ''),
].join('\n');

const options = {
  blankLines: 'preserve', imageFolder: 'assets', mermaidTheme: 'redux-color', mermaidLook: 'neo',
  fontFamily: '', fontSize: 0, lineHeight: 0, paragraphSpacing: 0,
  spellWords: [], spellFlag: [], minimalEditThreshold: 32768,
};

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
            type: 'init', protocolVersion: message.protocolVersion,
            viewGeneration: message.viewGeneration, documentVersion: 1,
            resourceBase: '', loss: null,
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

await withBrowser({ html, width: 1000, height: 700, label: 'find-in-mermaid' }, async ({ send, evaluate, waitFor }) => {
  await waitFor(`!!document.querySelector('.mle-mermaid-wrap')`, { what: '渲染出 mermaid 块' });
  requireEnv(
    await evaluate(`document.querySelector('.mle-mermaid-wrap').classList.contains('is-preview')`),
    'mermaid 块默认应当处于预览态'
  );
  console.log('  环境自检：mermaid 块已渲染，默认预览态');

  const sourceHiddenBefore = await evaluate(
    `getComputedStyle(document.querySelector('.mle-mermaid-source')).display === 'none'`
  );
  failures += report('默认态下源码是隐藏的（产品原有行为）', sourceHiddenBefore === true);

  // 用真实的 Ctrl+F 打开面板并输入，而不是直接调内部函数。
  await evaluate(`document.querySelector('.mle-content').focus()`);
  await new Promise(r => setTimeout(r, 120));
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown', modifiers: 2, key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70,
  });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70 });
  await new Promise(r => setTimeout(r, 250));

  await evaluate(`(() => {
    const input = document.querySelector('.mle-find-row .mle-find-input');
    if (!input) return false;
    input.value = 'XDC';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await new Promise(r => setTimeout(r, 400));

  const state = await evaluate(`(() => {
    const panel = document.querySelector('.mle-find');
    const hits = [...document.querySelectorAll('.mle-mermaid-source .mle-find-hit')];
    const wrap = document.querySelector('.mle-mermaid-wrap');
    const sourceEl = document.querySelector('.mle-mermaid-source');
    return {
      count: panel ? panel.querySelector('.mle-find-count')?.textContent : null,
      hitsInMermaid: hits.length,
      sourceDisplay: sourceEl ? getComputedStyle(sourceEl).display : null,
      hitVisible: hits.length > 0 ? hits[0].getBoundingClientRect().height > 0 : false,
      wrapHasSearchClass: wrap ? wrap.className.includes('is-search-reveal') : false,
      previewOutlined: (() => {
        const p = document.querySelector('.mle-mermaid-preview');
        return p ? getComputedStyle(p).outlineStyle !== 'none' : false;
      })(),
    };
  })()`);

  // 计数器的格式是「第几个/共几个」，所以是 1/2 而不是 2/2。
  failures += report('计数器显示共 2 个匹配（正文 1 + 图源码 1）', /\/2$/.test(state.count ?? ''), `count=${state.count}`);
  failures += report('mermaid 源码里有命中装饰', state.hitsInMermaid > 0, `hits=${state.hitsInMermaid}`);
  failures += report('源码区被显示出来（不再是 display:none）', state.sourceDisplay !== 'none', `display=${state.sourceDisplay}`);
  failures += report('高亮元素有可见高度', state.hitVisible === true, `hitVisible=${state.hitVisible}`);
  failures += report('图上也标出了「这里有命中」', state.previewOutlined === true, `outlined=${state.previewOutlined}`);

  // 清空查询：源码收回，恢复「只看图」。
  await evaluate(`(() => {
    const input = document.querySelector('.mle-find-row .mle-find-input');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await new Promise(r => setTimeout(r, 400));
  const after = await evaluate(`(() => {
    const sourceEl = document.querySelector('.mle-mermaid-source');
    return {
      display: sourceEl ? getComputedStyle(sourceEl).display : null,
      hits: document.querySelectorAll('.mle-find-hit').length,
    };
  })()`);
  failures += report('清空查询后源码收回隐藏', after.display === 'none', `display=${after.display}`);
  failures += report('清空查询后装饰也清干净', after.hits === 0, `hits=${after.hits}`);
});

finish(failures);