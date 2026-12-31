// scripts/md2html.mjs —— Markdown 导出单文件 HTML（pandoc + 内嵌 CSS/图片/Mermaid）
//
// 用法:
//   node md2html.mjs <文档.mdtxt> [-o out.html]
//        [--css 样式表路径] [--title 标题] [--author 作者] [--lang zh-CN]
//        [--toc-depth 3] [--mermaid-scale 2]
//        [--no-mermaid] [--keep-mermaid-code] [--json]
//   取值的选项两种写法都认：`--out=x` 与 `--out x`；见 lib/args.mjs。
//
// 单文件自包含：CSS、本地图片、Mermaid 渲染出的 PNG 全部内嵌进输出 HTML。
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, flagOn, strOpt, assertNoBare } from './lib/args.mjs';
import { exportWebDocument } from './lib/web-export.mjs';

const { pos, opt, bare } = parseArgs(process.argv.slice(2), 'md2html.mjs');
assertNoBare(bare, 'md2html.mjs');
const src = pos[0];
if (!src || !fs.existsSync(src)) {
  console.error('用法: node md2html.mjs <文档.mdtxt> [-o out.html] [--title 标题] [--css 样式表]');
  process.exit(2);
}
const srcAbs = path.resolve(src);
const outArg = strOpt(opt, 'out', '');
const out = outArg ? path.resolve(outArg) : srcAbs.replace(/\.[^./\\]+$/, '') + '.html';
const tocDepth = Math.min(6, Math.max(1, Math.floor(Number(strOpt(opt, 'toc-depth', 3))) || 3));
const mermaidScale = Number(strOpt(opt, 'mermaid-scale', 2)) || 2;

try {
  const report = exportWebDocument({
    format: 'html',
    src: srcAbs,
    out,
    title: strOpt(opt, 'title', ''),
    author: strOpt(opt, 'author', ''),
    lang: strOpt(opt, 'lang', ''),
    tocDepth,
    noMermaid: flagOn(opt, 'no-mermaid'),
    keepMermaidCode: flagOn(opt, 'keep-mermaid-code'),
    mermaidScale,
    css: strOpt(opt, 'css', ''),
  });
  console.log(JSON.stringify(report, null, 1));
} catch (error) {
  console.error('❌ ' + (error instanceof Error ? error.message : String(error)));
  process.exit(1);
}
