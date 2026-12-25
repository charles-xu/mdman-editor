// scripts/fix-numbering.mjs —— 检查并修正 Markdown 标题的章节编号，并同步改写对旧编号的引用
//
// 用法:
//   node fix-numbering.mjs <文档.mdtxt>            只检查+报告，不改文件（默认）
//   node fix-numbering.mjs <文档.mdtxt> --fix      就地修正（自动备份为 <文件>.bak-numbering）
//   node fix-numbering.mjs <文档.mdtxt> --fix --no-backup
//   node fix-numbering.mjs <文档.mdtxt> --json
//
// 自动改写：标题行本身、指向标题的链接（文字+锚点一起改）、§X.Y / 见 X.Y / 参见 X.Y / 第 X.Y 节
// 不自动改：正文里裸写的 "7.4"（可能与标准号/版本号/小数撞车，也可能指向重复编号）
//          —— 带行号列进「需人工确认」清单，由人决定。
// 编号规则：按文档出现顺序逐级重排（1、1.1、1.1.1…），层级取自 # 的个数；文档基本没编号时不动手。
import fs from 'node:fs';
import { parseArgs, flagOn, assertNoBare } from './lib/args.mjs';

const { pos, opt, bare } = parseArgs(process.argv.slice(2), 'fix-numbering.mjs');
assertNoBare(bare, 'fix-numbering.mjs');
const SRC = pos[0];
const FIX = flagOn(opt, 'fix');
const AS_JSON = flagOn(opt, 'json');
const NO_BACKUP = flagOn(opt, 'no-backup');
if (!SRC || !fs.existsSync(SRC)) { console.error('用法: node fix-numbering.mjs <文档.mdtxt> [--fix]'); process.exit(2); }

const NL = String.fromCharCode(10);
const lines = fs.readFileSync(SRC, 'utf8').split(NL);
const slug = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').trim().replace(/\s/g, '-');

// 代码块内的 # 不算标题
const inFence = new Array(lines.length);
for (let i = 0, open = false; i < lines.length; i++) {
  if (/^```/.test(lines[i])) open = !open;
  inFence[i] = open;
}

// ---- 收集标题
const heads = [];
lines.forEach((l, i) => {
  if (inFence[i] || !/^#{1,6}[ \t]+\S/.test(l)) return;
  const level = (l.match(/^#+/) || [''])[0].length;
  const text = l.replace(/^#{1,6}[ \t]+/, '').replace(/[ \t]+$/, '');
  const m = text.match(/^(\d+(?:\.\d+)*)[ \t]+(.+)$/);
  heads.push({ i, level, text, oldNum: m ? m[1] : null, title: m ? m[2] : text });
});
if (!heads.length) { console.log('{"headings":0,"note":"没有标题"}'); process.exit(0); }

// 第一个带号标题之前的单级 H1 当作「文档主标题」，不参与编号体检
const firstNum = heads.findIndex((h) => h.oldNum);
if (firstNum > 0) heads.slice(0, firstNum).forEach((h) => { if (h.level === 1) h.docTitle = true; });

const numbered = heads.filter((h) => h.oldNum);
if (numbered.length * 5 < heads.length * 4) {
  console.log(JSON.stringify({ headings: heads.length, numbered: numbered.length, skipped: '文档大多没有章节编号，不做重排' }, null, 1));
  process.exit(0);
}

// ---- 按文档顺序重排
const counters = {};
for (const h of heads) {
  h.newNum = h.oldNum;
  if (!h.oldNum) continue;
  counters[h.level] = (counters[h.level] || 0) + 1;
  for (let l = h.level + 1; l <= 6; l++) delete counters[l];
  const seq = [];
  for (let l = 1; l <= h.level; l++) seq[l - 1] = counters[l] || 1;
  h.newNum = seq.join('.');
}

// ---- 问题清单
const problems = [];
const seen = new Map();
for (const h of heads) {
  if (h.docTitle) continue;
  if (!h.oldNum) { problems.push({ 类型: '缺编号', 行: h.i + 1, 标题: h.text }); continue; }
  if (seen.has(h.oldNum))
    problems.push({ 类型: '编号重复', 行: h.i + 1, 编号: h.oldNum, 标题: h.title, 冲突对象: seen.get(h.oldNum).title + '（第 ' + (seen.get(h.oldNum).i + 1) + ' 行）' });
  else seen.set(h.oldNum, h);
}
for (let k = 1; k < heads.length; k++) {
  const a = heads[k - 1], b = heads[k];
  if (!a.oldNum || !b.oldNum) continue;
  if (b.level === a.level) {
    const an = Number(a.newNum.split('.').pop()), bn = Number(b.newNum.split('.').pop());
    if (b.newNum !== a.newNum && bn !== an + 1) problems.push({ 类型: '同级不连续', 行: b.i + 1, 原编号: b.oldNum, 应为: b.newNum, 标题: b.title });
  }
  if (b.level > a.level + 1) problems.push({ 类型: '层级跳跃', 行: b.i + 1, 编号: b.oldNum, 标题: b.title, 说明: a.level + ' 级直接跳到 ' + b.level + ' 级' });
}

// ---- 改写映射：旧号唯一才敢自动改裸引用；标题能对上就一定能改
const countByNum = new Map();
for (const h of heads) if (h.oldNum) countByNum.set(h.oldNum, (countByNum.get(h.oldNum) || 0) + 1);
const mapOf = (oldNum, title) => {
  const cands = heads.filter((h) => h.oldNum === oldNum);
  if (!cands.length) return null;
  if (cands.length === 1) return cands[0];
  if (title) { const t = title.replace(/\s+/g, ''); const hit = cands.find((h) => h.title.replace(/\s+/g, '').startsWith(t.slice(0, 6))); if (hit) return hit; }
  return null; // 重复且无法靠标题区分 -> 交给人
};

// ---- 逐行改写
let nHeading = 0, nLink = 0, nRef = 0;
const manual = [];
const out = lines.map((l, idx) => {
  const h = heads.find((x) => x.i === idx);
  if (h) {
    if (h.oldNum && h.oldNum !== h.newNum) { nHeading++; return l.replace(h.oldNum, h.newNum); }
    return l;
  }
  if (inFence[idx] || !l.trim()) return l;

  let x = l;
  // 1) 链接：[旧号 标题](#旧锚点)
  x = x.replace(/\[([^\]]*?)\]\(#([^)]+)\)/g, (whole, label, anchor) => {
    const lm = label.match(/^(\d+(?:\.\d+)*)[ \t]*(.*)$/);
    if (!lm) return whole;
    const t = mapOf(lm[1], lm[2]);
    if (!t || !t.newNum) return whole;
    const newLabel = label.replace(t.oldNum, t.newNum);
    const newAnchor = slug(t.newNum + ' ' + t.title);
    if (newLabel === label && anchor === newAnchor) return whole;
    nLink++;
    return `[${newLabel}](#${newAnchor})`;
  });
  // 2) 显式引用：§X.Y / 见 X.Y / 参见 X.Y / 第 X.Y 节（旧号唯一时才改）
  x = x.replace(/(§|见|参见|第)\s*(\d+(?:\.\d+)*)(?:\s*节)?/g, (whole, kw, num) => {
    if ((countByNum.get(num) || 0) !== 1) return whole;
    const t = mapOf(num);
    if (!t || t.oldNum === t.newNum) return whole;
    nRef++;
    return kw + (kw === '第' ? ' ' : ' ') + t.newNum + (whole.endsWith('节') ? ' 节' : '');
  });
  if (x !== l) return x;

  // 3) 裸写的编号：只报告不自动改（编号没变的引用不用人工看，跳过）
  for (const m of l.matchAll(/(?<![\d.\w-])(\d+\.\d+(?:\.\d+)?)(?![\d.\w-])/g)) {
    const num = m[1];
    if (!countByNum.has(num)) continue;
    const t = mapOf(num, l.slice(m.index, m.index + 24));
    if (t && t.oldNum === t.newNum) continue; // 这个号没变，引用仍然有
    if (/^(GB|GM|YC|V|v|Ver)/.test(l.slice(Math.max(0, m.index - 6), m.index))) continue;
    manual.push({ 行: idx + 1, 编号: num, 重复: (countByNum.get(num) || 0) > 1, 指向不明: !t, 上下文: l.trim().slice(0, 70) });
  }
  return l;
});

