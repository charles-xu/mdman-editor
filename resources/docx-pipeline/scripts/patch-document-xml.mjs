// scripts/patch-document-xml.mjs
// docx -> md 的第 1 步：把「只有大纲级别(outlineLvl)+多级自动编号」表达的标题段落，
// 改写成真正的 Heading N 段落样式，并去掉标题段落上的 numPr。
// 否则 pandoc 会把这些标题读成有序列表项，Markdown 层级直接断裂。
//
// 用法: node patch-document-xml.mjs <src.docx> <dst.docx>
import fs from 'node:fs';
import { readZip, writeZip, diagnoseUnreadableDocx } from './lib/zip.mjs';
import {
  parseOutlineStyles,
  effectiveOutline,
  isTitleStyle,
  isTocStyle,
  paragraphText,
  paragraphOutlineLevel,
  paragraphHasAutoNumbering,
} from './lib/docx-outline.mjs';
import { parseNumbering, parseStyleNumPr, computeNumberingLabels, resolveStyleNumPr } from './lib/docx-numbering.mjs';

const [src, dst] = process.argv.slice(2);
if (!src || !dst) {
  console.error('用法: node patch-document-xml.mjs <src.docx> <dst.docx>');
  process.exit(2);
}

let parts;
try {
  parts = readZip(fs.readFileSync(src));
} catch (error) {
  const hint = diagnoseUnreadableDocx(fs.readFileSync(src));
  console.error(`无法读取 DOCX：${hint ? hint.message : (error && error.message) || String(error)}`);
  process.exit(3);
}
const styles = (parts.get('word/styles.xml') || Buffer.from('')).toString('utf8');
let doc = (parts.get('word/document.xml') || Buffer.from('')).toString('utf8');
if (!parts.get('word/document.xml')) {
  console.error('缺少 word/document.xml，不是有效的 docx');
  process.exit(2);
}

// outlineLvl(0 基) -> styles.xml 里 heading 样式的 styleId（按样式名找，不假设 id 是 "1"/"2"）
// 中文规范模板大量使用自定义样式名（「HR标题1」「标准文件_章标题」…），大纲级别写在
// 样式自己的 <w:pPr><w:outlineLvl> 里或靠 basedOn 继承，段落本身往往没有 outlineLvl。
// 只看段落本身会把整篇标题当普通段落/列表（实测一份 64 个标题的国标文档只识别出 1 个）。
const { styles: styleInfo, headingId } = parseOutlineStyles(styles);

const stats = { promoted: 0, numPrRemoved: 0, pageBreaksRemoved: 0, pageBreaksKept: 0, tocRemoved: 0, indentStripped: 0, missingStyles: [], headingTexts: [], autoNumbered: 0, labelsBaked: 0, headingLabelsBaked: 0, pageBreaksDropped: 0, listMoved: 0, listContinued: 0 };
for (const lvl of Object.keys(headingId)) if (!headingId[lvl]) delete headingId[lvl];

// 非列表段落的左侧缩进：pandoc 的 docx reader 会把带 w:left 缩进的段落读成引用块
// （BlockQuote → Markdown `>`），Word 文档里的层级缩进不是引用，不能带进 Markdown。
// 只去掉 left/leftChars/start/startChars，保留 firstLine/hanging（那些不影响引用判定）。
// 有有效 numPr 的列表段落不动：缩进是列表层级，pandoc 按列表读取。
function activeNumbering(pr, p) {
  const num = pr.match(/<w:numPr>[\s\S]*?<\/w:numPr>/);
  if (num) {
    const id = (num[0].match(/<w:numId w:val="(\d+)"/) || [])[1];
    if (id !== undefined) return id !== '0';
  }
  // 段落没直写 numPr 时看样式链：样式带自动编号的段落也按列表/编号段落处理。
  return p ? paragraphHasAutoNumbering(styleInfo, p) : false;
}
function stripLeftIndent(pr) {
  const ind = pr.match(/<w:ind\b[^>]*\/>/);
  if (!ind) return pr;
  const before = ind[0];
  let after = before.replace(/\s+w:(leftChars|left|startChars|start)="(-?\d+)"/g, (m, name, val) =>
    Number(val) === 0 ? m : ''
  );
  if (after === before) return pr;
  if (/^<w:ind\s*\/>$/.test(after)) after = '';
  return pr.replace(before, after);
}

