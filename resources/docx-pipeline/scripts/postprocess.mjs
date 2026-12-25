// scripts/postprocess.mjs
// docx -> md 的第 3 步：把 pandoc 的原始 Markdown 整理成可长期维护的正文。
// 所有改动只影响排版、不改文字；每一项都会记进输出的 notes，便于人工复核。
//
// 用法:
//   node postprocess.mjs --in build/step1.md --out 文档.mdtxt --assets assets \
//        --media build/media/media --docx 源.docx [--title T] [--version V] \
//        [--toc] [--no-todo]
// 默认不生成目录（Word 有导航窗格，md 里目录容易过期）；要目录加 --toc
import fs from 'node:fs';
import path from 'node:path';
import { readZip } from './lib/zip.mjs';
import { parseOutlineStyles, extractBookmarkHeadingMap } from './lib/docx-outline.mjs';
import { parseArgs, flagOn, strOpt, assertNoBare } from './lib/args.mjs';

const BS = String.fromCharCode(92);
const NL = String.fromCharCode(10);
const R = (s, f = '') => new RegExp(s, f);
const BOX = '[\\u2500-\\u257F\\u2580-\\u259F]';
const treeKey = (s) => s.replace(R('[' + BS + 's' + BS + BS + ']', 'g'), ''); // 去空白与转义反斜杠

const { opt, bare } = parseArgs(process.argv.slice(2), 'postprocess.mjs');
assertNoBare(bare, 'postprocess.mjs');
const IN = strOpt(opt, 'in', 'build/step1.md');
const OUT = strOpt(opt, 'out', null);
if (!OUT) { console.error('必须给 --out'); process.exit(2); }
const ASSETS = path.resolve(strOpt(opt, 'assets', 'assets'));
const MEDIA = strOpt(opt, 'media', '');
const DOCX = strOpt(opt, 'docx', null);
const META_TITLE = strOpt(opt, 'title', null);
const META_VERSION = strOpt(opt, 'version', null);
const WANT_TOC = flagOn(opt, 'toc');
const NO_TODO = flagOn(opt, 'no-todo');
// Markdown 里的图片链接必须相对输出文档所在目录，且用正斜杠；不能写死 assets/
const ASSET_LINK = path
  .relative(path.dirname(path.resolve(OUT)), ASSETS)
  .split(path.sep)
  .join('/') || '.';
const notes = [];

// ---------------------------------------------------------- 工具
function slug(text) {
  return text
    .toLowerCase()
    .replace(R('[^\\p{L}\\p{N}\\p{M}\\s_-]', 'gu'), '')
    .trim()
    .replace(R('\\s', 'g'), '-');
}
const plain = (s) => s.replace(R('<[^>]*>', 'g'), '').split('**').join('').split(BS).join('').replace(R('\\s+', 'g'), ' ').trim();

// ---------------------------------------------------------- 0. 分页哨兵 -> Markdown 分割线
// Word 里手动分页的位置，转换后变成 ---；反向发布时 --- 会被还原成分页符
function restorePageBreaks(text) {
  const n = (text.match(/@@PGBRK@@/g) || []).length;
  if (!n) return text;
  const out = text
    .split(NL)
    .map((l) => (l.trim() === '@@PGBRK@@' ? '<!-- pagebreak -->' : l.replace(/@@PGBRK@@/g, '')))
    .join(NL)
    .replace(R(NL + '{3,}', 'g'), NL + NL);
  notes.push(`分页符保留为 <!-- pagebreak -->（${n} 处）`);
  return out;
}

// ---------------------------------------------------------- 1. Word 字符样式
function unwrapWordStyles(text) {
  let t = text;
  t = t.replace(R('<span data-custom-style="(?:Strong|强调查用)">([\\s\\S]*?)</span>', 'g'), (_, inner) => {
    const s = inner.trim();
    return !s ? '' : R('^\\*\\*.*\\*\\*$').test(s) ? s : `**${s}**`;
  });
  t = t.replace(R('<span data-custom-style="(?:HTML Code|HTML)">([\\s\\S]*?)</span>', 'g'), (_, inner) => '`' + plain(inner) + '`');
  t = t.replace(R('<span data-custom-style="[^"]*">([\\s\\S]*?)</span>', 'g'), '$1');
  t = t.replace(R('<div data-custom-style="[^"]*">([\\s\\S]*?)</div>', 'g'), '$1');
  // 通用行内 span（Word 高亮/批注/样式残留，如 <span class="mark">）：只保留文字，
  // 否则会作为残留 HTML 被 lint 拦下，或在编辑器里显示成原样标签。
  t = t.replace(R('<span\\b[^>]*>([\\s\\S]*?)</span>', 'g'), '$1');
  t = t.replace(R('<span\\b[^>]*/>', 'g'), '');
  t = t.replace(R('<span id="[^"]*" class="anchor"></span>', 'g'), '');
  t = t.replace(R('\\*\\*\\*\\*', 'g'), '');
  if (t !== text) notes.push('Word 字符样式还原为 **粗体** / `代码`，并解包样式 Div');
  return t;
}

