// scripts/render-plantuml.mjs —— 把 Markdown 里的 ```plantuml / ```puml 块渲染成 PNG
//
// 全程离线：本机 Chrome/Edge 无头渲染，交给随扩展打包的 @plantuml/core（TeaVM 版
// PlantUML，无需 JVM/Graphviz/网络）。图片一次渲染成 PNG，供 DOCX 导出嵌入。
//
// 用法:
//   node render-plantuml.mjs <文档.mdtxt> [--out-dir assets] [--prefix puml] [--scale 2]
//        [--dry-run]
//   （取值选项两种写法都认：`--out-dir=x` 与 `--out-dir x`；见 lib/args.mjs）
//
// 输出 JSON（与 render-mermaid.mjs 同形）：blocks / rendered / images / failed。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, flagOn, strOpt, assertNoBare } from './lib/args.mjs';
import { createChromium, findBrowser, installCleanup, rmTemp } from './lib/chromium.mjs';
import { scanPlantumlFences } from './lib/mermaid-fences.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.dirname(HERE);
const NL = '\n';
const BS = String.fromCharCode(92);

const { pos, opt, bare } = parseArgs(process.argv.slice(2), 'render-plantuml.mjs');
assertNoBare(bare, 'render-plantuml.mjs');
const SRC = pos[0];
if (!SRC || !fs.existsSync(SRC)) {
  console.error('用法: node render-plantuml.mjs <文档.mdtxt> [--out-dir assets] [--prefix puml] [--scale 2]');
  process.exit(2);
}
const SRC_ABS = path.resolve(SRC);
const OUT_DIR = path.resolve(strOpt(opt, 'out-dir', null) || path.join(path.dirname(SRC_ABS), 'assets'));
const PREFIX = strOpt(opt, 'prefix', 'puml');
const SCALE = Number(strOpt(opt, 'scale', 2)) || 2;

const browser = findBrowser(['PLANTUML_BROWSER', 'MERMAID_BROWSER']);
if (!browser) {
  console.error('❌ 找不到 Chrome/Edge。设 PLANTUML_BROWSER=<路径>（Linux 上也可装 chromium）');
  process.exit(3);
}

/** 包内 vendor（构建时复制）优先；仓库开发态回退到 node_modules 的 @plantuml/core。 */
function findVendor() {
  const candidates = [
    path.join(SKILL, 'vendor'),
    path.resolve(HERE, '..', '..', '..', 'node_modules', '@plantuml', 'core'),
  ];
  for (const dir of candidates) {
    const engine = path.join(dir, 'plantuml.js');
    const themes = path.join(dir, dir === path.join(SKILL, 'vendor') ? 'plantuml-themes.js' : 'themes.js');
    if (fs.existsSync(engine) && fs.existsSync(themes)) return { engine, themes };
  }
  return null;
}
const vendor = findVendor();
if (!vendor) {
  console.error('❌ 找不到 PlantUML 引擎文件（包内 vendor/plantuml.js 或 node_modules/@plantuml/core）。请先 npm run build。');
  process.exit(3);
}

const md = fs.readFileSync(SRC_ABS, 'utf8');
const blocks = [];
for (const fence of scanPlantumlFences(md)) {
  const before = md.slice(0, fence.start);
  const heads = [...before.matchAll(/^#{1,6} (\d+)(?:\.\d+)* (.+)$/gm)];
  const anyHeads = [...before.matchAll(/^#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm)];
  const chapter = heads.length ? Number(heads[heads.length - 1][1]) : 0;
  const heading = (heads.length ? heads[heads.length - 1][2] : (anyHeads.length ? anyHeads[anyHeads.length - 1][1] : '')).split('**').join('').trim();
  const prevLines = before.split(NL).slice(-8).reverse();
  let caption = '';
  for (const l of prevLines) {
    const t = l.trim();
    if (!t || t.startsWith('`')) continue;
    const c = t.match(/^\*\*(.+?)\*\*[：:]?$/);
    if (c) { caption = c[1]; break; }
    if (t.length > 4) break;
  }
  const statement = fence.code.split(NL).map(l => l.trim()).find(l =>
    l && !/^@(?:start|end)uml$/i.test(l) && !l.startsWith("'") && !/^!theme\b/i.test(l)
  ) || '';
  blocks.push({ line: fence.line, code: fence.code, chapter, title: caption || heading || statement.slice(0, 40) });
}
if (!blocks.length) { console.log(JSON.stringify({ blocks: 0, note: '没有 PlantUML 块' })); process.exit(0); }

const perChapter = new Map();
for (const b of blocks) {
  const n = (perChapter.get(b.chapter) || 0) + 1;
  perChapter.set(b.chapter, n);
  b.seq = n;
  b.label = `图${b.chapter || 0}-${n}`;
  b.alt = b.title.trim();
  b.file = `${PREFIX}-${String(b.chapter || 0).padStart(2, '0')}-${n}.png`;
}
if (flagOn(opt, 'dry-run')) {
  console.log(JSON.stringify(blocks.map(({ code, ...r }) => r), null, 1));
  process.exit(0);
}

const esc = (s) => s.replace(/<[/]script/gi, '<' + BS + '/script');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'puml-'));
fs.mkdirSync(OUT_DIR, { recursive: true });

function pageFor(code) {
  const token = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  const file = path.join(tmp, `p-${Math.random().toString(36).slice(2)}.html`);
  const themesUrl = pathToFileURL(vendor.themes).href;
  const engineUrl = pathToFileURL(vendor.engine).href;
  const html = [
    '<!doctype html><html><head><meta charset="utf-8">',
    '<style>html,body{margin:0;padding:0;background:#fff}#out{display:inline-block;padding:10px;background:#fff}#out svg{display:block}</style>',
    '</head><body>',
    '<pre id="probe" style="position:absolute;left:-9999px">PENDING</pre><div id="out"></div>',
    `<script type="text/plain" id="src">${esc(code)}</script>`,
    '<script type="module">',
    `import ${JSON.stringify(themesUrl)};`,
    `import { renderToString } from ${JSON.stringify(engineUrl)};`,
    `const TOKEN=${JSON.stringify(token + ':')};`,
    "const probe=document.getElementById('probe');",
    "const code=document.getElementById('src').textContent;",
    'const finish=(text)=>{probe.textContent=TOKEN+text;};',
    'try {',
    "  renderToString(code.split(/\\r?\\n/), function(svg) {",
    "    const out=document.getElementById('out'); out.innerHTML=svg;",
    '    const fonts=(document.fonts && document.fonts.ready) ? document.fonts.ready : Promise.resolve();',
    '    fonts.then(function(){ requestAnimationFrame(function(){ requestAnimationFrame(function(){',
    "      const s=out.querySelector('svg');",
    "      if(!s){ finish('ERR:没有生成 SVG'); return; }",
    "      const r=s.getBoundingClientRect();",
    "      finish('SIZE:'+Math.ceil(r.width)+'x'+Math.ceil(r.height));",
    '    }); }); });',
    "  }, function(msg) { finish('ERR:'+String(msg||'PlantUML 渲染失败').replace(/</g,' ').slice(0,400)); }, { dark: false });",
    "} catch(e) { finish('ERR:'+String((e&&e.message)||e).replace(/</g,' ').slice(0,400)); }",
    '</script></body></html>',
  ].join(NL);
  fs.writeFileSync(file, html);
  return { file, token };
}

const chromium = createChromium({ browser, tmpDir: tmp });
installCleanup(() => chromium.close());

async function evaluate(expr) {
  const r = await chromium.cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true }, chromium.sessionId);
  return r && !r.exceptionDetails ? r.result?.value : undefined;
}

