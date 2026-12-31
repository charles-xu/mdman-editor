// scripts/check-privacy.mjs —— 隐私检查：本机路径 / 主机名 / 用户名 / IP / 邮箱 / 手机号 / 身份证号 / 令牌 / 不该入库的文件
//
// 提交前预检的一环（scripts/preflight.mjs 调用），也可以单独跑：npm run check:privacy
// 扫描范围：所有已跟踪 + 未跟踪但未被 .gitignore 忽略的文件（也就是“可能被提交的东西”）。
// 之所以做成脚本而不是靠人看：0.9.6 体检时人工翻过一遍 199 个文件，但下次很容易忘；
// 而本机用户目录、私有邮箱、误入的 .workbuddy-ai 这类东西一旦进了 git 历史就洗不掉。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 二进制 / 大体积第三方产物不做文本扫描（vendor 的 mermaid.min.js 是上游文件，单独放行）
const BINARY_EXT = /\.(png|jpe?g|gif|ico|webp|woff2?|ttf|otf|eot|docx|vsix|zip|gz|tgz|pdf|mp4|mov)$/i;
const SKIP_FILES = new Set(['resources/document-pipeline/vendor/mermaid.min.js']);

const ALLOWED_EMAIL_DOMAINS = /@(example\.(com|org|net)|users\.noreply\.github\.com)$/i;

const user = os.userInfo().username;
const host = os.hostname();
const escapeRe = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const validChineseId = value => {
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const checks = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];
  const sum = weights.reduce((acc, weight, index) => acc + Number(value[index]) * weight, 0);
  return checks[sum % 11] === value[17].toUpperCase();
};
const rules = [
  {
    name: '本机绝对路径',
    re: /(?:[A-Za-z]:[\\/]+(?:Users|Documents and Settings)[\\/]+|\/Users\/[A-Za-z][^/\s"'`]*\/|\/home\/[A-Za-z0-9._-]+\/|\/mnt\/[a-z]\/Users\/[^/\s]+\/|[A-Za-z]:[\\/]+project[\\/]+|AppData[\\/]+Local[\\/]+)/i,
  },
  ...(user && user.length >= 4
    ? [{ name: '当前系统用户名', re: new RegExp(`(^|[^A-Za-z0-9])${escapeRe(user)}([^A-Za-z0-9]|$)`, 'i') }]
    : []),
  ...(host && host.length >= 4
    ? [{ name: '当前主机名', re: new RegExp(`(^|[^A-Za-z0-9-])${escapeRe(host)}([^A-Za-z0-9-]|$)`, 'i') }]
    : []),
  {
    name: 'IP 地址',
    re: /(?<![\d.])(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?![\d.])/,
    // 回环（127.x）与未指定地址（0.0.0.0）是代码里的合法常量，例如 render-mermaid 连本机
    // Chrome 调试端口；局域网 / 公网 IP 都算泄露（暴露内网拓扑或服务器位置）。
    allow: (m) => /^(?:127\.|0\.0\.0\.0$)/.test(m[0]),
  },
  {
    name: 'IPv6 地址',
    re: /\b(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}\b|\b(?:[0-9a-fA-F]{1,4}:){1,7}:(?:[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{1,4})*)?\b/,
    allow: (m) => m[0] === '::1' || m[0] === '::',
  },
  {
    name: '邮箱地址',
    re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
    allow: (m) => ALLOWED_EMAIL_DOMAINS.test(m[0]),
  },
  {
    name: '手机号',
    re: /(?<!\d)1[3-9]\d{9}(?!\d)/,
  },
  {
    name: '身份证号',
    re: /(?<![0-9A-Za-z])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9A-Za-z])/,
    allow: m => !validChineseId(m[0]),
  },
  {
    name: '令牌 / 私钥',
    re: /\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  },
];

const FORBIDDEN_PATHS = [
  { re: /^\.workbuddy-ai\//, why: '工作区记忆目录不应入库' },
  { re: /(^|\/)node_modules\//, why: 'node_modules 不应入库' },
  { re: /^\.vscode-test\//, why: 'VS Code 测试缓存不应入库' },
  { re: /^dist\//, why: 'dist 是构建产物，不应入库' },
  { re: /\.(log|tmp|vsix)$/i, why: '调试/打包残留不应入库' },
];

const problems = [];
const listFiles = () =>
  execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean);

const files = listFiles();
let scanned = 0;

for (const rel of files) {
  for (const f of FORBIDDEN_PATHS) {
    if (f.re.test(rel)) problems.push(`${rel}: 不该入库（${f.why}）`);
  }
  if (BINARY_EXT.test(rel) || SKIP_FILES.has(rel)) continue;
  let text;
  try {
    text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  } catch {
    continue; // 文件被删 / 无权限
  }
  if (text.includes('\0')) continue; // 二进制
  scanned++;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of rules) {
      const m = line.match(rule.re);
      if (!m || (rule.allow && rule.allow(m))) continue;
      const snippet = line.trim().slice(0, 120);
      problems.push(`${rel}:${i + 1}: ${rule.name} → ${snippet}`);
      break; // 一行只报第一条，避免噪音
    }
  }
}

// 打包防线：记忆目录必须被 .vscodeignore 排除，否则会被 vsce 打进 vsix
const vscodeignorePath = path.join(ROOT, '.vscodeignore');
const vscodeignore = fs.existsSync(vscodeignorePath) ? fs.readFileSync(vscodeignorePath, 'utf8') : '';
if (!/^\.workbuddy-ai\/\*\*/m.test(vscodeignore)) {
  problems.push('.vscodeignore 缺少 `.workbuddy-ai/**` 规则，打包时会把工作区记忆带进 vsix');
}

if (problems.length) {
  console.error(`隐私检查未通过（${problems.length} 处）：`);
  for (const p of problems.slice(0, 30)) console.error('  - ' + p);
  if (problems.length > 30) console.error(`  ……还有 ${problems.length - 30} 处`);
  process.exit(1);
}
console.log(`隐私检查通过：扫描 ${scanned} 个文本文件，未发现本机路径 / 主机名 / 用户名 / IP / 邮箱 / 手机号 / 身份证号 / 令牌，无禁止入库文件`);