// ---------------------------------------------------------- 1b. CommonMark 粗体/斜体定界符修正
// Word 里粗体片段常以标点/汉字紧贴另一个粗体片段，pandoc 输出成
// `**A：**说明`、`**IPA Guard：**一款工具` 这类 CommonMark 不会渲染的形式
// （闭合 ** 前是标点、后紧跟非空白非标点 → right-flanking 失败，整对星号变字面量）。
// 修法只有两种，按片段形态选：
//   - 紧贴在另一个粗体/斜体片段之后（如 `**（**展示…**）**`）：拆成独立片段，
//     中间留空格让定界符满足 flanking —— `**（** 展示… **）**`；
//   - 后面还有正文（`**术语：**说明`）：把末尾标点挪到 ** 外面 —— `**术语**：说明`。
// 只处理「星号内部以标点结尾 / 以标点开头」的片段，正常粗体（`**粗体**文字`）不动。
function fixBoldFlanking(text) {
  let fixed = 0;
  // CommonMark 的标点定义是 Unicode P（标点）与 S（符号），`~` 属于 S：
  // `**4.**~~**4**~~` 里闭合 `**` 后面是 `~`（标点），定界符合法，保持原样，
  // 修订删除线的定界符由 fixStrikeDelimiters 处理。
  const PUNCT = /[\p{P}\p{S}]/u;
  const isPunct = (c) => PUNCT.test(c);
  // 星号内以标点开头/结尾、紧贴非空白非标点的粗体片段：CommonMark 定界符会判定失效。
  const fixLine = (line) => {
    if (!line.includes('**')) return line;
    // 保护行内代码
    const parts = line.split(/(`[^`]*`)/);
    const work = parts.map((seg) => {
      if (seg.startsWith('`')) return seg;
      let out = '';
      let i = 0;
      while (i < seg.length) {
        const open = seg.indexOf('**', i);
        if (open < 0) { out += seg.slice(i); break; }
        const close = seg.indexOf('**', open + 2);
        if (close < 0) { out += seg.slice(i); break; }
        const inner = seg.slice(open + 2, close);
        const before = open > 0 ? seg[open - 1] : '';
        const after = seg[close + 2] || '';
        out += seg.slice(i, open);
        if (!inner || inner.includes('**')) { out += seg.slice(open, close + 2); i = close + 2; continue; }
        const first = inner[0];
        const last = inner[inner.length - 1];
        const leftOk = !/\s/.test(first) && (!isPunct(first) || before === '' || /\s/.test(before) || isPunct(before));
        const rightOk = !/\s/.test(last) && (!isPunct(last) || after === '' || /\s/.test(after) || isPunct(after));
        if (leftOk && rightOk) { out += seg.slice(open, close + 2); i = close + 2; continue; }
        // 形态 A：起始 ** 后紧跟标点且前面不是空白/标点（如 `**（**展示…`）：前面补空格。
        if (!leftOk && before !== '' && !/\s/.test(before)) {
          fixed++;
          out += ' ' + seg.slice(open, close + 2);
          i = close + 2;
          continue;
        }
        // 形态 B：闭星号前是标点且后面紧跟正文（如 `**术语：**说明`）：把标点挪到 ** 外面。
        if (!rightOk && inner.length > 1 && isPunct(last) && after !== '' && !/\s/.test(after)) {
          fixed++;
          out += `**${inner.slice(0, -1)}**${last}`;
          i = close + 2;
          continue;
        }
        out += seg.slice(open, close + 2);
        i = close + 2;
      }
      return out;
    });
    const joined = work.join('');
    // 形态 C：`***术语：**正文*`（斜体里套以标点收尾的粗体，Word 的「斜体+粗体」组合）：
    // 三连星号 + 粗体以标点结尾 + 正文紧跟，CommonMark 不认。改成 `*__术语__：正文*`。
    return joined.replace(R('\\*\\*\\*([^*\\n]+?)([：:，,。.；;！!？?、])\\*\\*(?!\\*)([^*\\n]+?)\\*', 'g'), (m0, term, punct, rest) => {
      if (rest.endsWith(BS)) return m0;
      fixed++;
      return `*__${term}__${punct}${rest}*`;
    });
  };
  const out = text.split(NL).map((line) => {
    if (/^\s*\|/.test(line)) {
      // 表格行：逐单元格处理（避免把定界符空格带进单元格前后）
      return line.split('|').map((cell) => fixLine(cell)).join('|');
    }
    return fixLine(line);
  }).join(NL);
  if (fixed) notes.push(`CommonMark 粗体定界符修正 ${fixed} 处（标点移出 ** 或在相邻片段间补空格，避免导出后星号变字面量）`);
  return out;
}