/**
 * Word 里「编号项 + 正文段落 + 编号项」交替出现（如 1. / 1.1. / 2. / 2.1. … 或术语条
 * 3.1 / 3.2 … 之间夹条目说明）：
 *
 * 1) 占位编号：有些模板把编号挂在**空段落**上（style 106 的空「一级条标题」），真正的条文
 *    写在下一段普通正文里。Word 里看到的是 `3.2 认证（authentication）`，pandoc 读到的
 *    却是 `2.` 后面跟一个空列表项，条文掉到列表外。把编号挪到紧邻的下一段（并删掉空
 *    占位段），列表项才是条文本身。
 * 2) 续段：Word 的有序列表允许条目之间夹正文段落（条目的说明/展开），pandoc 按 docx
 *    读时把正文段落当成「列表结束」，下一个编号项就变成新的列表（从 1. 重新计数）。
 *    给两个编号项之间的纯正文段加上 `numId=0`（取消编号）：pandoc 把它当列表项的续段
 *    （渲染为 `<li>` 内的段落），编号由 Markdown 列表顺序决定，连续编号就保住了；
 *    同时它不会出现在 Markdown 里（GFM 没有续段语法，续段与列表项的归属由缩进决定）。
 *    只处理「同一个 numId 的两个编号项之间」的段落：列表结束后（末尾项之后、标题之前）
 *    的大段正文不缩进——选手册里那是下一节正文，不属于最后一个条目。
 *    缩进：条目的续段与其父条目左缩进不同（Word 里条目悬挂缩进、续段是正文缩进），
 *    不能拿缩进做判据，否则会把 6.1 里所有续段都排除掉。
 */
