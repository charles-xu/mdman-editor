/**
 * 探针：在 mermaid 源码里改字，改动还没完，源码面板不能自己收起来。
 *
 * ── 用户报的 ──
 *
 * 「搜索内容到了 mermaid 编辑区，修改，没修改完，但因为没匹配了，直接关了 mermaid
 * 编辑器，都找不到刚才在那修的。」
 *
 * ── 两条各自独立的失效路径 ──
 *
 * 1. **纯 CSS**：源码区的可见性由
 *    `.mle-mermaid-wrap.is-preview:has(.mle-mermaid-source .mle-find-hit)` 驱动。
 *    用户一改字，那个词不再匹配，查找装饰被清空，`:has()` 条件失效——源码区在用户
 *    没按 Esc、没点「完成」的情况下自己 `display: none` 了。DOM 还在，但眼睛丢了。
 *
 * 2. **状态机**：如果改字让图变成语法错误，`render()` 的 catch 会调 `setMode(true)`
 *    （自动展开源码）。这本来是对的，但如果用户随后把错误改好、图又能渲染，或者
 *    选区被 ProseMirror 重算导致 Esc 逻辑误判，面板会被关掉。
 *
 * 判据按「用户能不能继续在那改字」来定，而不是按「面板是不是可见」：
 *   1. 搜索命中把源码露出来后，改掉命中的词，源码区仍然可见；
 *   2. 光标还在源码里（否则用户就是「找不到刚才在那修的」）；
 *   3. 改完的内容还在（没有被关面板的收尾逻辑吞掉）；
 *   4. 用户主动按 Esc 之后，源码区才收回。
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DIST, finish, report, requireEnv, withBrowser } from './lib.mjs';

const content = [
  '# 图里也有文字', '',
  '正文。', '',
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

const sleep = ms => new Promise(r => setTimeout(r, ms));

let failures = 0;

await withBrowser({ html, width: 1000, height: 700, label: 'search-edit' }, async ({ evaluate, waitFor, send }) => {
  await waitFor(`!!document.querySelector('.mle-mermaid-wrap')`, { what: '渲染出 mermaid 块' });

  // 打开查找面板，搜只在源码里出现的词。
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown', key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, modifiers: 2, text: '',
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, modifiers: 2,
  });
  await sleep(300);
  await evaluate(`(() => {
    const input = document.querySelector('.mle-find-row .mle-find-input');
    if (!input) return false;
    input.value = 'XDC';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(500);

  const revealed = await evaluate(`(() => {
    const src = document.querySelector('.mle-mermaid-source');
    return {
      display: src ? getComputedStyle(src).display : null,
      hits: document.querySelectorAll('.mle-mermaid-source .mle-find-hit').length,
    };
  })()`);
  requireEnv(revealed.display !== 'none', `查找没有把源码露出来（display=${revealed.display}），探针环境不成立`);
  failures += report('查找命中把源码区露出来', revealed.display !== 'none' && revealed.hits > 0, JSON.stringify(revealed));

  // 关键一步：在源码里把命中的词改掉，让匹配消失。
  //
  // 用**真实鼠标点击**源码区，而不是手工 `sel.addRange`：后者不经过 ProseMirror，
  // 第一个字符就会把选区弄丢（实测后续按键落到文档别处），复现的不是用户遇到的
  // 场景。点在 `participant … XDC` 那一行上，PM 会自己把光标放进去。
  const box = await evaluate(`(() => {
    const code = document.querySelector('.mle-mermaid-source code');
    const rect = code.getBoundingClientRect();
    return { x: Math.round(rect.left + 60), y: Math.round(rect.top + 30) };
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(250);

  const placed = await evaluate(`(() => {
    const code = document.querySelector('.mle-mermaid-source code');
    const sel = window.getSelection();
    const inside = !!(sel && sel.anchorNode && code.contains(sel.anchorNode));
    // 把光标移到 XDC 之后，这样连打三个字母就会把原来的词破坏掉。
    let ok = inside;
    if (inside) {
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      let node = null, at = -1;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.textContent.indexOf('XDC');
        if (i >= 0) { node = n; at = i; break; }
      }
      if (node) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 3);
        sel.removeAllRanges();
        sel.addRange(range);
      } else {
        ok = false;
      }
    }
    return { ok, inside, text: code.textContent.slice(0, 60) };
  })()`);
  requireEnv(placed.ok, `没能把光标放进源码：${JSON.stringify(placed)}`);
  console.log('  光标已放入源码：', JSON.stringify({ inside: placed.inside }));

  // 逐字输入，模拟用户「改到一半」。
  // 先确认按键真的落在源码里（探针自检，避免把『没测到』报成『不满足』）
  const landed = await evaluate(`(() => {
    const code = document.querySelector('.mle-mermaid-source code');
    return { active: document.activeElement && document.activeElement.tagName, inCode: !!(code && code.contains(document.activeElement)) };
  })()`);
  console.log('  输入前焦点：', JSON.stringify(landed));
  await evaluate(`(() => {
    window.__probeLog = [];
    const src = document.querySelector('.mle-mermaid-source');
    src.addEventListener('keydown', e => { window.__probeLog.push('keydown:' + e.key + ' editing=' + document.querySelector('.mle-mermaid-wrap').classList.contains('is-editing')); }, true);
    document.addEventListener('keydown', e => { window.__probeLog.push('doc-keydown:' + e.key); }, true);
    return true;
  })()`);
  // 用真实的 keyDown（带 text）而不是 'char'：'char' 不产生 keydown 事件，
  // 实测探针里源区的 keydown 监听一次都没触发——那不是产品的问题，是手法。
  for (const ch of 'ABC') {
    const code = ch.toUpperCase().charCodeAt(0);
    await send('Input.dispatchKeyEvent', {
      type: 'keyDown', key: ch, code: 'Key' + ch.toUpperCase(),
      windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, text: ch, unmodifiedText: ch,
    });
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: ch, code: 'Key' + ch.toUpperCase(),
      windowsVirtualKeyCode: code, nativeVirtualKeyCode: code,
    });
    await sleep(150);
  }
  await sleep(700);
  const log = await evaluate('window.__probeLog || []');
  console.log('  事件日志：', JSON.stringify(log));

  const afterEdit = await evaluate(`(() => {
    const src = document.querySelector('.mle-mermaid-source');
    const code = src ? src.querySelector('code') : null;
    const wrap = document.querySelector('.mle-mermaid-wrap');
    const sel = window.getSelection();
    const anchorInSource = !!(sel && sel.anchorNode && code && code.contains(sel.anchorNode));
    return {
      display: src ? getComputedStyle(src).display : null,
      editing: wrap ? wrap.classList.contains('is-editing') : null,
      hits: document.querySelectorAll('.mle-mermaid-source .mle-find-hit').length,
      text: code ? code.textContent : null,
      anchorInSource,
    };
  })()`);

  console.log(`  改字后：display=${afterEdit.display} editing=${afterEdit.editing} 命中=${afterEdit.hits} 光标在源码=${afterEdit.anchorInSource}`);
  // 连续采样，看 editing 什么时候变回去
  const timeline = await evaluate(`(async () => {
    const wrap = document.querySelector('.mle-mermaid-wrap');
    const out = [];
    for (let i = 0; i < 10; i++) {
      out.push((wrap.classList.contains('is-editing') ? 'E' : '-') + (document.querySelectorAll('.mle-mermaid-source .mle-find-hit').length));
      await new Promise(r => setTimeout(r, 100));
    }
    return out;
  })()`);
  console.log('  之后 1 秒内 (E=editing, 数字=命中数)：', JSON.stringify(timeline));

  failures += report(
    '改掉命中的词后，源码区仍然可见（不能自己收起）',
    afterEdit.display !== 'none',
    `display=${afterEdit.display}`
  );
  failures += report(
    '光标仍在源码里（用户能继续改）',
    afterEdit.anchorInSource === true,
    `anchorInSource=${afterEdit.anchorInSource}`
  );
  failures += report(
    '刚改的内容还在（没被关面板的收尾吞掉）',
    typeof afterEdit.text === 'string' && afterEdit.text.includes('ABC'),
    `源码=${JSON.stringify((afterEdit.text || '').slice(0, 60))}`
  );

  // 用户主动按 Esc 之后，源码才收回。
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, text: '',
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27,
  });
  await sleep(500);

  const selInfo = await evaluate(`(() => {
    const code = document.querySelector('.mle-mermaid-source code');
    const sel = window.getSelection();
    return { anchor: sel && sel.anchorNode && sel.anchorNode.nodeName, inCode: !!(sel && sel.anchorNode && code.contains(sel.anchorNode)), editing: document.querySelector('.mle-mermaid-wrap').classList.contains('is-editing') };
  })()`);
  console.log('  Esc 前选区：', JSON.stringify(selInfo));
  const escLog = await evaluate('window.__probeLog || []');
  console.log('  Esc 后事件：', JSON.stringify(escLog.slice(-4)));
  const afterEsc = await evaluate(`(() => {
    const src = document.querySelector('.mle-mermaid-source');
    return { display: src ? getComputedStyle(src).display : null };
  })()`);
  failures += report('按 Esc 之后源码才收回（收回仍然可控）', afterEsc.display === 'none', `display=${afterEsc.display}`);
});

finish(failures);