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
// 耗时：**一个浏览器进程服务整篇文档**，启动一次、每块两次导航。
// --concurrency（默认 4）是**页数**不是浏览器数。
//
// 出图尺寸：先在 --measure-viewport（默认 4000x3000）里量 SVG 原始尺寸，再按
// 「原始尺寸 + 24」开画布、同尺寸截图 —— 量到多大就画多大。mermaid 的 SVG 是
// width="100%" + max-width:<原始宽>，所以视口必须足够宽，否则图会被等比缩小。
//
// 命名：默认按所在章节编号 assets/fig-<章>-<序>.png，alt 文本为图题（没有则为空）。
// 图题取法：块前最近的整行加粗句 > 块前最近的标题文本 > 首行关键字。
// 质量门：解 PNG 像素，空白图 / 内容贴边（可能被裁切）都会报错退出。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, flagOn, strOpt, assertNoBare } from './lib/args.mjs';
import { createChromium, findBrowser, installCleanup, rmTemp } from './lib/chromium.mjs';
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
const browser = findBrowser(['MERMAID_BROWSER']);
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
  b.alt = b.title.trim();
  b.file = `${PREFIX}-${String(b.chapter || 0).padStart(2, '0')}-${n}.png`;
}
if (flagOn(opt, 'dry-run')) { console.log(JSON.stringify(blocks.map(({ code, ...r }) => r), null, 1)); process.exit(0); }

// ---------- 渲染
const esc = (s) => s.replace(/<[/]script/gi, '<' + BS + '/script');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mmd-'));
fs.mkdirSync(OUT_DIR, { recursive: true });

/** Write the page for one block; returns its path and a per-page probe token. */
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
 * The viewport used to MEASURE a diagram, deliberately much larger than any real
 * diagram: mermaid emits `width="100%"` + `max-width:<intrinsic>`, so the drawn
 * width is `min(container, intrinsic)` with `container = viewport - 20`. A wide
 * viewport makes `min()` resolve to the intrinsic size instead of clamping the
 * diagram; the layout itself comes from the intrinsic viewBox.
 */
const MEASURE_VP = { width: 4000, height: 3000 };

/** Number of pages in flight inside the one browser. */
const CONCURRENCY = Math.max(1, Math.min(8, Number(strOpt(opt, 'concurrency', 4)) || 4));

/** `--measure-viewport=WxH` overrides the clamped default; see `MEASURE_VP`. */
const VIEWPORT_OVERRIDE = (() => {
  const m = String(strOpt(opt, 'measure-viewport', '')).match(/^(\d+)x(\d+)$/);
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
})();

const chromium = createChromium({ browser, tmpDir: tmp });
installCleanup(() => chromium.close());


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
 * One page render: navigate, wait for THIS page's probe (keyed by a per-page
 * token so a stale document cannot be mistaken for an answer), read it.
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

/** Wait for fonts before rasterising so text layout is deterministic. */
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

/** Render one block: measure at a large viewport, then screenshot at that canvas size. */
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

/** Bounded worker pool over one browser; each worker owns a page; results by index. */
const results = new Array(blocks.length);
if (blocks.length) {
  await chromium.ensure();
  const workers = Math.min(CONCURRENCY, blocks.length);
  const targets = await Promise.all(Array.from({ length: workers }, () => chromium.newPage()));
  let next = 0;
  await Promise.all(targets.map(async (target) => {
    for (;;) {
      const i = next++;
      if (i >= blocks.length) return;
      results[i] = await renderBlock(blocks[i], target);
    }
  }));
}
await chromium.close();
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
