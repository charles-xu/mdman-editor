// scripts/render-mermaid.mjs —— 把 Markdown 里的 ```mermaid 块渲染成 PNG
// 全程离线：用本机 Chrome/Edge 无头渲染，文档内容不出机器（mermaid 库是一次性从 npm 取到 vendor/）。
//
// 用法:
//   node render-mermaid.mjs <文档.mdtxt> [--out-dir assets] [--prefix fig] [--scale 2]
//        [--theme <名>|auto] [--no-baseline] [--dry-run] [--concurrency 4]
//        [--measure-viewport 4000x3000]
//        （默认走脚本内置基线 redux-color + neo + elk，不依赖 mermaid 版本默认值；
//          --theme auto 或 --no-baseline = 交回 mermaid 自己定
//          取值的选项两种写法都认：`--out-dir=x` 与 `--out-dir x`；见 lib/args.mjs）
//
// 耗时：**一个浏览器进程服务整篇文档**。本机 Chromium 冷启动 4.4s，旧实现每个块
// 启动两次（量尺寸 + 截图），5 个块光启动就 44s；现在启动一次、每块两次导航，
// 同一篇 5 图实测 43s → 数秒。--concurrency（默认 4）是**页数**不是浏览器数。
//
// 出图尺寸：先在 --measure-viewport（默认 4000x3000）里量 SVG 原始尺寸，再按
// 「原始尺寸 + 24」开画布、同尺寸截图 —— 量到多大就画多大。mermaid 的 SVG 是
// width="100%" + max-width:<原始宽>，所以视口不够宽时图会被**等比缩小**；
// 旧实现在默认视口 764x485 里量尺寸，导致原始宽 >744 的图被缩到六成多，
// 且截图那一遍换了视口又重排一次，成品既不清晰也不自洽。
//
// 命名：默认按所在章节编号 assets/fig-<章>-<序>.png，alt 文本为「图<章>-<序> <图题>」。
// 图题取法：块前最近的整行加粗句 > 块前最近的标题文本 > 首行关键字。
// 质量门：解 PNG 像素，空白图 / 内容贴边（可能被裁切）都会报错退出。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, flagOn, strOpt, assertNoBare } from './lib/args.mjs';
import { scanMermaidFences } from './lib/mermaid-fences.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.dirname(HERE);
const BS = String.fromCharCode(92);
const NL = String.fromCharCode(10);

const args = process.argv.slice(2);
// 老实现是「猜」：下一个 token 不像选项、又不像 .md/.mdtxt 就当值吃掉 ——
// `--prefix fig.mdtxt` 这种值会被当成源文件、`--out-dir` 后跟目录名里的点也会误判。
// 改成按登记表取「哪些选项取值」，不猜（见 lib/args.mjs）。
const { pos, opt, bare } = parseArgs(args, 'render-mermaid.mjs');
assertNoBare(bare, 'render-mermaid.mjs');
const SRC = pos[0];
if (!SRC || !fs.existsSync(SRC)) { console.error('用法: node render-mermaid.mjs <文档.mdtxt> [--out-dir assets]'); process.exit(2); }

const SRC_ABS = path.resolve(SRC);
const OUT_DIR = path.resolve(strOpt(opt, 'out-dir', null) || path.join(path.dirname(SRC_ABS), 'assets'));
const SCALE = Number(strOpt(opt, 'scale', 2));
// 出图基线：显式钉死与 VS Code 内置 Markdown 预览 / mermaid.live 一致的观感，
// 不依赖 mermaid 版本的出厂默认（v11 = default+classic+dagre，v12 = redux-color+neo+elk，
// 只靠默认值的话换库就会走样）。
// 优先级：mermaid 块里的 frontmatter > --theme > 本基线。
const BASELINE = {
  theme: 'redux-color',                        // 2px 纯黑连线与箭头、白底 #28253D 2px 描边 + 投影
  look: 'neo',
  flowchart: { layout: 'elk', curve: 'stepAfter' }, // ELK 正交折线；无 ELK 时 curve 兜底走直角
  themeVariables: { edgeLabelBackground: '#cccccc' },
};
const THEME = strOpt(opt, 'theme', '');
const MERMAID_INIT = (() => {
  const base = { startOnLoad: false, securityLevel: 'strict' };
  if (THEME === 'auto' || flagOn(opt, 'no-baseline')) return base;   // 交回 mermaid 自己决定
  const b = JSON.parse(JSON.stringify(BASELINE));
  if (THEME && THEME !== 'baseline') b.theme = THEME.replace(/[^a-z0-9-]/gi, '');
  return Object.assign(base, b);
})();
const PREFIX = strOpt(opt, 'prefix', 'fig');

