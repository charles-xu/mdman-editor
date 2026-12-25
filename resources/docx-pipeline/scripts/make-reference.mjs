// scripts/make-reference.mjs —— 生成/修正 md -> Word 用的 reference.docx 模板
// 做四件事：1) 中文字体（正文宋体、标题黑体，去掉主题字体引用）2) 关掉 Heading 样式的自动编号，
// 避免与 Markdown 里已写死的章节号叠加成「1. 1 引言」 3) 页面设为 A4 + 公文页边距
// 4) 引用块套上参照件（变体 E）的外观：F5F5F5 底 + 7F7F7F 竖条 + 240/120 缩进，
//    见 applyQuoteStyle
// 用法:
//   node make-reference.mjs [--out <path>] [--body-font 宋体] [--head-font 黑体] [--latin-font Calibri]
//        [--size 24] [--margins normal|narrow]
//        （取值的选项两种写法都认：`--out=x` 与 `--out x`；见 lib/args.mjs）
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformZip } from './lib/zip.mjs';
import { applyQuoteStyle, QUOTE_STYLE_IDS, ensureRPr, footnoteSizeOf } from './lib/docx-style.mjs';
import { parseArgs, strOpt, assertNoBare } from './lib/args.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.dirname(HERE);
const { opt, bare } = parseArgs(process.argv.slice(2), 'make-reference.mjs');
assertNoBare(bare, 'make-reference.mjs');
const out = path.resolve(strOpt(opt, 'out', null) || path.join(SKILL, 'templates', 'reference.docx'));
const BODY = strOpt(opt, 'body-font', '宋体');
const HEAD = strOpt(opt, 'head-font', '黑体');
const LATIN = strOpt(opt, 'latin-font', 'Calibri');
const SIZE = strOpt(opt, 'size', null) ? Number(opt.size) : null; // 半磅值：24=小四，21=五号
const MARGINS = opt.margins === 'narrow'
  ? { top: 720, bottom: 720, left: 720, right: 720, header: 432, footer: 288 }
  : { top: 1440, bottom: 1440, left: 1800, right: 1800, header: 851, footer: 992 };

const base = execFileSync('pandoc', ['--print-default-data-file', 'reference.docx'], { maxBuffer: 1 << 28, encoding: 'buffer' });
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, base);

