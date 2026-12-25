// scripts/lint.mjs —— Markdown 结构自检（转换后、以及每次编辑提交前跑）
// 用法: node lint.mjs <文件.mdtxt>
import fs from 'node:fs';
import path from 'node:path';

import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const target = process.argv[2];
if (!target || !fs.existsSync(target)) { console.error('用法: node lint.mjs <文件.mdtxt>'); process.exit(2); }
const t = fs.readFileSync(target, 'utf8');
const lines = t.split(/\r?\n/);
const dir = path.dirname(path.resolve(target));
const problems = [];
const warns = [];

// 1) 代码块闭合
let fence = null;
const fences = [];
lines.forEach((l, i) => {
  const m = l.match(/^```(\w*)/);
  if (!m) return;
  if (!fence) fence = { at: i + 1 };
  else { fences.push([fence.at, i + 1]); fence = null; }
});
if (fence) problems.push(`未闭合的代码块，起始于第 ${fence.at} 行`);
const inFence = (n) => fences.some(([a, b]) => n >= a && n <= b);

// 2) 表格：列数一致 + 有分隔行
let block = [];
const flush = () => {
  if (!block.length) return;
  const cols = block.map((r) => r.l.split(/(?<!\\)\|/).length - 2);
  if (new Set(cols).size > 1) problems.push(`表格（起始第 ${block[0].n} 行）列数不一致：${JSON.stringify(cols)}`);
  if (!/^\s*\|[\s:|-]+\|\s*$/.test(block[1] ? block[1].l : '') || !(block[1] || {}).l.includes('-')) problems.push(`表格（第 ${block[0].n} 行）缺少 |---| 分隔行`);
  block = [];
};
lines.forEach((l, i) => {
  if (/^\s*\|/.test(l) && !inFence(i + 1)) { if (!block.length) block = []; block.push({ n: i + 1, l }); }
  else flush();
});
flush();

// 3) 标题编号连续性 + 锚点
const slug = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').trim().replace(/\s/g, '-');
const heads = [];
lines.forEach((l, i) => { const m = l.match(/^(#{1,6}) (.+)$/); if (m && !inFence(i + 1)) heads.push({ level: m[1].length, text: m[2].trim(), n: i + 1 }); });
const anchors = new Map();
for (const h of heads) {
  const a = slug(h.text);
  anchors.set(a, (anchors.get(a) || 0) + 1);
  const num = h.text.match(/^(\d+(?:\.\d+)*)/);
  if (num) (h.num = num[1]), (h.seq = num[1].split('.').map(Number));
}
for (const [a, n] of anchors) if (n > 1) problems.push(`重复锚点 #${a}（${n} 次）——标题文本需唯一，否则链接会跳错`);
const numbered = heads.filter((h) => h.seq);
let numIssues = 0;
for (let i = 1; i < numbered.length; i++) {
  const p = numbered[i - 1].seq, c = numbered[i].seq;
  const depth = c.length - 1;
  if (depth > p.length - 1) { if (c[depth] !== 1) problems.push(`${numbered[i].num} 的上层标题缺失（${c.slice(0, depth).join('.')} 不存在）`); continue; }
  const sameParent = c.slice(0, depth).join('.') === p.slice(0, depth).join('.');
  if (sameParent && c[depth] === p[depth]) { warns.push(`编号重复：${numbered[i].num}（${numbered[i - 1].text.slice(0, 24)} / ${numbered[i].text.slice(0, 24)}）`); numIssues++; }
  else if (sameParent && c[depth] !== p[depth] + 1 && c[depth] !== 1) { warns.push(`编号可能跳号：${numbered[i - 1].num} -> ${numbered[i].num}`); numIssues++; }
}

// 4) 链接与图片
for (const m of t.matchAll(/\[([^\]]*)\]\(#([^)]+)\)/g)) if (!anchors.has(m[2])) problems.push(`链接目标不存在：#${m[2]}（文本「${m[1]}」）`);
// 图片目标可能按段百分号编码（目录名含空格/中文），检查前先解码；含裸空格的目标
// CommonMark 不认成图片（会渲染成字面 `![…](…)`），也直接报出来。
for (const m of t.matchAll(/!\[[^\]]*\]\(([^)#][^)]*)\)/g)) {
  const raw = m[1].trim();
  if (/\s/.test(raw)) { problems.push(`图片链接含未编码空白（Markdown 不认成图片）：${raw}`); continue; }
  let decoded = raw;
  try { decoded = decodeURIComponent(raw); } catch { /* 保留原样 */ }
  if (!fs.existsSync(path.join(dir, decoded))) problems.push(`图片文件不存在：${raw}`);
}

// 5) 残留物
const html = (t.match(/<\/?(?:span|div|table|tr|td|th|img|br|p)\b[^>]*>/gi) || []).filter((x) => !/^<br/i.test(x));
if (html.length) problems.push(`残留 HTML 标签 ${html.length} 个，例如 ${html.slice(0, 3).join(' ')}`);
if (/[\uE000-\uF8FF]/.test(t)) problems.push('残留 Wingdings/私有区字符（Word 项目符号没转成 -）');
if (/\t/.test(t)) warns.push('含制表符，建议换成空格');
if (/\r/.test(t)) warns.push('含 CR（CRLF 换行），仓库里建议统一 LF');
for (const m of t.matchAll(/\*\*/g)) { /* 粗体配对检查 */ }
const oddStars = lines.filter((l, i) => !inFence(i + 1) && ((l.match(/\*\*/g) || []).length % 2 === 1));
if (oddStars.length) problems.push(`粗体标记不配对（${oddStars.length} 行），例如第 ${lines.indexOf(oddStars[0]) + 1} 行：${oddStars[0].slice(0, 60)}`);

// 5b) 粗体定界符边界：`**` 不符合 left/right-flanking 时，CommonMark 不会渲染成粗体
//     （典型：**用途（usage）**范围内 —— 闭合 ** 前是全角标点、后是非标点）
{
  const isPunct = (c) => /[\p{P}\p{S}]/u.test(c);
  const isSpace = (c) => /\s/.test(c);
  const bad = [];
  lines.forEach((line, idx) => {
    if (inFence(idx + 1)) return;
    for (const m of line.matchAll(/\*\*([^*]+?)\*\*/g)) {
      const before = line[m.index - 1] || ' ';
      const first = m[1][0];
      const last = m[1][m[1].length - 1];
      const after = line[m.index + m[0].length] || ' ';
      const leftOk = !isSpace(first) && (!isPunct(first) || isSpace(before) || isPunct(before));
      const rightOk = !isSpace(last) && (!isPunct(last) || isSpace(after) || isPunct(after));
      if (!leftOk || !rightOk) {
        const why = !leftOk ? '起始 ** 后紧跟标点且前面不是空白/标点' : '结尾 ** 前是标点且后面不是空白/标点';
        bad.push(`第 ${idx + 1} 行「${m[0].slice(0, 40)}」：${why}，导出后会变成普通文字`);
      }
    }
  });
  if (bad.length) problems.push(`粗体不会生效 ${bad.length} 处（CommonMark 定界符规则），例如 ${bad[0]}；把标点移到 ** 外面，如 **用途**（usage）`);
}

// 6) 目录完整性：只有确实写了目录时才检查（默认不生成目录，Word 有导航窗格）
const tocTargets = new Set([...t.matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]));
const tocStart = lines.findIndex((l) => /^\*\*目录\*\*\s*$/.test(l));
if (tocStart >= 0) {
  const missingInToc = heads.filter((h) => h.level <= 3 && !tocTargets.has(slug(h.text)) && h.n > tocStart);
  if (missingInToc.length) warns.push(`文内目录缺 ${missingInToc.length} 个标题：${missingInToc.slice(0, 5).map((h) => h.text).join('、')}（重新生成或删掉目录）`);
}

function countTables() {
  let n = 0, inRow = false, sep = false, fence = false;
  for (const l of lines) {
    if (/^```/.test(l)) { fence = !fence; if (inRow && sep) n++; inRow = false; sep = false; continue; }
    if (fence) continue;
    if (/^\s*\|/.test(l)) { inRow = true; if (/^\s*\|[\s:|-]+\|\s*$/.test(l) && l.includes('-')) sep = true; }
    else { if (inRow && sep) n++; inRow = false; sep = false; }
  }
  if (inRow && sep) n++;
  return n;
}

console.log(`检查文件: ${target}`);
console.log(`标题 ${heads.length} | 表格 ${countTables()} | 代码块 ${fences.length} | 图片 ${(t.match(/!\[/g) || []).length} | 内链 ${tocTargets.size}`);
if (warns.length) console.log('提示:\n' + warns.map((w) => '  - ' + w).join('\n'));
if (numIssues) console.log('编号问题可用修正器处理（先报告再 --fix，会同步改标题、链接锚点与显式引用）：\n  node "' + HERE + '/fix-numbering.mjs" ' + target);
if (problems.length) { console.log('❌ 问题:\n' + problems.map((p) => '  - ' + p).join('\n')); process.exit(1); }
console.log('✅ 结构自检通过');