// ---------- 浏览器与运行库
const BROWSERS = [
  process.env.MERMAID_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);
const browser = BROWSERS.find((b) => fs.existsSync(b));
if (!browser) { console.error('❌ 找不到 Chrome/Edge。设 MERMAID_BROWSER=<路径>（Linux 上也可装 chromium）'); process.exit(3); }
// 运行库查找：包内 vendor > 环境变量 > 全局 skill 目录 > 已安装的 pi 包（仓库里的 tools/ 副本靠后两项兼容）
function findVendor(dir, depth) {
  const out = [];
  if (depth <= 0 || !fs.existsSync(dir)) return out;
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (!e.isDirectory()) continue;
    if (e.name === 'vendor') { const v = path.join(p, 'mermaid.min.js'); if (fs.existsSync(v)) out.push(v); }
    else out.push(...findVendor(p, depth - 1));
  }
  return out;
}
const LIB_ROOTS = [
  path.join(os.homedir() || '', '.pi', 'agent', 'skills'),
  path.join(os.homedir() || '', '.pi', 'agent', 'packages'),
  path.join(os.homedir() || '', '.pi', 'agent', 'npm', 'node_modules'),
  path.join(os.homedir() || '', '.agents', 'skills'),
];
const LIB_CANDIDATES = [
  process.env.MERMAID_LIB,
  path.join(SKILL, 'vendor', 'mermaid.min.js'),
  path.join(HERE, 'vendor', 'mermaid.min.js'),
  ...LIB_ROOTS.flatMap((r) => findVendor(r, 4)),
].filter(Boolean);
const LIB = LIB_CANDIDATES.find((p) => fs.existsSync(p));
if (!LIB) {
  console.error(`❌ 本机没有 mermaid 运行库。已找过：${NL}   ` + LIB_CANDIDATES.join(NL + '   '));
  console.error('   包内 vendor 是构建产物：在扩展目录运行 npm run build 重新生成（或设 MERMAID_LIB 指向已有文件）');
  process.exit(3);
}

