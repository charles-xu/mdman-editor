// scripts/check-architecture.mjs —— 源码架构约束检查（提交前预检的一环）
//
// 只做两件能客观判定的事，避免靠人眼漏看：
//   1. 分层依赖方向：src/shared 只能依赖 shared；extension 不能依赖 webview；
//      webview 不能依赖 extension（两侧通过 src/shared 的协议类型通信）。
//   2. 相对 import 不允许出现循环依赖（循环依赖会让加载顺序与职责边界一起变模糊）。
//
// 用法：node scripts/check-architecture.mjs；也可以单独跑 npm run check:arch。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

const walk = dir => {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (entry.isFile() && entry.name.endsWith('.ts')) files.push(full);
  }
  return files;
};

const toPosix = p => p.split(path.sep).join('/');
const relOf = full => toPosix(path.relative(ROOT, full));

const resolveImport = (fromFile, spec) => {
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [base, `${base}.ts`, path.join(base, 'index.ts')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return undefined;
};

const files = walk(SRC);
const graph = new Map();
const problems = [];

for (const file of files) {
  const source = fs.readFileSync(file, 'utf8');
  const deps = [];
  const re = /(?:from|import)\s+['"](\.[^'"]+)['"]/g;
  for (const match of source.matchAll(re)) {
    const target = resolveImport(file, match[1]);
    if (!target) continue;
    deps.push(target);
    const fromLayer = relOf(file).split('/')[1];
    const toLayer = relOf(target).split('/')[1];
    if (fromLayer === 'shared' && toLayer !== 'shared') {
      problems.push(`${relOf(file)} → ${relOf(target)}：src/shared 不能依赖 ${toLayer}`);
    }
    if (fromLayer === 'extension' && toLayer === 'webview') {
      problems.push(`${relOf(file)} → ${relOf(target)}：extension 不能依赖 webview`);
    }
    if (fromLayer === 'webview' && toLayer === 'extension') {
      problems.push(`${relOf(file)} → ${relOf(target)}：webview 不能依赖 extension`);
    }
  }
  graph.set(file, deps);
}

const state = new Map();
const stack = [];
const visit = file => {
  state.set(file, 1);
  stack.push(file);
  for (const dep of graph.get(file) ?? []) {
    if (state.get(dep) === 1) {
      const cycle = stack.slice(stack.indexOf(dep)).concat(dep).map(relOf);
      problems.push(`循环依赖：${cycle.join(' → ')}`);
    } else if (!state.has(dep)) {
      visit(dep);
    }
  }
  stack.pop();
  state.set(file, 2);
};
for (const file of files) {
  if (!state.has(file)) visit(file);
}

if (problems.length) {
  console.error(`架构检查未通过（${problems.length} 处）：`);
  for (const problem of [...new Set(problems)]) console.error('  - ' + problem);
  process.exit(1);
}

const edgeCount = [...graph.values()].reduce((sum, deps) => sum + deps.length, 0);
console.log(`架构检查通过：${files.length} 个源码文件，${edgeCount} 条相对依赖，分层方向正确且无循环依赖`);
