// scripts/build-reference.mjs —— 用风格档案生成 Word 模板（reference.docx）
// 用法: node build-reference.mjs <档案.style.json> [-o reference.docx] [--base 模板.docx]
// 不给 -o 时输出到 build/reference-<hash>.docx（md2docx 会自动缓存到这里）。
// （取值的选项两种写法都认：`--base=x` 与 `--base x`；见 lib/args.mjs）
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyProfile, TEMPLATE_REV } from './lib/docx-style.mjs';
import { readZip } from './lib/zip.mjs';
import { parseArgs, strOpt, assertNoBare } from './lib/args.mjs';
const R = (s, f = '') => new RegExp(s, f);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.dirname(HERE);
const { pos, opt, bare } = parseArgs(process.argv.slice(2), 'build-reference.mjs');
assertNoBare(bare, 'build-reference.mjs');
const profilePath = pos[0];
if (!profilePath || !fs.existsSync(profilePath)) { console.error('用法: node build-reference.mjs <档案.style.json> [-o reference.docx]'); process.exit(2); }

const profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
if (profile.profileVersion !== 1) console.error('⚠ profileVersion 不是 1，按现有字段尽力处理');

// 基准模板：--base > 已有 templates/reference.docx > pandoc 默认
let base = opt.base;
if (!base) {
  base = path.join(SKILL, 'templates', 'reference.docx');
  if (!fs.existsSync(base)) {
    const tmp = path.join(SKILL, 'templates', 'reference.docx');
    fs.mkdirSync(path.dirname(tmp), { recursive: true });
    const r = spawnSync('pandoc', ['--print-default-data-file', 'reference.docx'], { maxBuffer: 1 << 26 });
    if (r.status !== 0) { console.error('取 pandoc 默认模板失败'); process.exit(1); }
    fs.writeFileSync(tmp, r.stdout);
  }
}

const hash = crypto.createHash('sha1').update(fs.readFileSync(profilePath, 'utf8') + '\nrev=' + TEMPLATE_REV).digest('hex').slice(0, 10);
const out = path.resolve(opt.out || path.join(process.cwd(), 'build', `reference-${hash}.docx`));
fs.mkdirSync(path.dirname(out), { recursive: true });

// 档案缺字段时 applyProfile 会抛（自带具名清单）。这里捕获后 exit 2 并原样打印，
// 而不是让栈把消息冲掉：调用方（md2docx / 扩展）要能一眼看出「是档案缺字段」，
// 不是「脚本崩了」。这条路径以前是 TypeError → 上层只打印一句「退回默认模板」→
// 用户拿到样式全丢的成品还以为成功。
let res;
try {
  res = applyProfile(base, profile, out);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
}

// 自检：模板本身得是合法 OPC，否则 pandoc 会在转换时才报错、难定位
const back = readZip(fs.readFileSync(out));
const dxml = back.get('word/document.xml').toString('utf8');
const sxml = back.get('word/styles.xml').toString('utf8');
const problems = [];
if ((dxml.match(/<w:sectPr/g) || []).length !== (dxml.match(/<\/w:sectPr>/g) || []).length) problems.push('sectPr 标签丌平衡');
if (dxml.includes('$1') || sxml.includes('$1')) problems.push('替换里残留了 $1 字面量');
if (!R('<w:pgSz[^>]*w:w="' + profile.page.w + '"').test(dxml)) problems.push('pgSz 没写进去');
for (const id of ['Heading1', 'Heading2', 'Heading3', 'BodyText']) if (!R('w:styleId="' + id + '"').test(sxml)) problems.push('模板缺少样式 ' + id);

console.log(JSON.stringify({ out, profile: profilePath, profileHash: hash, bytes: res.bytes, patchedStyles: res.touched, selfCheck: problems.length ? problems : 'OK' }, null, 1));
if (problems.length) process.exit(1);