const stat = { headingStyles: 0, numberingRemoved: 0, colorsFixed: 0, fontsSet: 0, pgSz: false, pgMar: false, quoteStyled: false };
transformZip(out, out, (parts) => {
  let styles = parts.get('word/styles.xml').toString('utf8');

  // 1) docDefaults：正文字体 + 语言
  styles = styles.replace(/<w:docDefaults>([\s\S]*?)<\/w:docDefaults>/, (m, inner) => {
    let d = inner;
    const rf = `<w:rFonts w:ascii="${LATIN}" w:hAnsi="${LATIN}" w:eastAsia="${BODY}" w:cs="${LATIN}"/>`;
    d = d.includes('<w:rFonts') ? d.replace(/<w:rFonts[^>]*\/>/, rf) : d.replace(/(<w:rPr[^>]*>)/, '$1' + rf);
    if (!/<w:lang [^>]*w:eastAsia/.test(d)) d = d.replace(/<\/w:rPr>/, '<w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr>');
    // ⚠️ `<w:sz ... />` 里空元素**斜杠前有一个空格**（pandoc 的写法），而 `<w:sz .../>`
    // 没有 —— 这是两种不同的字面量，正则必须容忍中间的空白。曾经写的是
    // `/<w:sz w:val="\d+"\/>/`，于是 pandoc 出厂模板永远匹配不上：`--size 21` 静默无效，
    // 报告里却写着「size: 21」。同一个函数里的字体正则用了 `[^>]*` 所以能中，
    // 两个字面量只错了一个 —— README 里「--size 21 落到了成品」那条验收记录也是错的。
    // 用 `[^>]*?` 吃掉属性间的空白，两种写法都认。
    if (SIZE) {
      d = d.replace(/<w:sz\s[^>]*\/>/, `<w:sz w:val="${SIZE}"/>`).replace(/<w:szCs\s[^>]*\/>/, `<w:szCs w:val="${SIZE}"/>`);
    }
    return `<w:docDefaults>${d}</w:docDefaults>`;
  });

  // 2) 逐个样式：标题用黑体、黑色、去自动编号；其余补 eastAsia 字体
  //
  // 脚注字号由**模板当前的正文默认字号**推导（小一档，见 footnoteSizeOf），
  // 不写死数字：`--size` 改了或 pandoc 默认模板改了，脚注都跟着走。
  // 放在这里取是因为上面第 1 步已经把 `--size` 写进 docDefaults 了。
  const baseSize = Number((styles.match(/<w:docDefaults>[\s\S]*?<w:sz w:val="(\d+)"/) || [])[1]) || 24;
  const FOOT_SIZE = footnoteSizeOf(baseSize);
  styles = styles.replace(/<w:style [^>]*>[\s\S]*?<\/w:style>/g, (block) => {
    const name = (block.match(/<w:name w:val="([^"]+)"/) || [])[1] || '';
    const isHead = /^(heading|标题)\s*[1-9]$/i.test(name);
    let b = block;
    const font = isHead ? HEAD : BODY;
    const rf = `<w:rFonts w:eastAsia="${font}"/>`;
    if (/<w:rFonts[^>]*\/>/.test(b)) b = b.replace(/<w:rFonts[^>]*\/>/, (m) => m.replace(/ w:(?:eastAsia|eastAsiaTheme)="[^"]*"/g, '').replace(/\/>$/, ` w:eastAsia="${font}"/>`));
    else if (/<w:rPr>/.test(b)) b = b.replace(/<w:rPr>/, `<w:rPr>${rf}`);
    // 没有 rPr 时**不能**直接追加到 </w:style> 前：表格/行/单元格样式里 tblPr 之类
    // 排在后面，rPr 插到它们后面会被 Word 静默丢弃。按 OOXML 顺序插，见 ensureRPr。
    else b = ensureRPr(b, `<w:rPr>${rf}</w:rPr>`);
    stat.fontsSet++;

    // 脚注样式（FootnoteText / Footnote Block Text / 脚注文本…）：显式写小一档字号。
    const styleId = (block.match(/w:styleId="([^"]+)"/) || [])[1] || '';
    const isFootnote =
      /^(?:footnote text|footnote block text|脚注文本|脚注文本块)$/i.test(name) ||
      /^Footnote(?:Block)?Text$/i.test(styleId);
    if (isFootnote) {
      const szPair = `<w:sz w:val="${FOOT_SIZE}"/><w:szCs w:val="${FOOT_SIZE}"/>`;
      if (/<w:sz\s[^>]*\/>/.test(b)) {
        b = b.replace(/<w:sz\s[^>]*\/>/, `<w:sz w:val="${FOOT_SIZE}"/>`);
      } else if (/<w:rPr>/.test(b)) {
        b = b.replace(/<\/w:rPr>/, `${szPair}</w:rPr>`);
      }
      if (/<w:szCs\s[^>]*\/>/.test(b)) b = b.replace(/<w:szCs\s[^>]*\/>/, `<w:szCs w:val="${FOOT_SIZE}"/>`);
    }

    if (isHead) {
      stat.headingStyles++;
      const nb = b.replace(/<w:numPr>[\s\S]*?<\/w:numPr>/g, '');
      if (nb !== b) { stat.numberingRemoved++; b = nb; }
      const cb = b.replace(/<w:color [^>]*\/>/g, '<w:color w:val="auto"/>');
      if (cb !== b) { stat.colorsFixed++; b = cb; }
      if (!/<w:b\/>/.test(b) && /<w:rPr>/.test(b)) b = b.replace(/<w:rPr>/, '<w:rPr><w:b/>');
    }
    return b;
  });

  // 3) 引用块外观：F5F5F5 底 + 7F7F7F 竖条 + 缩进（对齐参照件的「变体 E」）。
  //    两个样式都要在：正文引用是 BlockText，**脚注里的引用是 FootnoteBlockText** ——
  //    只查 BlockText 的话，只用脚注引用的模板会连一个引用样式都拿不到。
  if (QUOTE_STYLE_IDS.some((id) => styles.includes(`w:styleId="${id}"`))) {
    const styled = applyQuoteStyle(styles, null);
    if (styled !== styles) { stat.quoteStyled = true; styles = styled; }
  }

  // 4) 页面：A4 + 页边距
  //
  // pandoc 出厂的 document.xml 里，sectPr **只有 footnotePr、压根没有 pgSz/pgMar**
  // （实测：`<w:sectPr><w:footnotePr><w:numRestart w:val="eachSect"/></w:footnotePr></w:sectPr>`）。
  // 所以「替换已有元素」这种写法一个都命中不了 —— 脚本头上声称的第 3 件事
  // （「页面设为 A4 + 公文页边距」）其实从没发生过，报告里 pgSz:false 是如实反映了这一点。
  // 现在改成**有则改、无则插**，与 applyProfile 的写法同口径。
  let doc = parts.get('word/document.xml').toString('utf8');
  const pgSz = `<w:pgSz w:w="11906" w:h="16838"/>`;
  const pgMar = `<w:pgMar w:top="${MARGINS.top}" w:right="${MARGINS.right}" w:bottom="${MARGINS.bottom}" w:left="${MARGINS.left}" w:header="${MARGINS.header}" w:footer="${MARGINS.footer}" w:gutter="0"/>`;
  if (/<w:pgSz[^>]*\/>/.test(doc)) {
    doc = doc.replace(/<w:pgSz[^>]*\/>/, pgSz);
    stat.pgSz = true;
  }
  if (/<w:pgMar[^>]*\/>/.test(doc)) {
    doc = doc.replace(/<w:pgMar[^>]*\/>/, pgMar);
    stat.pgMar = true;
  }
  if (!stat.pgSz || !stat.pgMar) {
    // 缺哪个补哪个，插到 sectPr 开头（OOXML 里 pgSz/pgMar 必须排在 footnotePr 之类之前）。
    const fill = `${stat.pgSz ? '' : pgSz}${stat.pgMar ? '' : pgMar}`;
    if (/<w:sectPr[^>]*\/>/.test(doc)) {
      doc = doc.replace(/<w:sectPr([^>]*?)\/>/, (whole, attrs) => `<w:sectPr${attrs}>${fill}</w:sectPr>`);
      stat.pgSz = true;
      stat.pgMar = true;
    } else if (/<w:sectPr[^>]*>/.test(doc)) {
      doc = doc.replace(/<w:sectPr([^>]*?)>/, (whole, attrs) => `<w:sectPr${attrs}>${fill}`);
      stat.pgSz = true;
      stat.pgMar = true;
    } else {
      doc = doc.replace('</w:body>', `<w:sectPr>${fill}</w:sectPr></w:body>`);
      stat.pgSz = true;
      stat.pgMar = true;
    }
  }

  return { 'word/styles.xml': styles, 'word/document.xml': doc };
});

console.log(JSON.stringify({
  out,
  bodyFont: BODY,
  headFont: HEAD,
  latinFont: LATIN,
  size: SIZE || 'pandoc 默认',
  page: stat.pgSz ? 'A4' : '未改到 sectPr（保持模板页面）',
  margins: opt.margins || 'normal',
  patched: stat,
  note: stat.numberingRemoved === 0 ? '模板标题样式本来就没有自动编号（不会双编号）' : `已关掉 ${stat.numberingRemoved} 个标题样式的自动编号`,
  quote: stat.quoteStyled ? '引用块已套参照件外观（F5F5F5 底 + 7F7F7F 竖条 + 240/120 缩进）' : '模板里没有 BlockText 样式，引用外观未改',
}, null, 1));