async function navigateTo(htmlPath, viewport, token) {
  const S = (method, params) => chromium.cdp.send(method, params, chromium.sessionId);
  await S('Emulation.setDeviceMetricsOverride', { ...viewport, mobile: false });
  await S('Page.navigate', { url: pathToFileURL(htmlPath).href });
  const want = token + ':';
  for (let i = 0; i < 1600; i++) {
    const text = await evaluate("document.getElementById('probe')?.textContent ?? ''");
    if (typeof text === 'string' && text.startsWith(want)) return text.slice(want.length);
    await new Promise((res) => setTimeout(res, 15));
  }
  return 'ERR:等待页面渲染超时';
}

function pngSize(file) {
  const b = fs.readFileSync(file);
  if (b.length < 24 || b.slice(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), bytes: b.length };
}

const results = [];
for (const b of blocks) {
  const rec = { line: b.line, label: b.label, alt: b.alt, file: null, canvas: null, error: null };
  try {
    await chromium.ensure();
    const page = pageFor(b.code);
    const text = await navigateTo(page.file, { width: 4000, height: 3000, deviceScaleFactor: SCALE }, page.token);
    const size = text.match(/^SIZE:(\d+)x(\d+)$/);
    if (!size) {
      const err = text.match(/^ERR:([\s\S]{0,400})/);
      rec.error = (err ? err[1].trim() : '没拿到 SVG 尺寸') + '（PlantUML 渲染失败）';
      results.push(rec);
      continue;
    }
    const W = Number(size[1]) + 20;
    const H = Number(size[2]) + 20;
    // 极大图不裁切：保持完整视口，改按需要降低像素倍率，避免截图超出尺寸上限。
    const pixelScale = Math.min(SCALE, Math.max(0.5, 12000 / Math.max(W, H)));
    await chromium.cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: pixelScale, mobile: false }, chromium.sessionId);
    await new Promise(res => setTimeout(res, 40));
    const shot = await chromium.cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, chromium.sessionId);
    const png = path.join(OUT_DIR, b.file);
    fs.rmSync(png, { force: true });
    fs.writeFileSync(png, Buffer.from(shot.data, 'base64'));
    const sizePng = pngSize(png);
    if (!sizePng) { rec.error = '生成的 PNG 无效'; results.push(rec); continue; }
    rec.file = path.relative(path.dirname(SRC_ABS), png).split(path.sep).join('/');
    rec.canvas = `${sizePng.w}x${sizePng.h}`;
    results.push(rec);
  } catch (e) {
    rec.error = String((e && e.message) || e);
    results.push(rec);
  }
}

await chromium.close();
rmTemp(tmp);

const failed = results.filter(r => r.error);
console.log(JSON.stringify({
  src: SRC_ABS,
  scale: SCALE,
  blocks: blocks.length,
  rendered: blocks.length - failed.length,
  images: results.filter(r => r.file && !r.error).map(r => ({ file: r.file, alt: r.alt, canvas: r.canvas })),
  failed: failed.map(f => ({ line: f.line, label: f.label, error: f.error })),
}, null, 1));
process.exit(failed.length ? 1 : 0);
