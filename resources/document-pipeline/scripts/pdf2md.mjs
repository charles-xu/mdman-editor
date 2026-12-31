// scripts/pdf2md.mjs —— 从文字型 PDF 导入可维护的 Markdown
// 用法:
//   node pdf2md.mjs <src.pdf> [out.md] [--title T] [--assets DIR]
// 说明:
//   - 使用随管线打包的 PDF.js 读取文字层与位置，不联网、不执行 PDF 内脚本；
//   - 加密/权限保护、扫描/影印、损坏或空 PDF 给出明确中文报错并返回非 0；
//   - 输出先写临时文件，成功后替换目标，失败不会留下半成品；
//   - PDF 不提取 Word 模板，也不提取嵌入图片（检测到纯图片页会给出警告或报错）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, strOpt, assertNoBare } from './lib/args.mjs';
import { extractPdf, PdfImportError } from './lib/pdf-extract.mjs';

const EXIT_CODE = { encrypted: 3, protected: 3, scanned: 4, unreadable: 5, empty: 6 };

function writeAtomic(file, content) {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const temp = `${file}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(temp, content, 'utf8');
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch { /* best effort */ }
    throw error;
  }
}

async function main() {
  const { pos, opt, bare } = parseArgs(process.argv.slice(2), 'pdf2md.mjs');
  assertNoBare(bare, 'pdf2md.mjs');
  const src = pos[0];
  if (!src || !fs.existsSync(src)) {
    console.error('用法: node pdf2md.mjs <src.pdf> [out.md] [选项]');
    process.exit(2);
  }
  const out = path.resolve(pos[1] || path.basename(src).replace(/\.pdf$/i, '') + '.md');
  const assets = path.resolve(strOpt(opt, 'assets', path.join(path.dirname(out), 'assets')));
  const assetLink = path.relative(path.dirname(out), assets).split(path.sep).join('/') || '.';
  try {
    const result = await extractPdf(path.resolve(src), {
      title: strOpt(opt, 'title', null),
      assetsDir: assets,
      assetLink,
    });
    writeAtomic(out, result.markdown);
    const headings = (result.markdown.match(/^#{1,6} /gm) || []).length;
    console.log(JSON.stringify({
      ok: true,
      out,
      pages: result.pages,
      chars: result.chars,
      headings,
      warnings: result.warnings,
    }, null, 2));
  } catch (error) {
    if (error instanceof PdfImportError) {
      console.error(`PDF_${error.kind.toUpperCase()}: ${error.message}`);
      process.exit(EXIT_CODE[error.kind] || 5);
    }
    console.error(`PDF_UNREADABLE: 无法读取 PDF：${error instanceof Error ? error.message : String(error)}`);
    process.exit(5);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
