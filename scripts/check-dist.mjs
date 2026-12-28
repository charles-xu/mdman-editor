// scripts/check-dist.mjs —— 发布产物体检：体积 / 文件数预算 + 重复依赖版本
//
// 为什么要有这个脚本：0.9.6 体检时发现同一份 mermaid 打了两份（版本还不同：12.2.0 与
// 12.1.0）、KaTeX 打了两份（0.16.22 + mermaid 嵌套的 0.18.11），历史上还出现过带 hash
// 的 chunk 越积越多（416 个文件 / 11.68MB）。这些靠肉眼看文件列表发现不了，做成硬门槛：
//   - dist 里会进 vsix 的文件数 / 体积超过预算 → 失败
//   - 同一个依赖的两个版本同时进包 → 失败，除非在 ALLOWED_DUPLICATES 里登记过原因
//
// 依赖 dist/meta.json（esbuild 构建 webview 时生成，不进 vsix），所以必须在构建之后跑。
// 只统计会进包的文件（*.map 与 meta.json 已被 .vscodeignore 排除）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

// 按 0.9.6 瘦身后实测（135 个文件 / 10.47MB）留约 15% 余量。超了要么瘦身，要么在
// 这里写清楚为什么加预算——别默默调大。
// PlantUML 引擎（@plantuml/core 的 JS 构建 + 内置主题，按需加载的独立 chunk）
// 约 3.1MB，预算相应定为 15MB。
const BUDGET = { files: 150, bytes: 15 * 1024 * 1024 };

// 已知且接受的重复：都在 mermaid 的传递依赖里，两代版本 API 不兼容，强压成一个会坏。
// 只允许这里登记过的名字重复；新冒出来的重复（比如哪天 katex 又分叉）直接失败。
const ALLOWED_DUPLICATES = {
  marked: 'mermaid 自带一份旧版；项目本身不直接依赖 marked',
  'highlight.js': 'lowlight 与 mermaid 各自锁了 11.x 的不同 patch',
  'd3-array': 'mermaid 的 d3-sankey 用 d3 v2 时代的版本，与顶层 d3 v3 不兼容',
  'd3-path': '同上（d3 v2 / v3 两代）',
  'd3-shape': '同上',
  'layout-base': 'mermaid 的 cose 布局库依赖旧版，与新版不兼容',
  'cose-base': '同上',
};

const problems = [];

// ---- 1. 体积与文件数 -------------------------------------------------------
const files = fs.readdirSync(DIST).filter((f) => {
  if (f === 'meta.json' || f.endsWith('.map')) return false; // 不进 vsix
  return fs.statSync(path.join(DIST, f)).isFile();
});
const totalBytes = files.reduce((n, f) => n + fs.statSync(path.join(DIST, f)).size, 0);
const stray = files.filter((f) => /\.(log|tmp)$/.test(f));
if (stray.length) problems.push(`dist 里有调试残留：${stray.join(', ')}`);
if (files.length > BUDGET.files) problems.push(`dist 文件数 ${files.length} 超过预算 ${BUDGET.files}`);
if (totalBytes > BUDGET.bytes) {
  problems.push(`dist 体积 ${(totalBytes / 1048576).toFixed(2)}MB 超过预算 ${(BUDGET.bytes / 1048576).toFixed(1)}MB`);
}

// ---- 2. 重复依赖版本 -------------------------------------------------------
const metaPath = path.join(DIST, 'meta.json');
let pkgCount = 0;
const dups = [];
if (!fs.existsSync(metaPath)) {
  problems.push('缺少 dist/meta.json（先跑一次构建：npm run build:release）');
} else {
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const versions = new Map(); // 包名 -> Map(版本 -> 所在目录)
  for (const input of Object.keys(meta.inputs)) {
    const parts = input.replace(/\\/g, '/').split('/');
    let idx = -1;
    for (let i = 0; i < parts.length - 1; i++) if (parts[i] === 'node_modules') idx = i;
    if (idx < 0) continue;
    let name = parts[idx + 1];
    let end = idx + 2;
    if (name.startsWith('@')) {
      name += '/' + parts[idx + 2];
      end = idx + 3;
    }
    const dir = parts.slice(0, end).join('/');
    let version = '?';
    try {
      version = JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'package.json'), 'utf8')).version;
    } catch { /* 解析不到版本就记 ?，仍会算作重复 */ }
    if (!versions.has(name)) versions.set(name, new Map());
    versions.get(name).set(version, dir);
  }
  pkgCount = versions.size;
  for (const [name, vers] of versions) {
    if (vers.size < 2) continue;
    if (ALLOWED_DUPLICATES[name]) continue;
    const detail = [...vers].map(([v, d]) => `${v} (${d})`).join(' vs ');
    dups.push(`${name}: ${detail}`);
  }
  if (dups.length) problems.push(`出现未登记的重复依赖版本：\n    ` + dups.join('\n    '));
}

// ---- 报告 -----------------------------------------------------------------
const fmtMB = (b) => (b / 1048576).toFixed(2) + 'MB';
if (problems.length) {
  console.error('check-dist 未通过：');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}
console.log(
  `check-dist 通过：${files.length}/${BUDGET.files} 个文件，${fmtMB(totalBytes)}/${fmtMB(BUDGET.bytes)}，` +
    `依赖 ${pkgCount} 个包，无未登记的重复版本`,
);