function restoreListContinuations(xml) {
  const spans = [...xml.matchAll(/<w:p(?: [^>]*)?>[\s\S]*?<\/w:p>/g)].map((m) => ({
    start: m.index, end: m.index + m[0].length, xml: m[0],
  }));
  if (!spans.length) return { xml, stats: { moved: 0, continued: 0 } };
  const tableRanges = [...xml.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>/g)].map((m) => [m.index, m.index + m[0].length]);
  const inTable = (i) => tableRanges.some(([a, b]) => spans[i].start >= a && spans[i].start < b);
  const eff = (p) => {
    const pPr = (p.match(/<w:pPr>[\s\S]*?<\/w:pPr>/) || [''])[0];
    const np = pPr.match(/<w:numPr>[\s\S]*?<\/w:numPr>/);
    if (np) {
      const id = (np[0].match(/<w:numId w:val="(\d+)"/) || [])[1];
      if (id === '0') return null;
    }
    let numId = np ? (np[0].match(/<w:numId w:val="(\d+)"/) || [])[1] : undefined;
    let ilvl = np ? (np[0].match(/<w:ilvl w:val="(\d+)"/) || [])[1] : undefined;
    if (numId === undefined || ilvl === undefined) {
      const st = resolveStyleNumPr(styleNumPr, basedOnMap, (p.match(/<w:pStyle w:val="([^"]+)"/) || [])[1]);
      if (numId === undefined) numId = st.numId;
      if (ilvl === undefined) ilvl = st.ilvl;
    }
    if (numId === undefined || numId === '0') return null;
    return { numId: String(numId), ilvl: ilvl === undefined ? 0 : Number(ilvl), direct: !!np };
  };
  const withNumPr = (p, numPr) => {
    const pPr = p.match(/<w:pPr>[\s\S]*?<\/w:pPr>/);
    if (pPr) return p.replace(pPr[0], pPr[0].replace(/<w:numPr>[\s\S]*?<\/w:numPr>/, '').replace('<w:pPr>', '<w:pPr>' + numPr));
    return p.replace(/(<w:p\s*[^>]*>)/, '$1<w:pPr>' + numPr + '</w:pPr>');
  };
  const out = spans.map((s) => s.xml);
  const removed = new Set();
  // 1) 空占位的编号挪给下一段正文
  let moved = 0;
  for (let i = 0; i + 1 < spans.length; i++) {
    if (inTable(i) || inTable(i + 1)) continue;
    const p = spans[i].xml;
    if (paragraphText(p).trim()) continue;
    const n = eff(p);
    if (!n) continue;
    const q = spans[i + 1].xml;
    const qt = paragraphText(q).trim();
    if (!qt) continue;
    // 下一段自己已经写着编号（`（2.1）…` / `1.1 …` / `a) …`）：占位编号是残留的空列表项，
    // 别再叠一个编号上去（LM-C02 的（2.1）会是 `2. （2.1）…`，且把空占位从「空列表项」
    // 变成非空项，反而不被清理）。
    if (/^[（(]?\d+(?:\.\d+)*[)）.．、\s]/.test(qt) || /^[a-zA-Z][)）.．]/.test(qt)) continue;
    if (eff(q)) continue;
    if (paragraphOutlineLevel(styleInfo, q) !== undefined) continue;
    removed.add(i);
    let q2 = withNumPr(q, `<w:numPr><w:ilvl w:val="${n.ilvl}"/><w:numId w:val="${n.numId}"/></w:numPr>`);
    q2 = q2.replace(/<w:r\b[^>]*>(?:(?!<\/w:r>)[\s\S])*?<w:br w:type="textWrapping"\/>(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g, (run) => (/<w:t[\s>]/.test(run) ? run : ''));
    out[i + 1] = q2;
    moved += 1;
  }
  // 2) 同一 numId 相邻编号项之间的正文段 -> 续段（numId=0 保留 ilvl）
  const isItemLabel = (lab) => !!lab && !!lab.text && lab.text.trim() && !lab.textual && /[0-9]/.test(lab.text) && !/[\uE000-\uF8FF]/.test(lab.text);
  // 样式链带编号的编号项（术语条一 style 224 → ilvl 2）补成直写 numPr：pandoc 只认同一直写 level
  // 的列表，样式隐式 level 0 与直写 level 2 混用时会被拆成「嵌套子列表」（术语 1 之后 2 变成子项）。
  {
    const preLabels = computeNumberingLabels({
      numbering: wordNumbering, styleMap: styleNumPr, basedOnMap, paragraphs: out,
    });
    for (let i = 0; i < out.length; i += 1) {
      if (removed.has(i) || inTable(i)) continue;
      if (!paragraphText(out[i]).trim()) continue;
      if (paragraphOutlineLevel(styleInfo, out[i]) !== undefined) continue;
      if (/<w:numPr>/.test(out[i])) continue;
      if (!isItemLabel(preLabels[i])) continue;
      const n = eff(out[i]);
      if (!n) continue;
      let p2 = withNumPr(out[i], `<w:numPr><w:ilvl w:val="${n.ilvl}"/><w:numId w:val="${n.numId}"/></w:numPr>`);
      p2 = p2.replace(/<w:r\b[^>]*>(?:(?!<\/w:r>)[\s\S])*?<w:br w:type="textWrapping"\/>(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g, (run) => (/<w:t[\s>]/.test(run) ? run : ''));
      out[i] = p2;
    }
  }
  const labels = computeNumberingLabels({
    numbering: wordNumbering, styleMap: styleNumPr, basedOnMap, paragraphs: out,
  });
  const items = [];
  for (let i = 0; i < out.length; i++) {
    if (removed.has(i) || inTable(i) || !isItemLabel(labels[i])) continue;
    const n = eff(out[i]);
    if (n) items.push({ i, numId: n.numId, ilvl: n.ilvl });
  }
  let continued = 0;
  let lastOut = xml;
  for (let k = 0; k + 1 < items.length; k += 1) {
    const cur = items[k];
    const next = items[k + 1];
    if (next.numId !== cur.numId) continue;
    for (let j = cur.i + 1; j < next.i; j += 1) {
      if (removed.has(j) || inTable(j)) break;
      const p = out[j];
      if (!paragraphText(p).trim()) continue;
      if (paragraphOutlineLevel(styleInfo, p) !== undefined) break;
      if (eff(p)) continue;
      out[j] = withNumPr(p, `<w:numPr><w:ilvl w:val="${cur.ilvl}"/><w:numId w:val="0"/></w:numPr>`);
      continued += 1;
    }
  }
  if (!moved && !continued) return { xml, stats: { moved, continued } };
  // 用原始位置重拼（只改段落片段，段落之间的书签/表格等原样保留）
  let result = '';
  let cursor = 0;
  for (let i = 0; i < spans.length; i += 1) {
    result += xml.slice(cursor, spans[i].start);
    if (!removed.has(i)) result += out[i];
    cursor = spans[i].end;
  }
  result += xml.slice(cursor);
  lastOut = result;
  return { xml: lastOut, stats: { moved, continued } };
}


// Word 自动编号标签复算（numbering.xml）：标题/题注/注/列项在 Word 里显示的编号不是
// 正文文字（表1、图1、注1：、附录A、——、5.1…）。pandoc 不读这些模板，带 numPr 的段落
// 一律变成普通列表（表题变成有序列表 1. 标题、注变成 1. 注文、附录变成连续数字章节）。
// 有字面前缀的编号（表/图/注/附录/——/Symbol 项目符号）把标签写进段落文字并取消
// 自动编号；纯数字的标题编号交给 normalize.lua 按层级复算（它按 Markdown 层级）。
const numberingXml = (parts.get('word/numbering.xml') || Buffer.from('')).toString('utf8');
const wordNumbering = parseNumbering(numberingXml);
const styleNumPr = parseStyleNumPr(styles);
const basedOnMap = new Map();
for (const st of styleInfo.values()) if (st.basedOn) basedOnMap.set(st.id, st.basedOn);
doc = normalizeCellListLevels(doc);
{
  const restored = restoreListContinuations(doc);
  doc = restored.xml;
  stats.listMoved = restored.stats.moved;
  stats.listContinued = restored.stats.continued;
}
// 自动目录（TOC 域缓存）整段丢弃：TOC1…TOC9 样式条目，以及紧挨条目前的「目录」标题。
// 文档正文由 Markdown 重新生成时目录无意义，留着只会把 _Toc 书签链和目录文字混进正文。
const paraMatches = [...doc.matchAll(/<w:p(?: [^>]*)?>[\s\S]*?<\/w:p>/g)];
const tocEntryIndexes = new Set();
paraMatches.forEach((m, i) => {
  const p = m[0];
  const ps = (p.match(/<w:pStyle w:val="([^"]+)"/) || [])[1];
  if (isTocStyle(styleInfo, ps)) tocEntryIndexes.add(i);
});
const tocTitleIndexes = new Set();
if (tocEntryIndexes.size) {
  // 「目录」标题常是 TOC Heading 样式（styleId TOC），也可能是普通居中段落。
  // 只认紧贴第一条目录项之前的那个短段落，避免误删正文里出现的「目录」二字。
  const firstEntry = Math.min(...tocEntryIndexes);
  for (let i = firstEntry - 1; i >= 0 && i >= firstEntry - 2; i--) {
    const t = paragraphText(paraMatches[i][0]).trim();
    if (!t) continue;
    if (/^(?:目\s*录|目\s*次|contents|table of contents)(?:\s*contents)?$|^(?:目录|目次)\s*(?:contents|table of contents)$/i.test(t)) tocTitleIndexes.add(i);
    break;
  }
}
const tocDropIndexes = new Set([...tocEntryIndexes, ...tocTitleIndexes]);
let paraIndex = -1;

const paraXmlList = [...doc.matchAll(/<w:p(?: [^>]*)?>[\s\S]*?<\/w:p>/g)].map((m) => m[0]);
const wordLabels = computeNumberingLabels({
  numbering: wordNumbering,
  styleMap: styleNumPr,
  basedOnMap,
  paragraphs: paraXmlList,
});
const labelByPara = new Map();
// Symbol 字体项目符号（fmt=none + 私有区字符）：pandoc 会把它当普通列表数字，
// 改写 numPr 的 ilvl 到同一 abstractNum 的 bullet 级，交给 Markdown 的 `- ` 列表。
const bulletIlvlByPara = new Map();
function symbolBulletTarget(p) {
  const pPr = (p.match(/<w:pPr>[\s\S]*?<\/w:pPr>/) || [''])[0];
  const np = pPr.match(/<w:numPr>[\s\S]*?<\/w:numPr>/);
  let numId = np ? (np[0].match(/<w:numId w:val="(\d+)"/) || [])[1] : undefined;
  let ilvl = np ? (np[0].match(/<w:ilvl w:val="(\d+)"/) || [])[1] : undefined;
  if (numId === undefined || ilvl === undefined) {
    const st = resolveStyleNumPr(styleNumPr, basedOnMap, (p.match(/<w:pStyle w:val="([^"]+)"/) || [])[1]);
    if (numId === undefined) numId = st.numId;
    if (ilvl === undefined) ilvl = st.ilvl;
  }
  if (numId === undefined || ilvl === undefined || numId === '0') return null;
  const num = wordNumbering.nums.get(String(numId));
  const lvls = num && wordNumbering.abstracts.get(num.absId);
  if (!lvls) return null;
  const def = lvls[Number(ilvl)];
  if (!def || def.fmt !== 'none' || !/[\uE000-\uF8FF]/.test(def.text || '')) return null;
  for (let k = 0; k < 9; k++) if (lvls[k] && lvls[k].fmt === 'bullet') return { numId, ilvl: String(k) };
  return null;
}
const headingLabelBaked = new Set();
paraXmlList.forEach((p, i) => {
  if (wordLabels[i] && wordLabels[i].textual && wordLabels[i].text) { labelByPara.set(p, wordLabels[i].text); return; }
  const bt = symbolBulletTarget(p);
  if (bt) { bulletIlvlByPara.set(p, bt); return; }
  // 标题的 Word 自动编号（5.1 / 附录A / A.1 …）：写进标题文字并按 literal 输出，
  // 不再让 normalize.lua 按 Markdown 层级重算（重算会和 Word 的计数规则错位：
  // 前言/引言不计号、附录按字母分段、手工取消编号的段落不推进计数器）。
  const lv = paragraphOutlineLevel(styleInfo, p);
  if (lv !== undefined && wordLabels[i] && wordLabels[i].text && wordLabels[i].text.trim()) {
    const txt = paragraphText(p).trim();
    if (txt && !/^\d/.test(txt) && !/^附录\s*[A-Za-z]/.test(txt)) {
      labelByPara.set(p, wordLabels[i].text);
      headingLabelBaked.add(p);
    }
  }
});
const xmlEsc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function bakeLabel(p, label) {
  let out = p;
  // 取消自动编号（样式链上的 + 段落直写的都换掉）：numId=0 即「取消编号」。
  const cancel = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr>';
  const pPrNow = out.match(/<w:pPr>[\s\S]*?<\/w:pPr>/);
  if (pPrNow) {
    let pr = pPrNow[0].replace(/<w:numPr>[\s\S]*?<\/w:numPr>/, '');
    pr = pr.replace('<w:pPr>', '<w:pPr>' + cancel);
    out = out.replace(pPrNow[0], pr);
  } else {
    out = out.replace(/(<w:p\b[^>]*>)/, '$1<w:pPr>' + cancel + '</w:pPr>');
  }
  // 标签插到段落文字最前面（pPr 之后、第一个 run 之前）；模板带分隔空白时保留一个空格。
  const text = label.replace(/\s+$/, '');
  const trail = /\s$/.test(label) ? ' ' : '';
  const ins = '<w:r><w:t xml:space="preserve">' + xmlEsc(text + trail) + '</w:t></w:r>';
  const pPrAfter = out.match(/<w:pPr>[\s\S]*?<\/w:pPr>/);
  if (pPrAfter) return out.replace(pPrAfter[0], pPrAfter[0] + ins);
  return out.replace(/(<w:p\b[^>]*>)/, '$1' + ins);
}
// 表格单元格里的 Word 列表：Word 用 ilvl 表达层级，但有些文档（PRD 修改版）
// 单元格里的各级列表共用 ilvl=0、靠左缩进区分层级。pandoc 只看 ilvl，结果
// 有序/无序和嵌套关系全平掉。按「同一单元格内左缩进排序」重写 ilvl，让
// pandoc 输出正确的嵌套 <ol>/<ul>。
function normalizeCellListLevels(xml) {
  const cellSpans = [];
  const stack = [];
  for (const m of xml.matchAll(/<w:tc\b[^>]*>|<\/w:tc>/g)) {
    if (m[0][1] !== '/') stack.push(m.index + m[0].length);
    else { const a = stack.pop(); if (a !== undefined) cellSpans.push([a, m.index]); }
  }
  if (!cellSpans.length) return xml;
  const infos = [];
  for (const m of xml.matchAll(/<w:p\b(?: [^>]*)?>[\s\S]*?<\/w:p>/g)) {
    const start = m.index, end = start + m[0].length;
    let cell = null;
    for (const [a, b] of cellSpans) {
      if (a <= start && end <= b && (!cell || b - a < cell[1] - cell[0])) cell = [a, b];
    }
    if (!cell) continue;
    const p = m[0];
    const pPr = (p.match(/<w:pPr>[\s\S]*?<\/w:pPr>/) || [''])[0];
    if (!pPr) continue;
    const directNp = pPr.match(/<w:numPr>[\s\S]*?<\/w:numPr>/);
    let numId, ilvl;
    if (directNp) {
      numId = (directNp[0].match(/<w:numId w:val="(\d+)"/) || [])[1];
      ilvl = (directNp[0].match(/<w:ilvl w:val="(\d+)"/) || [])[1];
    }
    const sid = (p.match(/<w:pStyle w:val="([^"]+)"/) || [])[1];
    if (numId === undefined || ilvl === undefined) {
      const sn = resolveStyleNumPr(styleNumPr, basedOnMap, sid);
      if (numId === undefined) numId = sn.numId;
      if (ilvl === undefined) ilvl = sn.ilvl;
    }
    if (numId === undefined || numId === '0') continue;
    const num = wordNumbering.nums.get(String(numId));
    const lvls = num && wordNumbering.abstracts.get(num.absId);
    if (!lvls) continue;
    const lvlIdx = ilvl === undefined ? 0 : Number(ilvl);
    const def = lvls[lvlIdx] || lvls[0] || {};
    const directInd = pPr.match(/<w:ind\b[^>]*\/>/);
    let left = def.left || 0;
    if (directInd) {
      const dl = (directInd[0].match(/w:left="(-?\d+)"/) || [])[1];
      if (dl !== undefined) left = Number(dl);
    }
    infos.push({ cell: cell.join(':'), start, end, p, pPr, directNp, numId, ilvl: lvlIdx, left });
  }
  if (!infos.length) return xml;
  const byCell = new Map();
  for (const info of infos) {
    if (!byCell.has(info.cell)) byCell.set(info.cell, []);
    byCell.get(info.cell).push(info);
  }
  const reps = [];
  for (const list of byCell.values()) {
    const lefts = [...new Set(list.map((x) => x.left))].sort((a, b) => a - b);
    if (lefts.length < 2) continue;
    for (const info of list) {
      const depth = lefts.indexOf(info.left);
      if (depth === info.ilvl) continue;
      let p2 = info.p;
      if (info.directNp) {
        let np = info.directNp[0];
        if (/<w:ilvl w:val="\d+"\/>/.test(np)) np = np.replace(/<w:ilvl w:val="\d+"\/>/, `<w:ilvl w:val="${depth}"/>`);
        else np = np.replace('<w:numPr>', `<w:numPr><w:ilvl w:val="${depth}"/>`);
        p2 = p2.replace(info.directNp[0], np);
      } else {
        p2 = p2.replace(info.pPr, info.pPr.replace('<w:pPr>', `<w:pPr><w:numPr><w:ilvl w:val="${depth}"/><w:numId w:val="${info.numId}"/></w:numPr>`));
      }
      reps.push([info.start, info.end, p2]);
    }
  }
  if (!reps.length) return xml;
  reps.sort((a, b) => b[0] - a[0]);
  let out = xml;
  for (const [a, b, r] of reps) out = out.slice(0, a) + r + out.slice(b);
  return out;
}
const SENTINEL = '@@PGBRK@@'; // 不能含 < > ，否则会写出非法 XML
let prevSoloBreak = false;
const patched = doc.replace(/<w:p(?: [^>]*)?>[\s\S]*?<\/w:p>/g, (p0) => {
  let p = p0;
  paraIndex++;
  if (tocDropIndexes.has(paraIndex)) {
    stats.tocRemoved++;
    return '';
  }
  // 字面前缀编号（表1/图1/注1：/附录A/——）写进段落文字；必须最先做，后面的标题升级
  // /列表处理都按「文字里已经带号」来判定。
  const baked = labelByPara.get(p);
  if (baked) {
    stats.labelsBaked++;
    if (headingLabelBaked.has(p)) stats.headingLabelsBaked++;
    p = bakeLabel(p, baked);
  } else if (bulletIlvlByPara.has(p)) {
    const bt = bulletIlvlByPara.get(p);
    const prM = p.match(/<w:pPr>[\s\S]*?<\/w:pPr>/);
    if (prM) {
      let pr = prM[0].replace(/<w:numPr>[\s\S]*?<\/w:numPr>/, '');
      pr = pr.replace('<w:pPr>', '<w:pPr><w:numPr><w:ilvl w:val="' + bt.ilvl + '"/><w:numId w:val="' + bt.numId + '"/></w:numPr>');
      p = p.replace(prM[0], pr);
      stats.labelsBaked++;
    }
  }
  // 0) 独占一段的分页符（Word 里的手动分页）换成哨兵段落，否则 pandoc 读回来时分页信息直接消失
  if (/<w:br w:type="page"\/>/.test(p)) {
    const solo = [...p.matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => m[1]).join('').trim();
    if (!solo) {
      // 连续两个分页符（Word 换节时常出现）合一：后一个紧贴前一个时直接丢掉，
      // 否则 Markdown 里会出现两行 `<!-- pagebreak -->`，导出回 Word 又多一页空白。
      if (prevSoloBreak) { stats.pageBreaksDropped++; return ''; }
      prevSoloBreak = true;
      stats.pageBreaksKept++;
      return `<w:p><w:r><w:t xml:space="preserve">${SENTINEL}</w:t></w:r></w:p>`;
    }
    prevSoloBreak = false;
  } else {
    // 只有真正的正文内容才打断「连续分页」；空段落 / 只含域结束标记的占位段不算。
    const text = [...p.matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => m[1]).join('').trim();
    if (text) prevSoloBreak = false;
  }

  const mPr = p.match(/<w:pPr>[\s\S]*?<\/w:pPr>/);
  if (!mPr) return p;
  let pr = mPr[0];
  const styled = (pr.match(/<w:pStyle w:val="([^"]+)"/) || [])[1];
  const lvlNum = paragraphOutlineLevel(styleInfo, p);
  if (lvlNum === undefined) {
    // 非标题段落：若带左侧缩进且不是 Word 列表项，去掉缩进，避免 pandoc 读成引用块。
    if (!activeNumbering(pr, p)) {
      const stripped = stripLeftIndent(pr);
      if (stripped !== pr) { stats.indentStripped++; return p.replace(mPr[0], stripped); }
    }
    return p;
  }
  // Word 文档标题（Title/Subtitle）有 outlineLvl 0，但它不是章节标题，别升级成 H1。
  if (isTitleStyle(styleInfo, styled)) return p;

  // 标题文本：`w:t` + `w:delText`。整段被修订删除的标题（带修订的长文档附录常见）
  // 只有 `w:delText`；只数 `w:t` 会把它们漏掉，导致「手打编号」误判、整篇自动章节号丢失。
  const txt = paragraphText(p).trim();
  // 空段落（只有 bookmark / 空样式占位，中文模板常见）不当标题，否则会冒出空 #。
  if (!txt) return p;
  stats.headingTexts.push(txt);
  if (paragraphHasAutoNumbering(styleInfo, p)) stats.autoNumbered++;

  const before = pr;
  pr = pr.replace(/<w:numPr>[\s\S]*?<\/w:numPr>/g, '');
  if (pr !== before) stats.numPrRemoved++;

  // 标题里的软换行（w:br textWrapping）在 Markdown 里会变成行尾反斜杠，把
  // setext 标题拆散；换成空格并入同一行。
  const soft = p.replace(/<w:r(?: [^>]*)?>(?:(?!<\/w:r>)[\s\S])*?<w:br w:type="textWrapping"\/>?(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g, '<w:r><w:t xml:space="preserve"> </w:t></w:r>');
  if (soft !== p) p = soft;
  // 标题段落里的分页符会让 pandoc 把整段当普通段落，标题层级直接丢失 —— 这里剥掉分页 run
  const noBreak = p.replace(/<w:r(?: [^>]*)?>(?:(?!<\/w:r>)[\s\S])*?<w:br w:type="page"\/?>(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g, '');
  if (noBreak !== p) { stats.pageBreaksRemoved++; p = noBreak; }

  // 段落样式名本身是 heading N 时，也可能被 numPr 的 ilvl 拉深一层
  // （如 heading 1 样式 + numPr ilvl=1，Word 里显示为二级）。
  // 目标样式按有效层级取，不能因为没有「promote」就跳过 pStyle 改写。
  const wantId = headingId[lvlNum];
  if (wantId && styled !== wantId) {
    // 换成真正的 heading 样式：同时把旧自定义样式继承来的编号/缩进甩掉。
    if (/<w:pStyle w:val="[^"]+"\s*\/>/.test(pr)) {
      pr = pr.replace(/<w:pStyle w:val="[^"]+"\s*\/>/, `<w:pStyle w:val="${wantId}"/>`);
    } else {
      pr = pr.replace(/^<w:pPr>/, `<w:pPr><w:pStyle w:val="${wantId}"/>`);
    }
    stats.promoted++;
  } else if (!wantId && !stats.missingStyles.includes(lvlNum)) {
    stats.missingStyles.push(lvlNum);
  }
  // 标题段落上的左侧缩进同样去掉（改完样式后 numPr 已剥掉，剩余缩进会被 pandoc 当引用）。
  const noIndent = stripLeftIndent(pr);
  if (noIndent !== pr) { pr = noIndent; stats.indentStripped++; }
  return p.replace(mPr[0], pr);
});

const out = new Map(parts);
out.set('word/document.xml', Buffer.from(patched, 'utf8'));
fs.writeFileSync(dst, writeZip([...out].map(([name, data]) => ({ name, data }))));

const total = stats.headingTexts.length;
const literal = stats.headingTexts.filter((t) => /^\d/.test(t)).length;
// 手打阿拉伯数字编号（`1 引言` / `1. 引言` / `5.2. 需求详述` / `5.2.1 xxx`）。
// 中文序号（`一、`）不算：Word 里是手打序号、下面还有不带编号的标题时，
// 补编号会把 `一、` 变成 `1 一、`，所以这类文档保持 literal 不叠加。
const arabicManual = stats.headingTexts.filter((t) => /^\d+(?:\.\d+)*[.、]?(?:\s|[^\x00-\x7f])/.test(t) || /^\d+(?:\.\d+)+/.test(t)).length;
// 混合型（绝大多数标题已手打阿拉伯编号，个别标题在 Word 里靠自动编号）：
// 按层级补号能补上缺的那一两处（Word 里在 5.1 但文本没写号），
// 不按层级补会在 lint 报「5.2 的上层标题缺失」。
const mixedAuto = total > 0 && arabicManual / total >= 0.8;
// 文档里到底有没有 Word 自动编号（段落直写或继承自样式）：一个都没有时（纯手写标题），
// Markdown 里绝不能凭空补出 `0.1 / 0.2` 章节号；有自动编号的文档才由 normalize.lua 按层级复刻。
const autoNumbered = stats.autoNumbered;
const numbering = stats.headingLabelsBaked > 0 || autoNumbered === 0 ? 'literal' : total && literal / total >= 0.3 && !mixedAuto ? 'literal' : 'bake';
const heads = stats.headingTexts.slice(0, 3).map((t) => t.slice(0, 24));
stats.headingTexts = undefined;

console.log(
  JSON.stringify({
    src, dst,
    promoted: stats.promoted,
    numPrRemoved: stats.numPrRemoved,
    pageBreaksRemoved: stats.pageBreaksRemoved,
    pageBreaksKept: stats.pageBreaksKept,
    tocRemoved: stats.tocRemoved,
    indentStripped: stats.indentStripped,
    labelsBaked: stats.labelsBaked,
    headingLabelsBaked: stats.headingLabelsBaked,
    pageBreaksDropped: stats.pageBreaksDropped,
    listMoved: stats.listMoved,
    listContinued: stats.listContinued,
    sentinel: SENTINEL,
    headingCount: total,
    headingSamples: heads,
    numbering,
    autoNumbered,
    numberingHint: numbering === 'literal'
      ? (autoNumbered === 0
          ? '文档标题没有 Word 自动编号，不补章节号'
          : stats.headingLabelsBaked > 0
            ? '标题编号已按 Word 模板写进标题文本（含附录 A.1 等非数字编号），不再重算'
            : '标题文本里已经写死了数字，不再叠加自动编号')
      : '标题靠 Word 多级自动编号，转换时会把章节号写进 Markdown 标题文本',
    headingStyles: Object.entries(headingId).map(([l, id]) => `L${Number(l) + 1}=${id}`).join(','),
    missingStyles: stats.missingStyles,
    hint: stats.missingStyles.length ? '这些大纲级别在 styles.xml 里没有对应 heading 样式，标题层级会丢失；请在 Word 里套用标题样式后重转' : null,
  }),
);