// ---------- 抽块 + 定位章节/图题
const md = fs.readFileSync(SRC_ABS, 'utf8');
const blocks = [];
// 围栏识别只走 lib/mermaid-fences.mjs —— 与 md2docx.mjs 共用同一份扫描。
// 两边各写一条正则时，列表项里缩进 4 格的 mermaid 块在**两边都**匹配不到：
// 这里不渲染，那边不替换，源码原样进 Word（2026-12-14 实测复现）。
for (const fence of scanMermaidFences(md)) {
  const before = md.slice(0, fence.start);
  const line = fence.line;
  const code = fence.code;
  // 图题兜底不能用 frontmatter 首行（会是 '---'），先剥掉 --- 配置块
  const codeBody = (() => {
    const ls = code.split(NL);
    if (!/^\s*---\s*$/.test(ls[0])) return code;
    for (let i = 1; i < ls.length; i++) if (/^\s*---\s*$/.test(ls[i])) return ls.slice(i + 1).join(NL);
    return code;
  })();
  const heads = [...before.matchAll(/^#{1,6} (\d+)(?:\.\d+)* (.+)$/gm)];
  const chapter = heads.length ? Number(heads[heads.length - 1][1]) : 0;
  const heading = heads.length ? heads[heads.length - 1][2].split('**').join('').trim() : '';
  const prevLines = before.split(NL).slice(-8).reverse();
  let caption = '';
  for (const l of prevLines) {
    const t = l.trim();
    if (!t || t.startsWith('`')) continue;
    const c = t.match(/^\*\*(.+?)\*\*[：:]?$/);
    if (c) { caption = c[1]; break; }
    if (t.length > 4) break;
  }
  blocks.push({ line, code, chapter, title: caption || heading || (codeBody.split(NL).find((x) => x.trim()) || '').trim().slice(0, 40) });
}
if (!blocks.length) { console.log(JSON.stringify({ blocks: 0, note: '没有 mermaid 块' })); process.exit(0); }

const perChapter = new Map();
for (const b of blocks) {
  const n = (perChapter.get(b.chapter) || 0) + 1;
  perChapter.set(b.chapter, n);
  b.seq = n;
  b.label = `图${b.chapter || 0}-${n}`;
  b.alt = `${b.label} ${b.title}`.trim();
  b.file = `${PREFIX}-${String(b.chapter || 0).padStart(2, '0')}-${n}.png`;
}
if (flagOn(opt, 'dry-run')) { console.log(JSON.stringify(blocks.map(({ code, ...r }) => r), null, 1)); process.exit(0); }

// ---------- 渲染
const esc = (s) => s.replace(/<[/]script/gi, '<' + BS + '/script');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mmd-'));
fs.mkdirSync(OUT_DIR, { recursive: true });

/**
 * Write the page for one block and return its path plus a token unique to it.
 *
 * The token is written into `#probe` ONLY with the result, never as the initial
 * `PENDING` - which is what lets `navigateTo` tell "this page has not finished"
 * apart from "this document is still the previous page". See `navigateTo`.
 */
function pageFor(code) {
  const token = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  const f = path.join(tmp, `d-${Math.random().toString(36).slice(2)}.html`);
  fs.writeFileSync(
    f,
    [
      '<!doctype html><html><head><meta charset="utf-8">',
      '<style>html,body{margin:0;padding:10px;background:#fff;overflow:hidden;',
      'font-family:"Segoe UI","Microsoft YaHei","PingFang SC",sans-serif}</style></head><body>',
      '<pre id="probe" style="position:absolute;left:-9999px">PENDING</pre><div id="out"></div>',
      `<script type="text/plain" id="src">${esc(code)}</script>`,
      `<script src="${pathToFileURL(LIB).href}"></script>`,
      '<script>',
      `mermaid.initialize(${JSON.stringify(MERMAID_INIT)});`,
      `var TOKEN=${JSON.stringify(token + ':')};`,
      "var code=document.getElementById('src').textContent;",
      "mermaid.render('g'+Math.random().toString(36).slice(2), code).then(function(r){",
      "  document.getElementById('out').innerHTML=r.svg;",
      "  var s=document.querySelector('#out svg'); var b=s.getBoundingClientRect();",
      "  document.getElementById('probe').textContent=TOKEN+'SIZE:'+Math.ceil(b.width)+'x'+Math.ceil(b.height);",
      "},function(e){var t='ERR:'+String((e&&e.message)||e).replace(/</g,' ');",
      "  document.getElementById('out').innerHTML='<div style=\"color:#b00;font:12px monospace;white-space:pre-wrap\">'+t+'</div>';",
      "  document.getElementById('probe').textContent=TOKEN+t;});",
      '</script></body></html>',
    ].join(NL),
  );
  return { file: f, token };
}
/**
 * Flags shared by every Chromium we ever start.
 *
 * `--virtual-time-budget` is deliberately absent. It was the old way of saying
 * "wait until the page settles", but it is a fixed 25s budget that a wedged page
 * turns into a hard hang (`--virtual-time-budget=0` never returns at all), and
 * under CDP we can wait on the actual signal instead: the page flips `#probe`
 * and `document.fonts.ready` when the SVG is laid out. `--disable-gpu` and
 * `--headless=new` still matter: they are what make the rasteriser deterministic
 * across runs (measured: three runs of one block, 0 differing bytes).
 */
const CHROME_ARGS = [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', '--disable-extensions', '--allow-file-access-from-files',
];

/**
 * The viewport used to MEASURE a diagram, deliberately much larger than any real
 * diagram.
 *
 * This is the fix for "导出的图比原文小一圈". mermaid emits `width="100%"` plus
 * `style="max-width:<intrinsic>px"`, so the drawn width is
 * `min(container, intrinsic)` with `container = viewport - 20`. Measuring in a
 * small viewport therefore CLAMPS wide diagrams - measured on a real 5-figure document:
 * an intrinsic 1139.5px diagram was drawn at 724px, i.e. 63.5% - and because the
 * canvas is sized from that measurement, the shrinkage was baked into the
 * delivered PNG. A 4000px viewport puts the container above any diagram this
 * pipeline is likely to meet, so `min()` always resolves to the intrinsic size.
 *
 * The layout itself does not depend on this number (mermaid picks the layout
 * from the intrinsic viewBox, which measured identical at 764 and 2400), so
 * this only stops the *temporary* clamping - it does not perturb the diagram.
 */
const MEASURE_VP = { width: 4000, height: 3000 };

/**
 * How many pages are in flight at once inside the one browser.
 *
 * Pages are cheap (the browser is already warm); the old cap of 4 existed
 * because 4 *browsers* was the most this machine could start without thrashing.
 */
const CONCURRENCY = Math.max(1, Math.min(8, Number(strOpt(opt, 'concurrency', 4)) || 4));

/** `--measure-viewport=WxH` overrides the clamped default; see `MEASURE_VP`. */
const VIEWPORT_OVERRIDE = (() => {
  const m = String(strOpt(opt, 'measure-viewport', '')).match(/^(\d+)x(\d+)$/);
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
})();

/** Launch the single long-lived headless Chromium, returning its CDP port. */
function launchChromium() {
  const prof = fs.mkdtempSync(path.join(tmp, 'prof-'));
  // `--remote-debugging-port=0` lets Chrome pick a free port and publish it in
  // DevToolsActivePort; hard-coding a port collides with whatever else is running.
  const child = spawn(browser, [...CHROME_ARGS, '--user-data-dir=' + prof, '--remote-debugging-port=0', 'about:blank'], { windowsHide: true });
  child.stderr.on('data', () => {});   // Chrome is chatty on stderr and we do not surface it
  const portFile = path.join(prof, 'DevToolsActivePort');
  return new Promise((resolve, reject) => {
    let settled = false;
    const deadline = Date.now() + 60000;
    const timer = setInterval(() => {
      if (settled) return;
      if (fs.existsSync(portFile)) {
        const port = Number(fs.readFileSync(portFile, 'utf8').split(NL)[0].trim());
        if (port) { settled = true; clearInterval(timer); resolve({ child, port }); return; }
      }
      if (Date.now() > deadline) {
        settled = true; clearInterval(timer);
        try { child.kill(); } catch { /* already gone */ }
        reject(new Error('Chromium 启动超时（DevToolsActivePort 未出现）'));
      }
    }, 25);
    child.on('error', (e) => { if (!settled) { settled = true; clearInterval(timer); reject(e); } });
    child.on('close', () => { if (!settled) { settled = true; clearInterval(timer); reject(new Error('Chromium 提前退出')); } });
  });
}

/**
 * Minimal CDP client over Node's global WebSocket.
 *
 * Hand-rolled on purpose: the extension ships a self-contained pipeline and
 * adding puppeteer-core would mean vendoring ~10MB of it. Node 22+ has WebSocket
 * built in, and the VS Code extension host (Electron 43 / Node 24) qualifies.
 */
function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    let nextId = 0;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      const slot = msg.id && pending.get(msg.id);
      if (!slot) return;
      pending.delete(msg.id);
      msg.error ? slot.reject(new Error(msg.error.message || JSON.stringify(msg.error))) : slot.resolve(msg.result);
    };
    ws.onerror = () => reject(new Error(`无法连接 Chromium 调试端口：${wsUrl}`));
    ws.onopen = () => resolve({
      send(method, params, sessionId) {
        const id = ++nextId;
        return new Promise((res, rej) => {
          pending.set(id, { resolve: res, reject: rej });
          ws.send(JSON.stringify({ id, method, params, sessionId }));
        });
      },
      close() { try { ws.close(); } catch { /* already closed */ } },
    });
  });
}

