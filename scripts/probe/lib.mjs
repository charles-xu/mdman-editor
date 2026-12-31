/**
 * 探针的共同底座。
 *
 * 为什么要有这个文件：一次性手写探针反复出错——括号不配对、`const` 重复声明、
 * 用正则去断言 XML 的序列化细节（`<w:keepNext/>` vs `<w:keepNext />`）、探针返回
 * 空时误判成产品 bug。把「起浏览器」「连 CDP」「解析 OOXML」这三件与业务无关的事
 * 固化在这里并各自加自检，业务探针就只剩「取什么值、怎么判定」。
 *
 * 用法：
 *   import { withBrowser, parseDocxPart, readDocx } from './lib.mjs';
 *
 * 约定：
 *   - 每个探针先打印「环境自检」（浏览器起来了 / 文件存在 / 元素找到了）再打印结论；
 *     自检失败就直接抛，绝不把「测不到」报成「不满足」。
 *   - 判定函数返回 { ok, detail }，由 `report()` 统一打印，退出码随 ok 变。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findBrowser } from '../../resources/document-pipeline/scripts/lib/chromium.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DIST = path.join(ROOT, 'dist');
export const CHROME = findBrowser(['CHROME_PATH', 'MERMAID_BROWSER', 'PLANTUML_BROWSER']) ?? '';

/** 探针统一用这个退出码表示「看到了不期望的结果」（区别于崩溃）。 */
export const FAIL = 1;

// ------------------------------------------------------------------ 断言

/**
 * 环境自检：不满足就抛。
 *
 * 探针最常见的假失败是「没测到」被当成「不对」。所有前置条件都走这里，
 * 崩溃信息写清楚缺的是什么，而不是让后面的取值变成 null 再误判。
 */
export function requireEnv(condition, message) {
  if (!condition) {
    throw new Error(`[探针自检失败] ${message}`);
  }
}

/** 打印一条判定并累计失败数。 */
export function report(label, ok, detail = '') {
  const mark = ok ? '✓' : '✗';
  console.log(`${mark} ${label}${detail ? `  ${detail}` : ''}`);
  return ok ? 0 : 1;
}

/** 汇总：有任何一条失败就以 FAIL 退出。 */
export function finish(failures) {
  console.log(failures > 0 ? `\n${failures} 条不满足` : '\n全部满足');
  process.exit(failures > 0 ? FAIL : 0);
}

// ------------------------------------------------------------------ 浏览器

/**
 * 起一个无头 Chrome，跑 `body(cdp)`，然后保证关掉。
 *
 * `cdp` 给出 `evaluate`（取值）与 `send`（原始协议，需要真实输入事件时用）。
 * 浏览器起不来是**自检失败**，不是业务结论——直接抛。
 */
export async function withBrowser({ content, html, width = 1200, height = 900, label = 'probe' }, body) {
  requireEnv(Boolean(CHROME) && fs.existsSync(CHROME), '找不到 Chrome/Edge，请设置 CHROME_PATH 或安装本机浏览器');
  requireEnv(fs.existsSync(path.join(DIST, 'webview.js')), 'dist/webview.js 不存在，先 npm run build');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `mle-${label}-`));
  const page = html ?? webviewPage({ content, tmp });
  const file = path.join(tmp, 'p.html');
  fs.writeFileSync(file, page);

  const profile = fs.mkdtempSync(path.join(tmp, 'prof-'));
  const port = 9300 + Math.floor(Math.random() * 600);
  const child = spawn(
    CHROME,
    [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--hide-scrollbars', '--disable-extensions', '--allow-file-access-from-files',
      `--remote-debugging-port=${port}`, '--user-data-dir=' + profile,
      `--window-size=${width},${height}`, pathToFileURL(file).href,
    ],
    { windowsHide: true }
  );

  try {
    const ws = await connect(port, child);
    return await body(makeCdp(ws), { tmp, file });
  } finally {
    child.kill();
  }
}

async function connect(port, child) {
  const deadline = Date.now() + 20000;
  let wsUrl = null;
  while (Date.now() < deadline && !wsUrl) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      wsUrl = list.find(t => t.type === 'page')?.webSocketDebuggerUrl ?? null;
    } catch { /* 还没起来 */ }
    if (!wsUrl) await new Promise(r => setTimeout(r, 100));
  }
  requireEnv(wsUrl, `Chrome 在 20s 内没有暴露调试端口 ${port}`);

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  return ws;
}