// 锚点冲突检查：改号后不能出现两个同名锚点
const newAnchors = new Map();
for (const h of heads) {
  const a = slug((h.newNum || '') + ' ' + h.title);
  newAnchors.set(a, (newAnchors.get(a) || 0) + 1);
}
const dupAnchors = [...newAnchors].filter(([, n]) => n > 1).map(([a]) => a);

const report = {
  文件: SRC,
  标题数: heads.length,
  问题: problems,
  编号变更: heads.filter((h) => h.oldNum && h.oldNum !== h.newNum).map((h) => ({ 行: h.i + 1, 旧: h.oldNum, 新: h.newNum, 标题: h.title })),
  自动改写: { 标题行: nHeading, 链接: nLink, 显式引用: nRef },
  需人工确认: manual,
  改后重复锚点: dupAnchors,
  模式: FIX ? '已修正' : '仅检查（加 --fix 才动手）',
};

if (AS_JSON) console.log(JSON.stringify(report, null, 1));
else {
  console.log(`文件：${SRC}   标题 ${heads.length} 个`);
  console.log(problems.length ? '问题：' : '未发现编号问题 ✅');
  for (const p of problems) console.log('  - ' + Object.entries(p).map(([k, v]) => `${k} ${v}`).join(' | '));
  if (report.编号变更.length) {
    console.log('\n编号变更：');
    for (const c of report.编号变更) console.log(`  第 ${c.行} 行  ${c.旧} -> ${c.新}   ${c.标题}`);
    console.log(`  自动改写：标题 ${nHeading} 行、链接 ${nLink} 处、显式引用 ${nRef} 处`);
  }
  if (manual.length) {
    console.log(`\n需人工确认的裸编号引用 ${manual.length} 处（不自动改，避免误伤标准号/版本号/小数）：`);
    for (const x of manual.slice(0, 30)) console.log(`  第 ${x.行} 行  ${x.编号}${x.重复 ? '（该号重复，指向不明）' : ''}  ${x.上下文}`);
    if (manual.length > 30) console.log(`  ...另 ${manual.length - 30} 处`);
  }
  if (dupAnchors.length) console.log('\n⚠ 改完仍有重复锚点：' + dupAnchors.join(', '));
  console.log(FIX ? '\n已写入 ' + SRC : '\n（仅检查；确认无误后加 --fix 应用）');
}

if (FIX) {
  if (!NO_BACKUP) fs.copyFileSync(SRC, SRC + '.bak-numbering');
  fs.writeFileSync(SRC, out.join(NL));
  console.log('备份：' + SRC + '.bak-numbering');
}
process.exit(problems.length || manual.length ? 1 : 0);