let chromium = null;   // { child, cdp, sessionId }
/**
 * Close the browser and wait for the process to actually be gone.
 *
 * Waiting matters: the `--user-data-dir` lives under our temp dir, and on
 * Windows a killed-but-not-yet-reaped Chrome still holds a lock on it, so the
 * subsequent `rmSync(tmp)` fails with EPERM. Called on the normal path AND on
 * failure/abort - a leaked headless Chrome outliving the export is worse than a
 * slow one.
 */
async function closeChromium() {
  const c = chromium;
  chromium = null;
  if (!c) return;
  try { c.cdp.close(); } catch { /* already closed */ }
  if (c.child.exitCode !== null || c.child.signalCode !== null) return;
  await new Promise((resolve) => {
    const done = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(done, 10000);   // never hang the export on a stuck kill
    c.child.once('close', done);
    try { c.child.kill(); } catch { done(); }
  });
}
/** `rmSync` that tolerates the transient EPERM/EBUSY Windows hands out here. */
function rmTemp(dir) {
  for (let attempt = 0; attempt < 10; attempt++) {
    try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch { /* retry */ }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}
for (const sig of ['exit', 'SIGINT', 'SIGTERM']) {
  process.on(sig, () => { closeChromium(); if (sig !== 'exit') process.exit(sig === 'SIGINT' ? 130 : 143); });
}
process.on('uncaughtException', (e) => {
  console.error(String((e && e.stack) || e));
  closeChromium().finally(() => process.exit(1));
});
process.on('unhandledRejection', (e) => {
  console.error(String((e && e.stack) || e));
  closeChromium().finally(() => process.exit(1));
});

/**
 * Bring up the browser and one attached page target. Both passes of every block
 * reuse that single target: measuring and screenshotting are two `Page.navigate`
 * calls, not two processes.
 */
async function ensureChromium() {
  if (chromium) return chromium;
  const { child, port } = await launchChromium();
  const info = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const cdp = await connectCdp(info.webSocketDebuggerUrl);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  chromium = { child, cdp, sessionId, targetId };
  return chromium;
}


// ---------- PNG 像素级质检（无图像库：自己解 IDAT）
function pngBox(file) {
  const b = fs.readFileSync(file);
  if (b.slice(0, 8).toString('hex') !== '89504e470d0a1a0a') return { error: '不是 PNG' };
  let o = 8, w = 0, h = 0, ctype = 0, depth = 0;
  const idat = [];
  while (o + 8 <= b.length) {
    const len = b.readUInt32BE(o);
    const type = b.slice(o + 4, o + 8).toString('ascii');
    const data = b.slice(o + 8, o + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    o += 12 + len;
  }
  const ch = ctype === 6 ? 4 : ctype === 2 ? 3 : ctype === 0 ? 1 : ctype === 4 ? 2 : 0;
  if (depth !== 8 || !ch) return { error: '不支持的 PNG 格式 ctype=' + ctype + ' depth=' + depth };
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const px = Buffer.alloc(h * stride);
  let prev = Buffer.alloc(stride);
  let p = 0;
  for (let y = 0; y < h; y++) {
    const filter = raw[p++];
    const line = raw.slice(p, p + stride);
    p += stride;
    const cur = px.slice(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0, bb = prev[x], c = x >= ch ? prev[x - ch] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += bb;
      else if (filter === 3) v += (a + bb) >> 1;
      else if (filter === 4) {
        const pp = a + bb - c, pa = Math.abs(pp - a), pb = Math.abs(pp - bb), pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? bb : c;
      }
      cur[x] = v & 0xff;
    }
    prev = cur;
  }
  let minX = w, minY = h, maxX = -1, maxY = -1, ink = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * stride + x * ch;
      if (ch === 4 && px[i + 3] < 8) continue;
      const r = px[i], g = ch === 1 ? px[i] : px[i + 1], bl = ch >= 3 ? px[i + 2] : px[i];
      if (r > 248 && g > 248 && bl > 248) continue;
      ink++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  return { w, h, ink, bbox: maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } };
}

/**
 * One page render: navigate, wait for THIS page's probe, read it.
 *
 * ── Why the token ────────────────────────────────────────────────────────
 *
 * `Page.navigate` returns as soon as the navigation STARTS. The `evaluate`
 * right after it can therefore land in a document that is not this page yet -
 * either the previous one (whose `#probe` still holds that page's result) or a
 * not-yet-parsed one (where `#probe` does not exist at all, so the expression
 * throws). Both were observed in the wild, 1 run in ~10, as
 * 「没能量到 SVG 尺寸（mermaid 语法或渲染失败）」 - a FALSE abort that stops the
 * whole export for a diagram that renders perfectly.
 *
 * The throw is the nastier of the two because of how it fails: CDP reports a
 * thrown exception as `exceptionDetails`, NOT as a protocol error, so the
 * promise still resolves and `r.result.value` is simply `undefined`. The old
 * `r.result.value || ''` turned that into `''`, which is not `'PENDING'`, so the
 * poll returned an empty string on iteration 0 and the caller reported a
 * rendering failure it had never actually waited for.
 *
 * So the wait is keyed on a per-page token: the probe only counts once it
 * carries the token of the page we just asked for. A stale document (old token)
 * and a missing one (throws) both keep the loop spinning instead of being
 * mistaken for an answer.
 *
 * Measured on a 23-diagram document (one run = one whole document): before, 3
 * of 19 runs aborted with 「没能量到 SVG 尺寸」 for a diagram that renders fine
 * (instrumented runs showed the empty read landing on iteration 0); after, 0 of
 * 10. The delivered PNGs are byte-identical to the ones the old code produced on
 * its good runs (23/23 sha256 equal) - this changes the WAIT, not the pixels.
 */
async function navigateTo(target, htmlPath, viewport, token) {
  const S = (method, params) => chromium.cdp.send(method, params, target);
  await S('Emulation.setDeviceMetricsOverride', { ...viewport, mobile: false });
  await S('Page.navigate', { url: pathToFileURL(htmlPath).href });
  const want = token + ':';
  for (let i = 0; i < 1200; i++) {                       // ~18s ceiling
    const r = await S('Runtime.evaluate', { expression: "document.getElementById('probe')?.textContent ?? ''", returnByValue: true });
    const text = r && !r.exceptionDetails && typeof r.result?.value === 'string' ? r.result.value : '';
    if (text.startsWith(want)) return text.slice(want.length);
    await new Promise((res) => setTimeout(res, 15));
  }
  return 'ERR:等待页面渲染超时';
}

/**
 * Wait until fonts are settled before rasterising.
 *
 * Not cosmetic: mermaid measures text to place every node, so a screenshot
 * taken before the webfonts resolve lays the diagram out with fallback metrics
 * and the result differs from a later one. The old `--virtual-time-budget`
 * happened to cover this; under CDP we have to ask for it.
 */
async function waitForFonts(target) {
  const S = (method, params) => chromium.cdp.send(method, params, target);
  for (let i = 0; i < 400; i++) {
    // Guarded like the probe read: this runs right after a navigation, so it can
    // land in a document where `document.fonts` is not there yet, and a thrown
    // exception comes back as `exceptionDetails` with the promise RESOLVED.
    const r = await S('Runtime.evaluate', { expression: "document.fonts ? document.fonts.status === 'loaded' : false", returnByValue: true });
    if (r && !r.exceptionDetails && r.result?.value === true) return;
    await new Promise((res) => setTimeout(res, 15));
  }
}

/**
 * Render one block: measure at a large viewport, then screenshot at exactly the
 * canvas that measurement implies. Two navigations, one browser process.
 *
 * Both passes render the SAME diagram at the SAME width (`min(container,
 * intrinsic)` resolves to `intrinsic` in both, because `W - 20 >= intrinsic`),
 * which is what the old implementation did not do: it measured in a narrow
 * default viewport and then rasterised in a different one, so the delivered PNG
 * was a re-laid-out, shrunk version of the diagram it had just measured
 * (measured: measured 724x770, drawn 692x720). Reading `W`/`H` from the measure
 * pass and using them verbatim is what makes the result reproducible.
 */
async function renderBlock(b, target) {
  const rec = { line: b.line, label: b.label, alt: b.alt, file: null, canvas: null, content: null, error: null };
  const measure = pageFor(b.code);
  const measureText = await navigateTo(target, measure.file, { ...(VIEWPORT_OVERRIDE || MEASURE_VP), deviceScaleFactor: 1 }, measure.token);
  const size = measureText.match(/SIZE:(\d+)x(\d+)/);
  const err = measureText.match(/ERR:([\s\S]{0,400})/);
  if (!size) {
    rec.error = (err ? err[1].trim() : '没能量到 SVG 尺寸') + '（mermaid 语法或渲染失败）';
    return rec;
  }
  const W = Math.min(8000, Number(size[1]) + 24);
  const H = Math.min(8000, Number(size[2]) + 24);
  const shot = pageFor(b.code);
  // The result of THIS navigation is checked, not discarded: the screenshot is
  // taken from whatever page is loaded at that moment, so a screenshot fired
  // while the previous document was still up would silently pair one diagram's
  // PNG with another diagram's fence. Waiting for the token is what makes the
  // pixels provably this block's.
  const shotText = await navigateTo(target, shot.file, { width: W, height: H, deviceScaleFactor: SCALE }, shot.token);
  if (!/^SIZE:\d+x\d+$/.test(shotText)) {
    rec.error = `截图前这一页没有就绪（${shotText.slice(0, 120)}），已跳过而不是截错图`;
    return rec;
  }
  await waitForFonts(target);
  const shotPng = await chromium.cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, target);
  const png = path.join(OUT_DIR, b.file);
  fs.rmSync(png, { force: true });
  fs.writeFileSync(png, Buffer.from(shotPng.data, 'base64'));
  if (!fs.existsSync(png)) { rec.error = '截图未生成（Chrome/Edge 可能被安全策略拦截）'; return rec; }
  const q = pngBox(png);
  if (q.error) { rec.error = q.error; return rec; }
  rec.canvas = q.w + 'x' + q.h;
  rec.content = q.bbox ? q.bbox.w + 'x' + q.bbox.h : '空';
  if (q.ink === 0) rec.error = '渲染出来是空白图';
  else if (q.bbox && (q.bbox.x <= 1 || q.bbox.y <= 1 || q.bbox.x + q.bbox.w >= q.w - 1 || q.bbox.y + q.bbox.h >= q.h - 1))
    rec.error = `内容贴到画布边缘（${rec.content} / ${rec.canvas}），疑似被裁切`;
  rec.file = path.relative(path.dirname(SRC_ABS), png).split(path.sep).join('/');
  return rec;
}

