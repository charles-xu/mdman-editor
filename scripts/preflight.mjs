// scripts/preflight.mjs —— 提交前预检（每次提交必须全绿）
//
// 四道关卡，任何一道失败都不该提交：
//   1. 发布构建 + 产物体检：vendor 与依赖同版、dist 体积/文件数预算、重复依赖版本
//   2. 用例全绿：npm test（单测 + 宿主 smoke）
//   3. 隐私检查：scripts/check-privacy.mjs
//   4. 暂存区卫生：debugger / .only / src 里的 console.log / 空白错误
//
// 用法：npm run preflight（git hook .githooks/pre-commit 会自动调用；别用 --no-verify 绕过）
// 注意：测试跑的是压缩后的发布产物，和真正发出去的包一致。
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;
const failures = [];

function stage(title) {
  console.log(`\n━━ ${title} ━━`);
}

function run(label, cmd, args) {
  stage(label);
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    // npm 在 Windows 上是 npm.cmd，必须走 shell；node 直接起进程，避免带空格的路径被拆开
    shell: cmd === 'npm' && process.platform === 'win32',
  });
  if (r.status !== 0) {
    failures.push(label);
    return false;
  }
  return true;
}

// ---- 1. 发布构建 + 产物体检 ------------------------------------------------
run('发布构建 + 产物体检（vendor 同步 / 体积预算 / 重复依赖）', 'npm', ['run', 'build:release']);

// ---- 2. 用例全绿 ------------------------------------------------------------
run('用例全绿（npm test）', 'npm', ['test']);

// ---- 3. 隐私检查 ------------------------------------------------------------
run('隐私检查', NODE, ['scripts/check-privacy.mjs']);

// ---- 4. 暂存区卫生 ----------------------------------------------------------
stage('暂存区卫生（调试残留 / 空白错误）');
{
  const git = (args) =>
    execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const staged = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR'])
    .split(/\r?\n/)
    .filter(Boolean);

  if (staged.length === 0) {
    console.log('暂存区为空，跳过（未暂存任何改动）');
  } else {
    const hygiene = [];
    // 空白错误（行尾空格、文件末尾缺换行等）
    try {
      git(['diff', '--cached', '--check']);
    } catch (e) {
      const out = (e.stdout || e.stderr || '').toString().trim();
      if (out) hygiene.push('空白错误（git diff --check）：\n' + out);
    }
    // 只看新增行，按文件类型施加不同规则
    const diff = git(['diff', '--cached', '-U0', '--no-color']);
    let current = '';
    for (const line of diff.split(/\r?\n/)) {
      if (line.startsWith('+++ b/')) {
        current = line.slice(6);
        continue;
      }
      if (!line.startsWith('+') || line.startsWith('+++')) continue;
      const added = line.slice(1);
      const where = current;
      // 只查会进运行时的源码与测试；scripts/ 下的检查脚本自身会提到这些词（比如本文件）
      if (/^(src|test)\//.test(where) && /\bdebugger\b/.test(added)) {
        hygiene.push(`${where}: 调试残留 debugger → ${added.trim().slice(0, 100)}`);
      }
      if (/\.(only)\(/.test(added) && /test|spec/i.test(where)) {
        hygiene.push(`${where}: 测试残留 .only → ${added.trim().slice(0, 100)}`);
      }
      if (/^src\//.test(where) && /console\.(log|debug)\(/.test(added)) {
        hygiene.push(`${where}: src 里有调试输出 → ${added.trim().slice(0, 100)}`);
      }
      if (/\b(TODO|FIXME|XXX)\b/.test(added)) {
        console.log(`  ⚠ ${where}: 留下待办标记 → ${added.trim().slice(0, 100)}`);
      }
    }
    if (hygiene.length) {
      for (const h of hygiene) console.error('  ✗ ' + h);
      failures.push('暂存区卫生');
    } else {
      console.log(`暂存区卫生通过：${staged.length} 个暂存文件，无调试残留与空白错误`);
    }
  }
}

// ---- 汇总 ------------------------------------------------------------------
if (failures.length) {
  console.error(`\n✗ 提交前预检未通过：${failures.join('；')}`);
  console.error('  修完再提交；不要用 git commit --no-verify 绕过。');
  process.exit(1);
}
console.log('\n✓ 提交前预检全部通过：用例、隐私、冗余、代码卫生');