function makeCdp(ws) {
  const pending = new Map();
  let id = 0;
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message.result);
      pending.delete(message.id);
    }
  };
  const send = (method, params) => new Promise(resolve => {
    const requestId = ++id;
    pending.set(requestId, resolve);
    ws.send(JSON.stringify({ id: requestId, method, params }));
  });
  const evaluate = async expression =>
    (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value;

  /** Poll `expression` until it is truthy, or fail the self-check. */
  const waitFor = async (expression, { timeoutMs = 30000, intervalMs = 400, what = expression } = {}) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return true;
      await new Promise(r => setTimeout(r, intervalMs));
    }
    throw new Error(`[探针自检失败] 等待超时：${what}`);
  };

  const close = () => ws.close();

  /**
   * 在 `(x, y)` 真点一下。`modifiers` 位掩码：Alt=1 / Ctrl=2 / Meta=4 / Shift=8。
   *
   * 必须是 CDP 的真实输入：合成 `dispatchEvent(new MouseEvent(...))` 到不了
   * contenteditable 的原生选区逻辑，量出来的是假阴性（见本文件头部的约定 3）。
   */
  const click = async (point, { modifiers = 0, clickCount = 1 } = {}) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount, modifiers });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount, modifiers });
  };

  /** 从 `from` 拖到 `to` 松开——用来造出「选中一段文字」这种真实选区。 */
  const drag = async (from, to) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: to.x, y: to.y, button: 'left', buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 });
  };

  /** 真按一个键。`key`/`code`/`windowsVirtualKeyCode` 都要给，Chromium 才认。 */
  const press = async (key, { modifiers = 0, code = key, windowsVirtualKeyCode } = {}) => {
    for (const type of ['keyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers });
    }
  };

  return { send, evaluate, waitFor, close, click, drag, press };
}

/**
 * 编辑器 webview 的外壳页面（照抄 `src/extension/html.ts` 的结构，去掉 CSP）。
 *
 * 只给 content 就够：选项用生产默认值。要**追加** CSS 变量（例如探针需要注入
 * 真实的主题色——回退值常常恰好不会暴露缺陷），传 `themeCss`；要塞回调或改结构，
 * 传 `html` 自己拼。
 */
export function webviewPage({ content, tmp, themeCss = '' }) {
  const options = {
    blankLines: 'preserve',
    imageFolder: 'assets',
    mermaidTheme: 'redux-color',
    mermaidLook: 'neo',
    fontFamily: '',
    fontSize: 0,
    lineHeight: 0,
    paragraphSpacing: 0,
    spellWords: [],
    spellFlag: [],
    minimalEditThreshold: 32768,
  };
  void tmp;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<link rel="stylesheet" href="${pathToFileURL(path.join(DIST, 'webview.css')).href}">
<style>body{margin:0;overflow:hidden;width:100%;height:100%}${themeCss}</style></head><body>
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
}

// ------------------------------------------------------------------ OOXML

/**
 * 读 docx 的所有部件。
 *
 * 用项目自己的 `readZip`（管线用的同一个实现），而不是另找一个 zip 库——
 * 探针要反映管线看到的字节。
 */
export async function readDocx(file) {
  requireEnv(fs.existsSync(file), `docx 不存在：${file}`);
  const { readZip } = await import(
    pathToFileURL(path.join(ROOT, 'resources/document-pipeline/scripts/lib/zip.mjs')).href
  );
  const parts = readZip(fs.readFileSync(file));
  requireEnv(parts.get('word/document.xml'), 'docx 里没有 word/document.xml');
  return parts;
}

/**
 * 取某个 `<w:style>` 的原始 XML。
 *
 * **不要用正则去断言样式结构**：Word 序列化时会自由决定自闭合标签的空格
 * （`<w:keepNext/>` 与 `<w:keepNext />` 都合法），我曾因此把存在的东西判成不存在。
 * 这里只做「按 styleId 定位、截到对应的闭合标签」，属性值用 `attrOf` 取。
 */
export function styleXml(stylesXml, styleId) {
  const marker = `w:styleId="${styleId}"`;
  const at = stylesXml.indexOf(marker);
  if (at < 0) return null;
  const start = stylesXml.lastIndexOf('<w:style', at);
  const end = stylesXml.indexOf('</w:style>', at);
  if (start < 0 || end < 0) return null;
  return stylesXml.slice(start, end + '</w:style>'.length);
}

/** 从一段 XML 里取某个标签的属性值；标签不存在返回 null。 */
export function attrOf(xml, tag, attribute) {
  const match = new RegExp(`<${tag}\\b[^>]*\\b${attribute}="([^"]*)"`).exec(xml ?? '');
  return match ? match[1] : null;
}

/** 段落对齐：`<w:jc w:val="..."/>`，没有就是 null（= 左对齐）。 */
export function paragraphAlign(xml) {
  return attrOf(xml, 'w:jc', 'w:val');
}

/**
 * 文档里每个 `<w:p>` 的 pStyle（缺省为 null）与对齐，按出现顺序。
 *
 * 用逐块切分而不是一个巨型正则：段落里可能嵌表格、嵌套段落，边缘情况多。
 */
export function paragraphs(documentXml) {
  const out = [];
  let cursor = 0;
  while (true) {
    const start = documentXml.indexOf('<w:p>', cursor);
    const startAttrs = documentXml.indexOf('<w:p ', cursor);
    const from = start < 0 ? startAttrs : startAttrs < 0 ? start : Math.min(start, startAttrs);
    if (from < 0) break;
    const end = documentXml.indexOf('</w:p>', from);
    if (end < 0) break;
    const block = documentXml.slice(from, end);
    out.push({
      style: attrOf(block, 'w:pStyle', 'w:val'),
      align: paragraphAlign(block),
    });
    cursor = end + '</w:p>'.length;
  }
  return out;
}