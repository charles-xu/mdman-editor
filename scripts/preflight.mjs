// scripts/preflight.mjs —— 提交前预检（每次提交必须全绿）
//
// 六道关卡，任何一道失败都不该提交：
//   1. 发布构建 + 产物体检：vendor 与依赖同版、dist 体积/文件数预算、重复依赖版本
//   2. 类型与未使用符号：tsc --noEmit（noUnusedLocals / noUnusedParameters）
//   3. 架构检查：分层依赖方向正确、相对 import 无循环依赖
//   4. 用例全绿：npm test（单测 + 宿主 smoke）
//   5. 隐私检查：本机路径 / 主机名 / 用户名 / IP / 邮箱 / 手机号 / 身份证号 / 令牌 / 禁止入库文件
//   6. 变更卫生：debugger / .only / 调试输出 / 空白错误 / 注释变更历史 / 注释掉的代码 / 重复注释与重复行
//
// 用法：npm run preflight（git hook .githooks/pre-commit 会自动调用；别用 --no-verify 绕过）
// 注意：测试跑的是压缩后的发布产物，和真正发出去的包一致。
// 提交前还应人工过一遍变更 diff：架构清晰简洁、无死代码与重复逻辑；自动化只兜住可判定的规则。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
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

// ---- 2. 类型与未使用符号 ----------------------------------------------------
run('类型与未使用符号检查（tsc --noEmit）', 'npm', ['run', 'typecheck']);

// ---- 3. 架构检查 ------------------------------------------------------------
run('架构检查（分层依赖 / 循环依赖）', NODE, ['scripts/check-architecture.mjs']);

// ---- 4. 用例全绿 ------------------------------------------------------------
run('用例全绿（npm test）', 'npm', ['test']);

// ---- 5. 隐私检查 ------------------------------------------------------------
run('隐私检查（本机信息 / 个人敏感信息 / 令牌）', NODE, ['scripts/check-privacy.mjs']);

