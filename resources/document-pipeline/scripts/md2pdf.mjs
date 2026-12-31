// scripts/md2pdf.mjs —— Markdown 导出 PDF（复用单文件 HTML 管线 + 本机 Chromium 打印）
//
// 用法:
//   node md2pdf.mjs <文档.mdtxt> [-o out.pdf] [--page-size a4|letter]
//        [--margins normal|narrow|none] [--no-page-numbers] [--json]
//   取值的选项两种写法都认：`--out=x` 与 `--out x`；见 lib/args.mjs。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, flagOn, strOpt, assertNoBare } from './lib/args.mjs';
import { exportWebDocument } from './lib/web-export.mjs';
import { createChromium, findBrowser, installCleanup, rmTemp } from './lib/chromium.mjs';

const { pos, opt, bare } = parseArgs(process.argv.slice(2), 'md2pdf.mjs');
assertNoBare(bare, 'md2pdf.mjs');
const src = pos[0];
if (!src || !fs.existsSync(src)) {
  console.error('用法: node md2pdf.mjs <文档.mdtxt> [-o out.pdf] [--page-size a4] [--margins normal]');
  process.exit(2);
}
const srcAbs = path.resolve(src);
const outArg = strOpt(opt, 'out', '');
const outAbs = outArg ? path.resolve(outArg) : srcAbs.replace(/\.[^./\\]+$/, '') + '.pdf';
const pageSize = String(strOpt(opt, 'page-size', 'a4')).toLowerCase() === 'letter' ? 'letter' : 'a4';
const marginsName = String(strOpt(opt, 'margins', 'normal')).toLowerCase();
const margins = marginsName === 'narrow' ? 0.4 : marginsName === 'none' ? 0 : 0.7;
const pageNumbers = !flagOn(opt, 'no-page-numbers');

const PAPER = { a4: { width: 8.27, height: 11.69 }, letter: { width: 8.5, height: 11 } }[pageSize];
const browser = findBrowser(['PDF_BROWSER', 'MERMAID_BROWSER', 'PLANTUML_BROWSER']);
if (!browser) {
  console.error('❌ 找不到 Chrome/Edge，无法导出 PDF。请安装 Chrome/Edge，或设置 PDF_BROWSER=<路径>。');
  process.exit(3);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-pdf-'));
const htmlPath = path.join(work, 'doc.html');
let chromium;
try {
  const htmlReport = exportWebDocument({
    format: 'html',
    src: srcAbs,
    out: htmlPath,
    title: strOpt(opt, 'title', ''),
    author: strOpt(opt, 'author', ''),
    lang: strOpt(opt, 'lang', ''),
    tocDepth: Math.min(6, Math.max(1, Math.floor(Number(strOpt(opt, 'toc-depth', 3))) || 3)),
    noMermaid: flagOn(opt, 'no-mermaid'),
    keepMermaidCode: flagOn(opt, 'keep-mermaid-code'),
    mermaidScale: Number(strOpt(opt, 'mermaid-scale', 2)) || 2,
    css: strOpt(opt, 'css', ''),
  });

  chromium = createChromium({ browser, tmpDir: work });
  installCleanup(() => chromium.close());
  await chromium.ensure();
  const S = (method, params) => chromium.cdp.send(method, params, chromium.sessionId);
  await S('Page.navigate', { url: pathToFileURL(htmlPath).href });
  let ready = false;
  for (let i = 0; i < 600; i += 1) {
    const r = await S('Runtime.evaluate', {
      expression: `(() => document.readyState === 'complete' && Array.from(document.images).every(i => i.complete) && (!document.fonts || document.fonts.status === 'loaded'))()`,
      returnByValue: true,
    });
    if (r?.result?.value === true) { ready = true; break; }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  if (!ready) throw new Error('等待 HTML 页面加载超时');

  const footer = pageNumbers
    ? '<div style="width:100%;font-size:9px;text-align:center;color:#666;font-family:sans-serif"><span class="pageNumber"></span> / <span class="totalPages"></span></div>'
    : '<span></span>';
  const pdf = await S('Page.printToPDF', {
    printBackground: true,
    paperWidth: PAPER.width,
    paperHeight: PAPER.height,
    marginTop: margins,
    marginBottom: margins,
    marginLeft: margins,
    marginRight: margins,
    displayHeaderFooter: pageNumbers,
    headerTemplate: '<span></span>',
    footerTemplate: footer,
    preferCSSPageSize: false,
  });
  const bytes = Buffer.from(pdf.data, 'base64');
  if (bytes.length < 5 || bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new Error('Chromium 没有生成有效 PDF');
  }
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, bytes);
  const report = {
    ok: true,
    format: 'pdf',
    out: outAbs,
    title: htmlReport.title,
    source: htmlReport.source,
    output: { ...htmlReport.output, bytes: bytes.length, pageSize, margins: marginsName, pageNumbers },
    warnings: htmlReport.warnings,
  };
  console.log(JSON.stringify(report, null, 1));
} catch (error) {
  console.error('❌ ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
} finally {
  if (chromium) await chromium.close().catch(() => {});
  rmTemp(work);
}