/**
 * Bounded worker pool over the ONE browser: each worker owns its own page, so
 * blocks render concurrently without the pages sharing a layout context (which
 * is what breaks if you put every diagram in a single document - mermaid's
 * `width="100%"` makes them fight over the container).
 *
 * Results are written by INDEX so the report order still matches document order
 * regardless of which block finishes first - the caller zips `images` with fence
 * order by position, so a shuffled array would attach the wrong PNG to the wrong
 * fence.
 */
const results = new Array(blocks.length);
if (blocks.length) {
  await ensureChromium();
  const workers = Math.min(CONCURRENCY, blocks.length);
  const targets = await Promise.all(Array.from({ length: workers }, async () => {
    const { targetId } = await chromium.cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await chromium.cdp.send('Target.attachToTarget', { targetId, flatten: true });
    return sessionId;
  }));
  let next = 0;
  await Promise.all(targets.map(async (target) => {
    for (;;) {
      const i = next++;
      if (i >= blocks.length) return;
      results[i] = await renderBlock(blocks[i], target);
    }
  }));
}
await closeChromium();
rmTemp(tmp);

// 包内 vendor 旁边有构建时生成的 VERSION（第一行 `mermaid x.y.z`）；外部指定的库没有就只报文件名。
function mermaidLibLabel(lib) {
  try {
    const first = fs.readFileSync(path.join(path.dirname(lib), 'VERSION'), 'utf8').split(/\r?\n/)[0].trim();
    if (first) return `${path.basename(lib)}（${first}）`;
  } catch { /* 没有 VERSION 文件 */ }
  return path.basename(lib);
}

const failed = results.filter((r) => r.error);
console.log(JSON.stringify({
  src: SRC_ABS,
  browser: path.basename(browser),
  mermaid: mermaidLibLabel(LIB),
  outDir: OUT_DIR,
  scale: SCALE,
  theme: THEME || (flagOn(opt, 'no-baseline') ? 'none' : 'baseline: ' + MERMAID_INIT.theme + ' + look:' + MERMAID_INIT.look + ' + layout:' + (MERMAID_INIT.flowchart && MERMAID_INIT.flowchart.layout)),
  blocks: blocks.length,
  rendered: blocks.length - failed.length,
  images: results.filter((r) => r.file && !r.error).map((r) => ({ file: r.file, alt: r.alt, canvas: r.canvas, content: r.content })),
  failed: failed.map((f) => ({ line: f.line, label: f.label, error: f.error })),
}, null, 1));
process.exit(failed.length ? 1 : 0);