// ---------------------------------------------------------- 2. HTML 表格 -> GFM / 代码块
// 单元格里的 `<del>` / `<strong>` 是修订删除线 / 粗体：pandoc 对复杂表格给的是 HTML，
// 直接 `<[^>]+>` 全剥掉会静默丢格式（「表格里划掉的内容没识别出来」就是这个）。
// 先把它们换成 Markdown 标记，再处理分段与残余标签。
function wrapInline(marker, inner) {
  const text = inlineMarkup(inner).replace(R('<[^>]+>', 'g'), '').replace(R('\\s+', 'g'), ' ').trim();
  return text ? marker + text + marker : '';
}
function inlineMarkup(html) {
  return html
    .replace(R('<del\\b[^>]*>([\\s\\S]*?)<\\/del>', 'gi'), (_, inner) => wrapInline('~~', inner))
    .replace(R('<s\\b[^>]*>([\\s\\S]*?)<\\/s>', 'gi'), (_, inner) => wrapInline('~~', inner))
    .replace(R('<(?:strong|b)\\b[^>]*>([\\s\\S]*?)<\\/(?:strong|b)>', 'gi'), (_, inner) => wrapInline('**', inner))
    .replace(R('<(?:em|i)\\b[^>]*>([\\s\\S]*?)<\\/(?:em|i)>', 'gi'), (_, inner) => wrapInline('*', inner));
}
function cellToText(html) {
  // 单元格里的字面星号（脱敏 `欧**风`、`+86 *******111`）必须转义，否则被当成粗体定界符：
  // 转换前先转义（此时还没有 Markdown 的 `**` 标记），`<strong>` 之类的标签不受影响。
  // 单元格里的列表要用文字标记保留层级：GFM 单元格只能是行内内容，放不进真正的
  // <ol>/<ul>；把 Word 的列表展开成 `1. ` / `- ` 行、子级缩进两个不换行空格
  // （与 <br> 一起在编辑器/导出里都能看出来），有序/无序与嵌套才不会全塌成 `- `。
  const src = inlineMarkup(html.replace(/\*/g, BS + '*'));
  const lines = [];
  const stack = []; // { type: 'ul' | 'ol', counter }
  let cur = '';
  let started = false;
  const indent = () => '\u00A0\u00A0'.repeat(Math.max(0, stack.length - 1));
  const flush = () => {
    if (!started) return;
    const line = cur.replace(/^[ \t]+|[ \t]+$/g, '');
    if (line.trim()) lines.push(line);
    cur = '';
    started = false;
  };
  const decode = (t) =>
    t
      .replace(/&lt;/g, BS + '<').replace(/&gt;/g, BS + '>')
      .replace(/&quot;/g, '"').replace(/&nbsp;/g, '\u00A0').replace(/&amp;/g, '&')
      .replace(/[ \t\r\n]+/g, ' ');
  const append = (t) => {
    const text = decode(t);
    if (!text.trim() && !started) return;
    cur += text;
    started = true;
  };
  const re = /<[^>]+>|\r?\n/g;
  let last = 0;
  const handleTag = (tag) => {
    const m = tag.match(/^<\s*(\/?)\s*([a-zA-Z][\w-]*)/);
    if (!m) return;
    const closing = m[1] === '/';
    const name = m[2].toLowerCase();
    if (name === 'br') { flush(); return; }
    if (name === 'ul' || name === 'ol') {
      if (!closing) {
        flush();
        const startAttr = name === 'ol' ? Number((tag.match(/\bstart\s*=\s*"?(\d+)/i) || [])[1] || 1) : 1;
        stack.push({ type: name, counter: startAttr - 1 });
      } else {
        flush();
        stack.pop();
      }
      return;
    }
    if (name === 'li') {
      flush();
      if (!closing) {
        const top = stack[stack.length - 1];
        let marker = '- ';
        if (top && top.type === 'ol') { top.counter++; marker = top.counter + '. '; }
        cur = indent() + marker;
      }
      return;
    }
    if (name === 'p' || name === 'div' || name === 'td' || name === 'th' || name === 'tr' || name === 'table') {
      if (name === 'p') flush();
      return;
    }
  };
  for (const m of src.matchAll(re)) {
    if (m.index > last) {
      const text = src.slice(last, m.index);
      if (text.includes('\n') || text.includes('\r')) {
        // 摊平后的嵌套表格行是直接文本（没有 <p>）：换行就是行分隔。
        for (const part of text.split(/\r?\n/)) {
          if (part) append(part);
          flush();
        }
      } else append(text);
    }
    if (m[0].startsWith('<')) handleTag(m[0]);
    else flush(); // 文本里的换行即行分隔
    last = m.index + m[0].length;
  }
  if (last < src.length) append(src.slice(last));
  flush();
  return lines.join(NL);
}

/**
 * 单元格里的嵌套表格：GFM 表格不支持嵌套，把内层表格摊成 `字段：值；…` 文本行，
 * 行与行之间用 `<br>`（编辑器与导出都支持单元格内换行）。
 * 从最内层开始剥离，避免嵌套破坏外层表格的配对。
 */
function flattenNestedTables(html) {
  let out = html;
  const tagRe = /<table\b[^>]*>|<\/table\s*>/gi;
  for (let guard = 0; guard < 200; guard++) {
    // 找到最内层表格：第一个 `</table>` 之前最近的那个 `<table>`。
    let lastOpen = -1, lastOpenEnd = -1, closeAt = -1;
    for (const t of out.matchAll(tagRe)) {
      if (t[0][1] === '/') { closeAt = t.index; break; }
      lastOpen = t.index; lastOpenEnd = t.index + t[0].length;
    }
    if (closeAt < 0 || lastOpen < 0) break;
    // 若这个 </table> 属于最外层（前面没有嵌套层），且文档里只有一个表格，就停。
    const before = out.slice(0, lastOpen);
    if (!/<table\b/i.test(before)) break; // 最内层就是最外层，没有嵌套
    // 确认 lastOpen 确实是嵌套层：它前面还有未闭合的 <table>
    const opensBefore = (before.match(/<table\b/gi) || []).length;
    const closesBefore = (before.match(/<\/table\s*>/gi) || []).length;
    if (opensBefore <= closesBefore) break;
    const inner = out.slice(lastOpen, closeAt + '</table>'.length);
    const rows = parseRows(inner).filter((r) => r.some((c) => c !== ''));
    // 内层表格文本是纯文字：去掉 cellToText 加的 `**` / `*` 标记，避免外层再处理时星号叠加。
    const stripMd = (s) => s.replace(/[*`]/g, '');
    const flat = rows
      .map((r) => r.filter((c, i, arr) => c !== '' || i < arr.length - 1).map(stripMd).join(' | '))
      .join(NL)
      .split(NL).map((l) => l.trim()).filter(Boolean).join(NL);
    out = out.slice(0, lastOpen) + flat + out.slice(closeAt + '</table>'.length);
  }
  return out;
}

function parseRows(block) {
  // 把 rowspan / colspan 摊平成矩形网格：Word 合并单元格时 pandoc 会让后续
  // 行的单元格少几个，直接按行 pad 会把后面的内容整体左移（列错位）。
  const grid = [];
  const occupied = new Set();
  const trs = [...block.matchAll(R('<tr[^>]*>([\\s\\S]*?)</tr>', 'g'))];
  trs.forEach((tr, r) => {
    grid[r] = grid[r] || [];
    let c = 0;
    for (const td of tr[1].matchAll(R('<(t[hd])([^>]*)>([\\s\\S]*?)</\\1>', 'g'))) {
      while (occupied.has(`${r}:${c}`)) c++;
      const colspan = Math.max(1, +((td[2].match(/colspan="(\d+)"/) || [])[1] || 1));
      const rowspan = Math.max(1, +((td[2].match(/rowspan="(\d+)"/) || [])[1] || 1));
      const text = cellToText(td[3]);
      for (let dr = 0; dr < rowspan; dr++) {
        grid[r + dr] = grid[r + dr] || [];
        for (let dc = 0; dc < colspan; dc++) {
          occupied.add(`${r + dr}:${c + dc}`);
          // 横向合并（colspan）只在第一列保留文字；纵向合并（rowspan）在每行重复
          // 该值，否则 GFM 里续行第一列是空白，看起来像内容缺失。
          grid[r + dr][c + dc] = dc === 0 ? text : '';
        }
      }
      c += colspan;
    }
  });
  const width = Math.max(0, ...grid.map((row) => row.length));
  for (const row of grid) for (let c = 0; c < width; c++) if (row[c] === undefined) row[c] = '';
  return grid;
}
function collapseMerged(grid) {
  const [head, ...body] = grid;
  for (let j = 0; j < head.length - 1; j++) {
    if (head[j] !== '' || head[j + 1] === '') continue;
    if (body.every((r) => (r[j + 1] || '') === '')) {
      for (const r of body) r[j + 1] = r[j] || '';
      head.splice(j, 1);
      for (const r of body) r.splice(j, 1);
      notes.push('归并 Word 合并单元格造成的空表头列（表格首列：' + (head[0] || '').slice(0, 20) + '）');
      j--;
    }
  }
  return grid;
}
function toGfm(grid) {
  const w = Math.max(...grid.map((r) => r.length));
  const rows = grid.map((r) => { const c = r.slice(); while (c.length < w) c.push(''); return c; });
  const [head, ...body] = rows;
  const keep = [];
  for (let j = 0; j < w; j++) if (head[j] !== '' || body.some((r) => r[j] !== '')) keep.push(j);
  if (keep.length === 0) return '';
  if (keep.length !== w) notes.push('删除 HTML 表格中全空的列');
  const pick = (r) => keep.map((j) => (r[j] || '').split('|').join(BS + '|').split(NL).join('<br>'));
  return ['| ' + pick(head).join(' | ') + ' |', '|' + keep.map(() => '---').join('|') + '|', ...body.map((r) => '| ' + pick(r).join(' | ') + ' |')].join(NL);
}
function htmlTables(text) {
  const out = [];
  let rest = text;
  let changed = false;
  const OPEN = /<table\b[^>]*>/i;
  while (rest.length) {
    const m = OPEN.exec(rest);
    if (!m) { out.push(rest); break; }
    out.push(rest.slice(0, m.index));
    // 找配对的 </table>：嵌套表格必须按深度配对，非贪婪正则会在内层 </table> 处截断，
    // 留下 `</td></tr></table>` 之类残渣（PRD 表格里嵌表格就是这么坏掉的）。
    let depth = 1, pos = m.index + m[0].length, end = -1;
    const tagRe = /<table\b[^>]*>|<\/table\s*>/gi;
    tagRe.lastIndex = pos;
    for (let t; (t = tagRe.exec(rest)); ) {
      if (t[0][1] === '/') { depth--; if (depth === 0) { end = t.index + t[0].length; break; } }
      else depth++;
    }
    if (end < 0) { out.push(rest.slice(m.index)); break; }
    let block = rest.slice(m.index, end);
    rest = rest.slice(end);
    changed = true;
    if (/<table\b/i.test(block.slice(m[0].length, block.lastIndexOf('</table>')))) {
      block = flattenNestedTables(block);
    }
    const rows = parseRows(block);
    if (!rows.length) continue;
    if (rows.every((r) => r.every((c) => !c))) continue;
    if (rows.length === 1 && rows[0].length === 1) {
      const cell = (block.match(R('<t[hd][^>]*>([\\s\\S]*?)</t[hd]>')) || [])[1] || '';
      // 单格表格里如果刚摊平过嵌套表格（原文有多行、表头），不是「装代码的框」，
      // 走普通 GFM 表格，不要误转成代码块。
      const wasNested = /<table\b/i.test(block);
      if (!wasNested) {
        const lines = cell.split(R('<p[^>]*>')).map(cellToText).filter(Boolean);
        let depth = 0;
        const code = lines.map((l) => {
          const lead = R('^[}\\]]').test(l) ? 1 : 0;
          const ind = '  '.repeat(Math.max(0, depth - lead));
          depth = Math.max(0, depth + (l.match(/[([{]/g) || []).length - (l.match(/[)\]}]/g) || []).length);
          return ind + l;
        }).join(NL);
        const lang = lines[0] && R('^[{[]').test(lines[0]) ? 'json' : '';
        notes.push('单格表格（Word 用来装代码的框）改为围栏代码块');
        out.push('```' + lang + NL + code + NL + '```');
        continue;
      }
    }
    out.push(toGfm(collapseMerged(rows)));
  }
  return changed ? out.join('') : text;
}

// ---------------------------------------------------------- 2b. HTML 脚注 -> GFM 脚注
// pandoc 把「带批注/脚注的复杂表格」整块输出成 HTML 时，表格里的脚注引用变成
// `<a class="footnote-ref">`、文末脚注变成 `<section class="footnotes">`。
// GFM 脚注语法 `[^n]` 才能长期维护，这里把 HTML 脚注整块转回来。
function htmlFootnotes(text) {
  if (!text.includes('class="footnote-ref"') && !text.includes('class="footnotes')) return text;
  // 已有 GFM 脚注的最大编号（同一文档里两种脚注可能并存，如批注多在正文、表格里另有一份）
  let next = 1;
  for (const m of text.matchAll(/\[\^(\d+)\]/g)) next = Math.max(next, Number(m[1]) + 1);
  const defs = [];
  let out = text;
  for (;;) {
    const secRe = /<section\b[^>]*class="footnotes[^"]*"[^>]*>([\s\S]*?)<\/section>/i;
    const sec = secRe.exec(out);
    if (!sec) break;
    const before = out.slice(0, sec.index);
    const after = out.slice(sec.index + sec[0].length);
    // 本节定义的脚注：`<li id="fnK"><p>text<a class="footnote-back">↩︎</a></p></li>`
    const map = new Map();
    for (const li of sec[1].matchAll(/<li\b[^>]*id="fn(\d+)"[^>]*>([\s\S]*?)<\/li>/gi)) {
      let body = li[2]
        .replace(/<a\b[^>]*class="footnote-back"[^>]*>[\s\S]*?<\/a>/gi, '')
        .replace(/<p[^>]*>/gi, '')
        .replace(/<\/p>/gi, ' ')
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
        .replace(/\s+/g, ' ')
        .trim();
      const num = next++;
      map.set(li[1], num);
      defs.push(`[^${num}]: ${body}`);
    }
    // 本节之前、上一个脚注节之后的引用改写成 GFM 引用（属性顺序不固定：pandoc 有时
    // 把 href 写在 class 前面，所以先抓整个 <a ...> 再在属性串里分别找）。
    const fixedBefore = before.replace(
      /<a\b([^>]*)>([\s\S]*?)<\/a>/gi,
      (whole, attrs, inner) => {
        if (!/class="[^"]*footnote-ref/.test(attrs)) return whole;
        const k = (attrs.match(/href="#fn(\d+)"/) || [])[1];
        if (k && map.has(k)) return `[^${map.get(k)}]`;
        return inner.replace(/<[^>]+>/g, '');
      },
    );
    // 同一节里也可能有 fnrefN 引用（这是本节自己的引用，已改完）
    out = fixedBefore + after;
    if (!/<section\b[^>]*class="footnotes/i.test(out)) break;
  }
  // 兜底：残留的脚注引用/回链锚点（没有对应 section）
  out = out
    .replace(/<a\b[^>]*class="[^"]*footnote-back[^"]*"[^>]*>[\s\S]*?<\/a>/gi, '')
    .replace(/<a\b[^>]*class="[^"]*footnote-ref[^"]*"[^>]*>([\s\S]*?)<\/a>/gi, (_, inner) => inner.replace(/<[^>]+>/g, ''))
    .replace(/<section\b[^>]*class="footnotes[^"]*"[^>]*>[\s\S]*?<\/section>/gi, '');
  if (defs.length) {
    notes.push(`HTML 脚注（表格里的批注）转回 GFM 脚注 ${defs.length} 条`);
    out = out.replace(/\s+$/, '') + NL + NL + defs.join(NL + NL) + NL;
  }
  return out;
}

// ---------------------------------------------------------- 3. 管道表格：丢掉全空列
function dropEmptyPipeColumns(text) {
  const lines = text.split(NL);
  const isRow = (l) => /^\s*\|/.test(l);
  const isSep = (l) => /^\s*\|[\s:|-]+\|\s*$/.test(l);
  const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/);
  let dropped = 0, i = 0, fence = false;
  const out = [];
  while (i < lines.length) {
    if (/^```/.test(lines[i])) fence = !fence;
    if (!isRow(lines[i]) || fence) { out.push(lines[i]); i++; continue; }
    let j = i;
    while (j < lines.length && isRow(lines[j])) j++;
    let block = lines.slice(i, j);
    // pandoc 对没有表头的表格（例如整块都是 Word 修订删除的表格）会写出
    // 全空表头行；把第一条数据行提升为表头，避免渲染成一个空表头表格。
    if (block.length >= 3 && isSep(block[1]) && cells(block[0]).every((c) => !c.trim())) {
      block = [block[2], block[1], ...block.slice(3)];
    }
    const data = block.filter((l) => !isSep(l)).map(cells);
    const w = data.length ? Math.max(...data.map((r) => r.length)) : 0;
    const keep = [];
    for (let c = 0; c < w; c++) if (data.some((r) => (r[c] || '').trim() !== '')) keep.push(c);
    if (keep.length === 0) {
      dropped += w;
    } else if (keep.length === w) out.push(...block);
    else {
      dropped += w - keep.length;
      for (const l of block) out.push(isSep(l) ? '|' + keep.map(() => '---').join('|') + '|' : '| ' + keep.map((c) => (cells(l)[c] || '').trim()).join(' | ') + ' |');
    }
    i = j;
  }
  if (dropped) notes.push(`清理管道表格中的全空列/全空表 ${dropped} 个`);
  return out.join(NL);
}

// ---------------------------------------------------------- 4. 图片：重命名 + 图题
// 图片目标可能是 `assets/…` 里的裸路径、`<带 空格/括号 的路径>`（CommonMark 尖括号形式）
// 或按段百分号编码的路径（粘贴图片 / 上一轮导入写出的）。取文件名/扩展名之前先解码：
// 否则 `fig-04-1.png)` 之外的 `%20` 之类的编码会留在 `base` 里，查不到 plan、
// extname 也取错。
function imageTargetBase(src) {
  let s = String(src).trim();
  if (s.startsWith('<') && s.endsWith('>')) s = s.slice(1, -1);
  try { s = decodeURIComponent(s); } catch { /* 非法百分号序列保留原样 */ }
  return s.split(/[\\/]/).pop() || '';
}
function imagePlan(text) {
  const lines = text.split(NL);
  const plan = new Map();
  let chapter = 0, idx = 0, seen = 0, heading = '';
  lines.forEach((l, i) => {
    const h = l.match(R('^#{1,6} (\\d+)(?:\\.\\d+)* (.+)$'));
    if (h) {
      const c = Number(h[1]);
      if (c !== chapter) { chapter = c; idx = 0; } // 只在换章时重置序号
      // 标题本身可能带图（`## 标题：![](路径)`）——当图题用前必须把图片语法剥掉，
      // 否则 alt 里又嵌了一层 `![](…)`，输出变成 `![图0-1 标题：![](…)](…)`。
      heading = h[2].split('**').join('').replace(R('!\\[[^\\]]*\\]\\([^)]*\\)', 'g'), '').trim();
    }
    // 一行可能有 0 张或多张图（正文内联图片很常见）
    for (const m of l.matchAll(R('!\\[[^\\]]*\\]\\(([^)]+)\\)', 'g'))) {
      seen++;
      idx++;
      const existing = ((m[0].match(R('^!\\[([^\\]]*)\\]')) || [])[1] || '').trim();
      // 图题优先级：Word 自带的图片标题 > 上文最近的整行加粗句 > 所属标题
      let alt = existing;
      if (!alt) {
        for (let k = i - 1; k >= 0 && i - k <= 6; k--) {
          const p = lines[k].trim();
          if (!p || p.startsWith('|') || p.startsWith('#') || p.startsWith('`')) continue;
          const c = p.match(R('^\\*\\*(.+?)\\*\\*[：:]?$'));
          if (c) { alt = c[1]; break; }
          if (p.length > 4) break;
        }
        if (!alt) alt = heading;
      }
      const base = imageTargetBase(m[1]);
      const ext = (path.extname(base) || '.png').toLowerCase();
      const label = `图${chapter || 0}-${idx}`;
      plan.set(base, { name: `fig-${String(chapter || 0).padStart(2, '0')}-${idx}${ext}`, alt: alt ? `${label} ${alt}` : label });
    }
  });
  return { plan, count: seen };
}
function rewriteImages(text) {
  const { plan, count } = imagePlan(text);
  if (!count) return text;
  if (!fs.existsSync(ASSETS)) fs.mkdirSync(ASSETS, { recursive: true });
  const names = new Set();
  let copied = 0;
  for (const p of plan.values()) {
    if (names.has(p.name)) throw new Error('图片重名：' + p.name + '（请检查 --media 目录）');
    names.add(p.name);
  }
  // 目标路径含空格/中文时，CommonMark 的 `![alt](path)` 里裸空格会把整条图片语法判成普通
  // 文字（marked / markdown-it / pandoc 都这样）：编辑器里就渲染不出图，只剩原文
  // `![图4-1 总体架构](assets/某项目 目录/fig-04-1.png)`。按段做百分号编码
  // （`assets/某项目%20目录/fig-04-1.png`），`assets/` 和文件名没有空格不受影响；
  // 与 `assets.ts` 的 `toMarkdownRelativePath` 同一口径（粘贴图片时已是这样编码的）。
  const encodeLink = (link) => link.split('/').map((seg) => encodeURIComponent(seg)).join('/');
  const out = text.replace(R('!\\[[^\\]]*\\]\\(([^)]+)\\)', 'g'), (m, src) => {
    const base = imageTargetBase(src);
    const p = plan.get(base);
    if (!p) return m;
    const from = MEDIA ? path.join(MEDIA, base) : null;
    if (from && fs.existsSync(from)) { fs.copyFileSync(from, path.join(ASSETS, p.name)); copied++; }
    return `![${p.alt}](${encodeLink(`${ASSET_LINK}/${p.name}`)})`;
  });
  notes.push(`图片重命名为 ${ASSET_LINK}/fig-<章>-<序> 并补图题（${count} 张，${copied} 张已复制到 ${ASSETS}${/[\\s\\u4e00-\\uffff]/.test(ASSET_LINK) ? '；链接路径已做百分号编码（目录名含空格/中文，否则 Markdown 不认成图片）' : ''}）`);
  return out;
}

// ---------------------------------------------------------- 5. 标题 / 列表
function cleanHeadings(text) {
  return text
    .replace(R('^#{1,6}[ \t]*$', 'gm'), '')
    .replace(R('^(#{1,6}) (.+?)[ \t]*$', 'gm'), (_, h, t) => h + ' ' + t.split('**').join('').trim())
    // `1. 引言` / `5.2. 需求详述` / `5.3.1约束条件` 都归一成 `编号 标题`（编号与标题间留一个空格）。
    // 旧写法只吃 `1.1` 不吃尾缀点，结果把 `1. 引言` 切成 `1 . 引言`，编号体检认不出来了。
    .replace(R('^(#{1,6}) (\\d+(?:\\.\\d+)*)\\.?[ \\t]*(.+)$', 'gm'), (_, h, n, t) => h + ' ' + n + ' ' + t);
}
/**
 * pandoc GFM 的空注释 `<!-- -->` 是相邻有序列表之间或编号跳号处补的分隔哨兵，
 * 源 Word 里没有。能安全去掉就去掉；同时把紧跟在顶层 `1.` 条目里、未缩进的
 * `1) 2) 3)` 子序号缩进成该条目的嵌套列表（否则编辑器/GFM 把它们当新的顶层
 * 列表，子序号看不出层级、还会残留哨兵）。
 *
 * 保留哨兵的唯一情形：前后都是同一种定界符的顶层有序列表项（`10.` 下一项是
 * `1.`，或 `1.` 下一项是 `11.`）。CommonMark 里同一列表的编号不能重新起算，
 * 删掉哨兵会把两个独立列表并成一个（变成 10, 11, 12…）；此时注释是必需的。
 */
function nestParenSublists(text) {
  let removed = 0, nested = 0, kept = 0;
  const isComment = (l) => l.trim() === '<!-- -->';
  const lines = text.split(NL);
  const isDot = (l) => /^\d+\.[ \t]+\S/.test(l);
  const isParen = (l) => /^\d+\)\s+\S/.test(l);
  const isListLine = (l) => /^(?:\d+[.)]|[-*+])\s+\S/.test(l);
  const marker = (l) => {
    const m = l.match(/^(\d+)([.)])|^([-*+])/);
    return m ? m[2] || m[3] : '';
  };
  // 顶层条目块到下一个顶层条目 / 标题 / 表格 / 代码围栏 / 整行加粗小标题为止
  const stopsBlock = (l) =>
    /^#{1,6}\s/.test(l) || /^\s*\|/.test(l) || /^<\/?[A-Za-z]/.test(l) || /^\s*```/.test(l) ||
    /^\*\*[^*\n]+\*\*[：:]?$/.test(l.trim());
  const out = [];
  let i = 0;
  // `2. **粗体小标题**` 在 Word 里常是「编号段落 + 整段加粗」的伪标题（章节号已
  // 手打，5.5 类），后面若跟 1) 2) 子序号，它应是列表父项而不是被拆成普通段落。
  // 但 `1. **加载数据时进行输出数据编码（防御 XSS 攻击）**` 这类
  // 是真列表项：它自己后面紧跟 1) 2) 子序号。所以这里不跳过 —— 父项保留为
  // 列表项，后面的 1) 2) 缩进套在它下面；伪标题的粗体文本仍保留 `**…**`，
  // Markdown 里是有序列表项（语义两项都在）。
  const isPseudoHeadingItem = () => false;
  const endsWithColon = (l) => /[：:]\s*$/.test(l.trim());
  while (i < lines.length) {
    const line = lines[i];
    if (!isDot(line) || isPseudoHeadingItem(line)) { out.push(line); i++; continue; }
    let j = i + 1;
    while (j < lines.length && !isDot(lines[j]) && !stopsBlock(lines[j])) j++;
    const block = lines.slice(i + 1, j);
    // 第一个子序号之前有以冒号结尾的引导语（「各服务修改位置参考：」）时，
    // 后面的 1) 2) 是引导语自己的新列表，不是本条目的子序号，不缩进套层。
    // 只看第一个 1) 之前：子序号说明文字本身常以冒号结尾（「对所有输出进行
    // HTML 实体编码：」），那是子项内容的一部分，不能当引导语。
    const firstParen = block.findIndex((b) => isParen(b));
    const leadIn = block.slice(0, firstParen < 0 ? block.length : firstParen).some((b) => !isComment(b) && b.trim() && endsWithColon(b));
    if (!leadIn && block.some((b) => !isComment(b) && isParen(b))) {
      out.push(line);
      for (const b of block) {
        if (isComment(b)) { removed++; continue; }
        out.push(b.trim() ? '    ' + b : b);
      }
      nested++;
    } else {
      // 不是子序号块：原样带过去（含注释哨兵，交给下面第二遍判定去留）。
      out.push(line, ...block);
    }
    i = j;
  }
  // 剩余哨兵只删安全的（前后不是同定界符的顶层列表项）；同定界符重新起算的保留，
  // 否则 CommonMark 会把两个独立列表并成一个（10. 后的 1. 变成 11.）。
  const final = [];
  for (let k = 0; k < out.length; k++) {
    if (!isComment(out[k])) { final.push(out[k]); continue; }
    let a = k - 1; while (a >= 0 && !out[a].trim()) a--;
    let b = k + 1; while (b < out.length && !out[b].trim()) b++;
    const prev = a >= 0 ? out[a] : '';
    const next = b < out.length ? out[b] : '';
    if (!isListLine(prev) || !isListLine(next) || marker(prev) !== marker(next)) {
      removed++;
      continue;
    }
    kept++;
    final.push(out[k]);
  }
  if (removed) notes.push(`清除 pandoc 分隔哨兵注释 <!-- --> ${removed} 处`);
  if (nested) notes.push(`子序号列表 1) 2) 缩进为父条目的嵌套列表 ${nested} 处`);
  if (kept) notes.push(`保留必需的列表分隔注释 <!-- --> ${kept} 处（同定界符编号重新起算，删了会并成一个列表）`);
  return final.join(NL);
}
function fixLists(text) {
  const lines = text.split(NL);
  let bullets = 0;
  const mapped = lines.map((l) => {
    const m = l.match(R('^([\uE000-\uF8FF]+)[ \t]*'));
    if (m) { bullets++; return '- ' + l.slice(m[0].length); }
    // Word 里手工打出来的实心圆点（• / •.）也还原成 Markdown 列表项
    const b = l.match(R('^[ \t]*[•●▪◦]\.?[ \t]*(?=\\S)'));
    if (b) { bullets++; return '- ' + l.slice(b[0].length); }
    return l;
  });
  // Word 用「编号段落（decimal）+ 加粗」冒充小标题时，pandoc 会读成单项有序列表：
  //   5.  ~~**5.5**~~ **Monitoring, …**
  //   6.  **Vulnerability management and patching**
  // 这个 5./6. 是 Word 的列表编号叠在已有章节号上，不是作者写的序号；
  // 整项只是粗体/删线伪标题时，去掉列表标记，按普通段落输出。
  //
  // 但不能把所有「整项加粗」的编号段落都当伪标题：
  //   `1. **加载数据时进行输出数据编码（防御 XSS 攻击）**`
  // 这类是真有序列表项（加粗只是小标题样式）。只有文本里已经写着与列表号重复的
  // 章节号（5. **5.5 …**）才是「编号叠加」的伪标题；同列表里紧随其后的
  // 加粗项沿用同一判断。
  let unwrapped = 0;
  let prevRaw = '';
  let lastWasUnwrapped = false;
  const kept = mapped.map((l) => {
    if (!l.trim()) return l;
    const m = l.match(R('^(\\d+)\\.[ \\t]+(.*)$'));
    let out = l;
    if (m) {
      const markerNum = Number(m[1]);
      const bodyText = m[2].trim();
      // 整项只由粗体 / 删除线片段组成才算 Word 编号伪标题候选；带普通正文的
      // （如 `1. **Note:** 正文…`）是真列表项，不动。
      const boldPiece = R('(?:\\*\\*[^*\\n]+\\*\\*|~~\\*\\*[^*\\n]+\\*\\*~~)');
      const isBoldPseudoHeading = R(`^${boldPiece.source}(?:\\s+${boldPiece.source})*$`).test(bodyText);
      if (isBoldPseudoHeading) {
        const plain = bodyText.replace(/[*~]/g, '').trim();
        const dup = plain.match(R('^(\\d+)(?:[.．]\\d+)+'));
        const duplicatesListNumber = !!dup && Number(dup[1]) === markerNum;
        const continued = lastWasUnwrapped && R('^(?:\\d+[.)]|[-*+])\\s+').test(prevRaw);
        if (duplicatesListNumber || continued) {
          unwrapped++;
          out = bodyText;
        }
      }
    }
    lastWasUnwrapped = out !== l;
    prevRaw = l.trim();
    return out;
  });
  const final = kept.filter((l) => !R('^\\s*(?:\\d+\\.|-|\\*)\\s*$').test(l));
  if (bullets || unwrapped || final.length !== mapped.length)
    notes.push(`列表修正：${bullets} 行符号字符转成 - 项目，${unwrapped} 个 Word 编号伪标题去掉列表标记，剔除 ${mapped.length - final.length} 个空列表项`);
  return final.join(NL);
}

// ---------------------------------------------------------- 6. 内部链接 -> GitHub 锚点
// Word TOC 域/REF 域的链接目标是书签（_Toc123 / BookMark5），不是标题文字。
// 从源 docx 建「书签名 → 标题文字」映射，把这类锚点还原成指向真正标题的 GitHub 锚点。
function bookmarkHeadingMap() {
  if (!DOCX || !fs.existsSync(DOCX)) return new Map();
  try {
    const parts = readZip(fs.readFileSync(DOCX));
    const stylesXml = (parts.get('word/styles.xml') || Buffer.from('')).toString('utf8');
    const docXml = (parts.get('word/document.xml') || Buffer.from('')).toString('utf8');
    const { styles } = parseOutlineStyles(stylesXml);
    return extractBookmarkHeadingMap(docXml, styles);
  } catch {
    return new Map();
  }
}
function rewriteLinks(text) {
  const heads = [...text.matchAll(R('^(#{1,6}) (.+)$', 'gm'))].map((m) => m[2].trim());
  const strip = (s) => s.replace(R('[^\\p{L}\\p{N}]', 'gu'), '');
  const bookmarkMap = bookmarkHeadingMap();
  const find = (a) => {
    const x = plain(a);
    return heads.find((h) => h === x) || heads.find((h) => h.endsWith(x)) || heads.find((h) => strip(h) === strip(x));
  };
  let fixed = 0, broken = 0, byLabel = 0, byBookmark = 0;
  const out = text.replace(R('\\[([^\\]]*?)\\]\\(#([^)]+)\\)', 'g'), (m, label, anchor) => {
    let target = find(anchor);
    if (!target && bookmarkMap.has(anchor)) {
      // 书签名挂着的是标题原文；标题在 Markdown 里可能被补了编号，所以再按文本找一次。
      target = find(bookmarkMap.get(anchor)) || bookmarkMap.get(anchor);
      if (target) byBookmark++;
    }
    if (!target) {
      target = find(label); // Word REF 域的缓存文本通常就是目标标题
      if (target) byLabel++;
    }
    if (!target) { broken++; return plain(label) || m; } // 找不到目标就只留文字，不留断链
    fixed++;
    return `[${target}](#${slug(target)})`;
  });
  if (fixed || broken)
    notes.push(
      '交叉引用改写为 GitHub 锚点 ' + fixed + ' 处' +
      (byLabel ? '（其中 ' + byLabel + ' 处靠链接文字对上目标）' : '') +
      (byBookmark ? '（其中 ' + byBookmark + ' 处靠书签映射还原）' : '') +
      (broken ? '，' + broken + ' 处无目标、已降级为纯文本' : ''),
    );
  return out;
}

// ---------------------------------------------------------- 7. ASCII 结构图：还原缩进 + 代码块
function boxMapFromDocx() {
  if (!DOCX || !fs.existsSync(DOCX)) return null;
  const xml = (readZip(fs.readFileSync(DOCX)).get('word/document.xml') || Buffer.from('')).toString('utf8');
  const map = new Map();
  for (const p of xml.match(R('<w:p(?: [^>]*)?>[\\s\\S]*?<\\/w:p>', 'g')) || []) {
    const t = [...p.matchAll(R('<w:t(?: [^>]*)?>([\\s\\S]*?)</w:t>', 'g'))].map((m) => m[1]).join('');
    if (R('^\\s*' + BOX).test(t)) map.set(treeKey(t), t.replace(/\s+$/, ''));
  }
  return map.size ? map : null;
}
function fenceAsciiTrees(text) {
  const map = boxMapFromDocx();
  const lines = text.split(NL);
  const isTree = (l) => R('^\\s*' + BOX).test(l);
  const out = [];
  let i = 0, restored = 0, blocks = 0;
  while (i < lines.length) {
    if (!isTree(lines[i])) { out.push(lines[i]); i++; continue; }
    const buf = [];
    while (i < lines.length) {
      if (isTree(lines[i])) { buf.push(lines[i].replace(/\s+$/, '')); i++; }
      else if (!lines[i].trim() && isTree(lines[i + 1] || '')) i++;
      else break;
    }
    // 紧邻上一行的短标题（如根节点名）并入代码块
    let back = out.length;
    while (back > 0 && !out[back - 1].trim()) back--;
    let root = null;
    if (back > 0) {
      const prev = out[back - 1].trim();
      if (prev.length < 40 && !R('^[#|*>-]').test(prev) && !R('[。；：.!?]$').test(prev)) {
        root = prev;
        out.length = back - 1;
        while (out.length && !out[out.length - 1].trim()) out.pop();
        out.push('');
      }
    }
    const body = buf.map((l) => {
      if (!map) return l;
      const hit = map.get(treeKey(l));
      if (hit !== undefined && hit !== l) { restored++; return hit; }
      return l;
    });
    blocks++;
    out.push('```text', ...(root ? [root, ...body] : body), '```', '');
  }
  if (blocks) notes.push('ASCII 结构图（目录树/组织树等）保留为 ' + blocks + ' 个代码块' + (restored ? '，其中 ' + restored + ' 行的行首缩进从 docx 原文还原' : ''));
  return out.join(NL);
}

// ---------------------------------------------------------- 8. 反转义
function unescape(text) {
  // pandoc 给字面出现的 Markdown 语法字符都加上了反斜杠（`\\# license_policy.yaml`、
  // `\\[来源：…\\]`、`\\<测试\\>`）。反转义等于把「Word 里本来不是语法的文字」
  // 变回 Markdown 语法（行首 # 变标题、[..] 变链接、<…> 变 HTML）——这正是
  // 「转换出来的 # 不是 md 语义的内容」「</u> 莫名导入」的来源。除了反斜杠+空格
  // （pandoc 转义空格只是为了排版，不是字面字符），其余特殊字符一律保持转义。
  return text
    .split(NL)
    .map((line) => {
      const inTable = line.trimStart().startsWith('|');
      let out = '';
      for (let i = 0; i < line.length; i++) {
        if (line[i] !== BS || i + 1 >= line.length) { out += line[i]; continue; }
        const ch = line[++i];
        if (ch === BS) out += BS + BS;
        else if (ch === '|') out += BS + '|';
        else if (ch === '-') out += inTable ? BS + '-' : BS + '-';
        else if (ch === ' ') out += ' ';
        else out += BS + ch;
      }
      return out;
    })
    .join(NL);
}

// ---------------------------------------------------------- 9. 修订删除线的定界符修正
//
// pandoc 写删除线时用的是 `~~…~~`，但 CommonMark 的 flanking 规则会让几种合法
// 内容渲染失败（marked / markdown-it 都解析不出 <del>，屏幕上就是字面 `~~`）：
//   a) 前一个 bold 块以句点结尾、紧贴 `~~**…**~~`：
//        `**4.**~~**4**~~`  → marked 读成 `<strong>4.<strong>~~</strong>4</strong>~~`
//        （「划掉的章节号没识别出来」）
//   b) 前一个字符是非空白，删除线以标点开头、或前面是标点：
//        `right~~,~~`、`obligations~~.~~`、`Joint CSMS~~.==>…~~`
//   c) 前一个删除线以标点结尾、紧贴下一个 `~~`：
//        `~~Appendix A~~Joint CSMS~~.==>…~~`
// 修法：a) 把章节号并进同一段 bold，句号保留、删除线保留：
//        `**4.~~4~~**`（渲染为 4.~~4~~ 都在粗体里，与 Word 修订的视觉一致）；
//      b/c) 在 `~~` 前补一个空格，让定界符满足 flanking（`right ~~,~~`、
//        `~~Appendix A~~Joint CSMS ~~.==>…~~`）；空格只补在标点的定界符前，语义不变。
// 这个写法只在「删除线开头是标点且紧贴非空白」时触发，不会碰正常的删除线。
function fixStrikeDelimiters(text) {
  let fixed = 0;
  let out = text.replace(
    R('\\*\\*([^*\\n]+?[.,;:!?。，；：])\\*\\*~~\\*\\*([^*\\n]+?)\\*\\*~~', 'g'),
    (whole, lead, inner) => {
      fixed++;
      return `**${lead}~~${inner}~~**`;
    }
  );
  // 逐行处理：找到每个 `~~…~~` 片段，只在前一个字符非空白且片段以标点开头时补空格
  out = out
    .split(NL)
    .map((line) => {
      if (!line.includes('~~')) return line;
      const isTable = line.trimStart().startsWith('|');
      let result = '';
      let i = 0;
      while (i < line.length) {
        const open = line.indexOf('~~', i);
        if (open < 0) { result += line.slice(i); break; }
        const close = line.indexOf('~~', open + 2);
        if (close < 0) { result += line.slice(i); break; }
        const before = open > 0 ? line[open - 1] : '';
        const inner = line.slice(open + 2, close);
        result += line.slice(i, open);
        const needSpaceBefore = before !== '' && !/\s/.test(before) && /^[.,;:!?。，；：]/.test(inner);
        if (needSpaceBefore && !isTable) { result += ' '; fixed++; }
        result += '~~' + inner + '~~';
        i = close + 2;
      }
      return result;
    })
    .join(NL);
  if (fixed) notes.push(`修订删除线定界符修正 ${fixed} 处（补齐 CommonMark flanking，让 ~~…~~ 真正渲染成删除线）`);
  return out;
}

// ---------------------------------------------------------- 10. 空章节标记
function markEmptySections(text) {
  const lines = text.split(NL);
  const heads = lines.map((l, i) => ({ i, m: l.match(R('^(#{1,6}) (.+)$')) })).filter((x) => x.m);
  const marks = [];
  for (let k = 0; k < heads.length; k++) {
    const { i, m } = heads[k];
    let end = lines.length;
    for (let j = k + 1; j < heads.length; j++) if (heads[j].m[1].length <= m[1].length) { end = heads[j].i; break; }
    const body = lines.slice(i + 1, end).filter((l) => l.trim());
    if (!body.length) marks.push({ at: i + 1, text: '<!-- TODO: 源文档此节无正文，待补充 -->' });
    else if (body.every((l) => l.trimStart().startsWith('|')) && !body.join('').replace(/[|\s:-]/g, ''))
      marks.push({ at: i + 1, text: '<!-- TODO: 表头来自源文档，内容待填写 -->' });
  }
  for (const mk of marks.reverse()) lines.splice(mk.at, 0, mk.text, '');
  if (marks.length) notes.push(`为 ${marks.length} 个空章节/空表格插入 TODO 注释`);
  return lines.join(NL);
}

// 表格数：连续的 | 行块 + 至少一行含 - 的分隔行（空单元格行不算分隔行）
function countTables(text) {
  let n = 0, inRow = false, sep = false, fence = false;
  for (const l of text.split(NL)) {
    if (/^```/.test(l)) { fence = !fence; if (inRow && sep) n++; inRow = false; sep = false; continue; }
    if (fence) continue;
    if (/^\s*\|/.test(l)) { inRow = true; if (/^\s*\|[\s:|-]+\|\s*$/.test(l) && l.includes('-')) sep = true; }
    else { if (inRow && sep) n++; inRow = false; sep = false; }
  }
  if (inRow && sep) n++;
  return n;
}

// ================================================================ 主流程
const raw = fs.readFileSync(IN, 'utf8').split('\r' + NL).join(NL);
// 封面 / 修订记录页（文档第一个 H1 之前的前置内容）默认保留，并和正文走同一套后处理
// （HTML 表格转 GFM、图片重命名、样式解包、定界符修正），不再整段丢弃。
let body = raw;

body = restorePageBreaks(body);
body = unwrapWordStyles(body);
// 先转 HTML 脚注、再转 HTML 表格：表格里的 `<a class="footnote-ref">` 必须在
// 表格被压成 GFM 行之前换成 `[^n]`，否则 cellToText 会把标记当普通文字吞掉。
body = htmlFootnotes(body);
body = htmlTables(body);
body = dropEmptyPipeColumns(body);
body = rewriteImages(body);
body = cleanHeadings(body);
// 先 fixLists（把 `1. **……**` 这种 Word 编号伪标题拆回粗体段落），再套子序号嵌套：
// 否则伪标题被当成列表父项缩进，拆掉标记后缩进悬空会被 Markdown 读成代码块。
body = fixLists(body);
body = nestParenSublists(body);
body = rewriteLinks(body);
body = fenceAsciiTrees(body);
// unescape 之后再做定界符修正：此时转义星号已还原成常规定界符的形态。
body = unescape(body);
body = fixBoldFlanking(body);
body = fixStrikeDelimiters(body);
if (!NO_TODO) body = markEmptySections(body);
body = body.split(NL).map((l) => l.replace(/\s+$/, '')).join(NL).replace(R(NL + '{3,}', 'g'), NL + NL).trim();

// 元信息：--title/--version 优先，其次 docx 的 dc:title 与文件名里的版本号
let metaTitle = META_TITLE, metaVersion = META_VERSION;
if (DOCX && fs.existsSync(DOCX) && (!metaTitle || !metaVersion)) {
  const core = (readZip(fs.readFileSync(DOCX)).get('docProps/core.xml') || Buffer.from('')).toString('utf8');
  metaTitle = metaTitle || (core.match(/<dc:title>([^<]+)<\/dc:title>/) || [])[1] || null;
  const base = path.basename(DOCX);
  metaVersion = metaVersion || (base.match(R('(V\\d+(?:\\.\\d+)*)', 'i')) || [])[1] || null;
}
metaTitle =
  metaTitle ||
  (DOCX ? path.basename(DOCX).replace(/\.docx$/i, '').replace(R('\\s*V\\d+(?:\\.\\d+)*$'), '').trim() : null) ||
  (body.match(R('^#{1,6} .+')) || ['文档'])[0].replace(R('^#+ '), '');

const toc = WANT_TOC
  ? NL + '**目录**' + NL + NL + [...body.matchAll(R('^(#{1,3}) (.+)$', 'gm'))]
      .map((m) => '  '.repeat(m[1].length - 1) + '- [' + m[2] + '](#' + slug(m[2]) + ')')
      .join(NL) + NL
  : '';

const fm = [
  '---',
  'title: ' + metaTitle,
  metaVersion ? 'version: ' + metaVersion : null,
  'source: ' + (DOCX ? path.basename(DOCX) : ''),
  'converted: ' + new Date().toISOString().slice(0, 10),
  'truth_source: markdown',
  '---',
  '',
  '# ' + metaTitle + (metaVersion ? ' ' + metaVersion : ''),
  '',
].filter((x) => x !== null).join(NL);

const finalDoc = fm + toc + (toc ? '' : NL) + '---' + NL + NL + body + NL;
// 输出目录已存在时直接写；Windows 上对已存在的盘符根目录（D:\）做
// mkdirSync(..., { recursive: true }) 会抛 EPERM，不能无条件建。
const outDir = path.dirname(path.resolve(OUT));
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(OUT, finalDoc);

console.log(JSON.stringify({
  out: OUT,
  lines: finalDoc.split(NL).length,
  bytes: Buffer.byteLength(finalDoc),
  headings: (finalDoc.match(R('^#{1,6} ', 'gm')) || []).length,
  tables: countTables(finalDoc),
  images: (finalDoc.match(/!\[/g) || []).length,
  coverDropped: false,
  notes,
}, null, 1));
