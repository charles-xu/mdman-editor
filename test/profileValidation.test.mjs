/**
 * 风格档案的必填校验：`headings` 到底要求什么。
 *
 * 2026-11-29 用户报「导出失败」。根因：校验要求档案里**必须有 1 级标题**，而抽取器
 * 只记录源文档实际用过的级别 —— 一份 `##` 起头的文档抽出来只有 2/3/4 级，于是
 * 自己抽的档案过不了自己的校验，每次导出都是 exit 2。审查时「删掉某个字段看会不会
 * 崩」的实验没覆盖到「源文档本来就没有 1 级」这一真实场景。
 *
 * 守两条：
 *   1. 纯函数层：有任一 1–6 级就通过；一级都没有才报错，且报错行为点名 headings。
 *   2. 端到端：用「只有 2/3 级」的档案真跑一次 md2docx，必须产出成品 ——
 *      这就是用户卡住的那条路径（档案来自用户自己的 docx，不是手搓的理想档案）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = path.join(ROOT, 'resources', 'document-pipeline', 'scripts');

const { validateProfile } = await import(
  new URL('../resources/document-pipeline/scripts/lib/docx-style.mjs', import.meta.url).href
);

/** 一份其余字段齐全、标题级别可替换的档案。 */
function profileWith(headings) {
  return {
    profileVersion: 1,
    name: '测试档案',
    page: { size: 'A4', w: 11906, h: 16838, margins: { top: 1440, right: 1800, bottom: 1440, left: 1800, header: 851, footer: 992, gutter: 0 } },
    body: { fontLatin: 'Calibri', fontEastAsia: '宋体', sizeHalfPt: 24 },
    headings,
    title: { fontEastAsia: '黑体', sizeHalfPt: 44, bold: true, align: 'center' },
  };
}

const H2 = { fontLatin: 'Calibri Light', fontEastAsia: '宋体', sizeHalfPt: 22, bold: true, spacingBefore: 100, spacingAfter: 100, line: 360, lineRule: 'auto' };
const H3 = { ...H2, line: null, lineRule: null };

test('validateProfile：只有 2/3 级标题的档案合法（源文档没有 1 级是正常情况）', () => {
  assert.deepEqual(validateProfile(profileWith({ 2: H2, 3: H3 })), []);
});

test('validateProfile：只有 6 级也合法 —— 只要有一级就够', () => {
  assert.deepEqual(validateProfile(profileWith({ 6: H3 })), []);
});

test('validateProfile：1–6 级一个都没有才报错，并且点名 headings', () => {
  const problems = validateProfile(profileWith({}));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^headings/);
});

test('validateProfile：headings 整个缺失同样报 headings', () => {
  const prof = profileWith({});
  delete prof.headings;
  const problems = validateProfile(prof);
  assert.ok(problems.includes('headings'), `应点名 headings，实际：${problems.join('、')}`);
});

/** 取 docx（zip）里一个部件，走 zlib 解压，不引入额外依赖。 */
function docxEntry(file, wanted) {
  const buf = readFileSync(file);
  let i = 0;
  while (i < buf.length - 4) {
    if (buf.readUInt32LE(i) !== 0x04034b50) { i++; continue; }
    const method = buf.readUInt16LE(i + 8);
    const compSize = buf.readUInt32LE(i + 18);
    const nameLen = buf.readUInt16LE(i + 26);
    const extraLen = buf.readUInt16LE(i + 28);
    const name = buf.toString('utf8', i + 30, i + 30 + nameLen);
    const dataStart = i + 30 + nameLen + extraLen;
    if (name === wanted) {
      const data = buf.subarray(dataStart, dataStart + compSize);
      return (method === 0 ? data : zlib.inflateRawSync(data)).toString('utf8');
    }
    i = dataStart + compSize;
  }
  return null;
}

const DOC = ['# 封面标题', '', '正文第一段，用来占位。', '', '## 1 背景', '', '正文。', '', '### 1.1 细节', '', '正文。', ''].join('\n');

const hasPandoc = (() => {
  try { execFileSync('pandoc', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

test('端到端：只有 2/3 级标题的档案能真导出，且它写的标题样式落进成品', { skip: hasPandoc ? false : '未安装 pandoc，跳过真实导出测试' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mdle-headings-'));
  try {
    const md = path.join(dir, 'doc.mdtxt');
    writeFileSync(md, DOC);
    const prof = path.join(dir, 'doc.style.json');
    writeFileSync(prof, JSON.stringify(profileWith({ 2: H2, 3: H3 }), null, 2));
    const out = path.join(dir, 'out.docx');
    execFileSync(
      process.execPath,
      [path.join(SCRIPTS, 'md2docx.mjs'), md, '-o', out, '--no-mermaid', '--style=' + prof],
      { stdio: 'pipe' },
    );
    assert.ok(existsSync(out), '应产出 docx —— 这条路径以前在 validateProfile 就 exit 2');
    const styles = docxEntry(out, 'word/styles.xml');
    assert.ok(styles, '成品里应有 styles.xml');
    // 档案给的 2 级字号（22 = 11pt）必须落进 Word 的 Heading2 样式
    const heading2 = (styles.match(/<w:style [^>]*w:styleId="Heading2"[^>]*>[\s\S]*?<\/w:style>/) || [])[0];
    assert.ok(heading2, '成品里应有 Heading2 样式');
    assert.match(heading2, /<w:sz w:val="22"/, `Heading2 应取档案字号 22：${heading2}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});