// ---- 6. 变更卫生 ------------------------------------------------------------
stage('变更卫生（调试残留 / 空白错误 / 注释历史 / 冗余注释）');
{
  const git = (args) =>
    execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });

  const staged = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR'])
    .split(/\r?\n/)
    .filter(Boolean);
  const useStaged = staged.length > 0;
  const untracked = useStaged
    ? []
    : git(['ls-files', '--others', '--exclude-standard'])
        .split(/\r?\n/)
        .filter(Boolean);

  const hygiene = [];
  const addedByFile = new Map();
  const addLine = (file, line, text) => {
    if (!addedByFile.has(file)) addedByFile.set(file, []);
    addedByFile.get(file).push({ line, text });
  };

  if (useStaged || untracked.length > 0 || git(['diff', '--name-only']).trim()) {
    // 空白错误（行尾空格、文件末尾缺换行等）
    try {
      git(useStaged ? ['diff', '--cached', '--check'] : ['diff', '--check']);
    } catch (e) {
      const out = (e.stdout || e.stderr || '').toString().trim();
      if (out) hygiene.push('空白错误（git diff --check）：\n' + out);
    }

    const diff = git(useStaged ? ['diff', '--cached', '-U0', '--no-color'] : ['diff', '-U0', '--no-color']);
    let current = '';
    let newLine = 0;
    for (const raw of diff.split(/\r?\n/)) {
      if (raw.startsWith('+++ b/')) {
        current = raw.slice(6);
        if (!addedByFile.has(current)) addedByFile.set(current, []);
        continue;
      }
      const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hunk) {
        newLine = Number(hunk[1]);
        continue;
      }
      if (raw.startsWith('+') && !raw.startsWith('+++')) {
        addLine(current, newLine, raw.slice(1));
        newLine += 1;
      } else if (raw.startsWith(' ')) {
        newLine += 1;
      }
    }

    // 未暂存的新文件不在 git diff 里：整份文件按新增行检查。
    for (const file of untracked) {
      let text;
      try {
        text = fs.readFileSync(path.join(ROOT, file), 'utf8');
      } catch {
        continue;
      }
      if (text.includes('\0')) continue;
      if (text.length > 0 && !text.endsWith('\n')) {
        hygiene.push(`${file}: 文件末尾缺少换行`);
      }
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (/[ \t]+$/.test(lines[i])) hygiene.push(`${file}:${i + 1}: 行尾空白`);
        addLine(file, i + 1, lines[i]);
      }
    }
  }

  const COMMENT_SCOPE = /^(?:src|test|scripts)\/.*\.(?:ts|mjs|js|css)$/;
  const COMMENT_HISTORY_RE =
    /曾经|原来(?:的|是|写|用|有)|原本|旧版|旧实现|旧逻辑|旧代码|旧行为|旧方案|上一版|老版本|此前|后来|已改为|已改成|已移除|已删除|已修复|修复了|回归|重做|替换了|用户反馈|用户报|用户要求|本轮|本次|历史上|之前(?:是|写|用|的|版本)|\bused to\b|\bpreviously\b|\bold (?:implementation|version|behaviou?r|code|logic|order|guard|path)\b|\bwas (?:changed|removed|replaced|renamed|fixed)\b|\banymore\b|\bhistorically\b|\bthis (?:change|fix|patch|commit|round)\b|\bregression\b|\bno longer\b|\bchanged from\b|\breplaced (?:the|by)\b/i;
  const COMMENTED_CODE_RE =
    /^(?:const|let|var)\s+[\w$]+\s*=|^(?:function|class|interface)\s+\w+|^import\s+.*\bfrom\s+['"]|^export\s+(?:default|const|function|class|type|interface)\b|^return(?:\s*;|\s+.*;)$|^if\s*\(|^for\s*\(|^while\s*\(|^switch\s*\(|^console\.\w+\(|^debugger\b|^[\w$.]+\([^)]*\);$/;
  const extractComment = (line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('//')) return trimmed.slice(2);
    if (trimmed.startsWith('/*')) return trimmed.slice(2);
    if (trimmed.startsWith('*')) return trimmed.slice(1);
    const idx = line.indexOf('//');
    if (idx <= 0) return null;
    const before = line.slice(0, idx);
    const quotes = (before.match(/['"`]/g) ?? []).length;
    if (quotes % 2 === 0 && line[idx - 1] !== ':' && line[idx - 1] !== '/') return line.slice(idx + 2);
    return null;
  };

  for (const [file, lines] of addedByFile) {
    const inCommentScope = COMMENT_SCOPE.test(file);
    let lastComment;
    let lastCode;
    for (const { line, text: added } of lines) {
      const where = line > 0 ? `${file}:${line}` : file;
      const snippet = added.trim().slice(0, 100);
      if (/^(src|test)\//.test(file) && /\bdebugger\b/.test(added)) {
        hygiene.push(`${where}: 调试残留 debugger → ${snippet}`);
      }
      if (/\.(only)\(/.test(added) && /test|spec/i.test(file)) {
        hygiene.push(`${where}: 测试残留 .only → ${snippet}`);
      }
      if (/^src\//.test(file) && /console\.(log|debug)\(/.test(added)) {
        hygiene.push(`${where}: src 里有调试输出 → ${snippet}`);
      }
      if (file !== 'scripts/preflight.mjs' && /\b(TODO|FIXME|XXX)\b/.test(added)) {
        console.log(`  ⚠ ${where}: 留下待办标记 → ${snippet}`);
      }
      if (!inCommentScope) continue;

      const comment = extractComment(added);
      if (comment !== null) {
        const text = comment.trim();
        const history = text.match(COMMENT_HISTORY_RE);
        if (history) {
          hygiene.push(`${where}: 注释记录变更历史（${history[0]}）→ ${snippet}`);
        }
        if (COMMENTED_CODE_RE.test(text)) {
          hygiene.push(`${where}: 注释掉的代码 → ${snippet}`);
        }
        const norm = text.replace(/[\s*\/=#-]+/g, '');
        if (lastComment && line === lastComment.line + 1 && norm.length >= 4 && norm === lastComment.norm) {
          hygiene.push(`${where}: 相邻重复注释 → ${snippet}`);
        }
        lastComment = { line, norm };
        lastCode = undefined;
        continue;
      }
      lastComment = undefined;
      const codeNorm = added.trim();
      if (codeNorm.length >= 16 && !/^[}\]);,]+$/.test(codeNorm)) {
        if (lastCode && line === lastCode.line + 1 && codeNorm === lastCode.text) {
          hygiene.push(`${where}: 相邻重复代码行 → ${snippet}`);
        }
        lastCode = { line, text: codeNorm };
      } else {
        lastCode = undefined;
      }
    }
  }

  const changelogHeadings = (addedByFile.get('CHANGELOG.md') ?? []).filter(({ text }) => /^###\s/.test(text));
  if (changelogHeadings.length > 1) {
    hygiene.push(
      `CHANGELOG.md: 本次新增了 ${changelogHeadings.length} 个 ### 标题，请合并成本次提交的一条最终记录（只写最终行为，不保留中间修正）`
    );
  }

  if (addedByFile.size === 0) {
    console.log('没有待检查的改动，跳过');
  } else if (hygiene.length) {
    for (const item of hygiene) console.error('  ✗ ' + item);
    failures.push('变更卫生');
  } else {
    console.log(`变更卫生通过：${addedByFile.size} 个改动文件，无调试残留、空白错误、注释变更历史或冗余注释`);
  }
}

// ---- 汇总 ------------------------------------------------------------------
if (failures.length) {
  console.error(`\n✗ 提交前预检未通过：${failures.join('；')}`);
  console.error('  修完再提交；不要用 git commit --no-verify 绕过。');
  process.exit(1);
}
console.log('\n✓ 提交前预检全部通过：构建、类型、架构、用例、隐私、冗余与代码卫生');
