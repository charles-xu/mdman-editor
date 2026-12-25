// scripts/verify.mjs —— 保真校验：docx 原文与 Markdown 逐段比对
// 用法: node verify.mjs <src.docx> <out.mdtxt> [--show N]
// 分类口径：
//   - Word 目录（TOC 样式段落）：转换时由 Markdown 目录替代，不计入丢失
//   - 封面/修订页（第一个标题之前的段落）：现在默认保留在正文里；未命中的才计入「封面前置页」
//   - 其余未命中段落 = 真正的内容丢失，必须人工核对
import fs from 'node:fs';
import { readZip } from './lib/zip.mjs';
import { parseOutlineStyles, paragraphOutlineLevel } from './lib/docx-outline.mjs';
import { parseArgs, strOpt, assertNoBare } from './lib/args.mjs';

const { pos, opt, bare } = parseArgs(process.argv.slice(2), 'verify.mjs');
assertNoBare(bare, 'verify.mjs');
const [src, out] = pos;
const show = Number(strOpt(opt, 'show', 15)) || 15;
if (!src || !out || !fs.existsSync(src) || !fs.existsSync(out)) { console.error('用法: node verify.mjs <src.docx> <out.mdtxt>'); process.exit(2); }

// 只比较文字与数字：标点、Markdown 标记、符号（箭头/项目符号）和空白都剥掉。
// 修订文档里同一段可能混有删除/插入片段（生成 md 用 ~~删线~~ / 加粗表示），
// 按精确字符比对会把「内容都在、只是多了标记」误报成丢失。
// 表格单元格里的换行用 `<br>` 表示（nf 归一化会保留 br 两个字母），须先剥掉。
// 只剥 `<br>`：正文里可能真有 XML/HTML 片段（`<uses-permission … />`），不能整段当标签删。
const norm = (s) =>
  String(s)
    .replace(/<\/?br\s*\/?>/gi, '')
    .replace(/[\uE000-\uF8FF]/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '');

const xml = (readZip(fs.readFileSync(src)).get('word/document.xml') || Buffer.from('')).toString('utf8');
const stylesXml = (readZip(fs.readFileSync(src)).get('word/styles.xml') || Buffer.from('')).toString('utf8');
const tocStyle = new Set();
for (const m of stylesXml.matchAll(/<w:style [^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)) {
  const nm = (m[2].match(/<w:name w:val="([^"]+)"/) || [])[1] || '';
  if (/^toc ?\d$/i.test(nm) || /TOC/i.test(nm) || /^TOC/i.test(m[1])) tocStyle.add(m[1]);
}

const { styles: outlineStyles } = parseOutlineStyles(stylesXml);
const paras = (xml.match(/<w:p(?: [^>]*)?>[\s\S]*?<\/w:p>/g) || []).map((p) => ({
  // 同时收 w:t 与 w:delText：docx2md 用 --track-changes=all，删除内容也进了 md，
  // 只读 w:t 会让源段落少了删掉的那些字，从而误报未命中。
  text: [...p.matchAll(/<(?:w:t|w:delText)(?: [^>]*)?>([\s\S]*?)<\/(?:w:t|w:delText)>/g)].map((m) => m[1]).join('')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'),
  style: (p.match(/<w:pStyle w:val="([^"]+)"/) || [])[1] || '',
  // 标题判定与 docx2md 第一步同口径：样式继承 + outlineLvl + 多级编号（自定义样式名
  // 的中文规范模板只认 `<w:outlineLvl>` 或 pStyle="1..5" 会把整篇标题漏掉，封面段落
  // 就被误算成「内容丢失」）。
  isHead: paragraphOutlineLevel(outlineStyles, p) !== undefined,
}));
const firstHead = paras.findIndex((p) => p.isHead && p.text.trim());

// 批注转脚注后正文里会出现 `[^n]` 引用标记（文末还有 `[^n]: …` 定义）。它不属于
// 原文段落文字，比对正文段落时要剥掉；否则含批注的段落会被误报成「未命中」。
// 脚注引用只认 [^1] / [^name]（字母数字）。正文里转义的 `\[^a-z0-9\]`（正则字符类）
// 也长成 `[^...]`，按宽泛正则一起剥会把代码段剥坏、误报未命中。
const M = norm(fs.readFileSync(out, 'utf8').replace(/\[\^[A-Za-z0-9_-]+\]/g, ''));
const buckets = { matched: 0, toc: 0, cover: 0, lost: [] };
paras.forEach((p, i) => {
  const n = norm(p.text);
  if (!n) return;
  if (M.includes(n)) { buckets.matched++; return; }
  if (tocStyle.has(p.style) || /^toc\d?$/i.test(p.style)) { buckets.toc++; return; }
  if (firstHead >= 0 && i < firstHead) { buckets.cover++; return; }
  buckets.lost.push(p.text.trim().replace(/\s+/g, ' ').slice(0, 100));
});

const judged = buckets.matched + buckets.lost.length;
const rate = judged ? ((buckets.matched / judged) * 100).toFixed(1) : '0';
const verdict = buckets.lost.length === 0 ? '✅ 正文段落全部命中' : Number(rate) >= 99 ? '⚠ 少量段落未命中，需人工确认' : '❌ 有内容丢失，别直接用这版';

console.log(JSON.stringify({
  src, out,
  正文匹配率: rate + '%',
  命中: buckets.matched,
  未命中: buckets.lost.length,
  已忽略的Word目录条目: buckets.toc,
  已忽略的封面前置页: buckets.cover,
  未命中样例: buckets.lost.slice(0, show),
  verdict,
  提示: null,
  退出码: buckets.lost.length === 0 ? 0 : Number(rate) >= 99 ? 1 : 2,
  退出码含义: '0=无丢失；1=少量未命中，逐条确认是否可解释；2=疑似内容丢失，不要直接交付',
}, null, 1));
process.exit(buckets.lost.length === 0 ? 0 : Number(rate) >= 99 ? 1 : 2);
