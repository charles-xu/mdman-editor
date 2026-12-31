/**
 * 导出 Word：脚注字号必须比正文小一档。
 *
 * pandoc 默认模板的 FootnoteText 只是 basedOn Normal、不写字号，于是脚注和正文
 * 一样大（实测导出件里同为 10.5pt），看起来「脚注比正文还大」。Word 惯例是脚注
 * 小一档：正文 12pt（24）→ 脚注 10.5pt（21），正文 10.5pt（21）→ 脚注 9pt（18）。
 *
 * 三条路径都要验：出厂模板（make-reference）、风格档案（applyProfile）、
 * 版式覆盖（style-override 的 --body-size 也不能把脚注拉回正文大小）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZip } from '../resources/document-pipeline/scripts/lib/zip.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = path.join(ROOT, 'resources', 'document-pipeline', 'scripts');
const TEMPLATE = path.join(ROOT, 'resources', 'document-pipeline', 'templates', 'reference.docx');

const hasPandoc = (() => {
  try { execFileSync('pandoc', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

const styleBlock = (styles, id) => {
  const at = styles.indexOf(`w:styleId="${id}"`);
  if (at < 0) return null;
  const start = styles.lastIndexOf('<w:style', at);
  const end = styles.indexOf('</w:style>', at);
  return end < 0 ? null : styles.slice(start, end + '</w:style>'.length);
};
const sizeOf = (styles, id) => (styleBlock(styles, id)?.match(/<w:sz w:val="(\d+)"/) || [])[1];


test('footnoteSizeOf：脚注字号由正文字号推导（小一档，不写死）', async () => {
  const { footnoteSizeOf } = await import('../resources/document-pipeline/scripts/lib/docx-style.mjs');
  assert.equal(footnoteSizeOf(24), 21, '小四 12pt → 五号 10.5pt');
  assert.equal(footnoteSizeOf(21), 18, '五号 10.5pt → 小五 9pt');
  assert.equal(footnoteSizeOf(28), 25, '四号 14pt → 12.5pt');
  assert.equal(footnoteSizeOf(32), 29, '三号 16pt → 14.5pt');
  // 任意自定义字号也必须严格小于正文
  for (const body of [16, 18, 20, 22, 23, 26, 30, 36, 44, 48]) {
    const foot = footnoteSizeOf(body);
    assert.ok(foot > 0 && foot < body, `正文 ${body} 的脚注应小于正文且为正，实际 ${foot}`);
    assert.ok(foot >= 12, `脚注字号不低于 6pt 下限：${foot}`);
  }
  // 极小字号有下限，不会算出 0（0 会让 Word 静默回退默认字号）
  assert.equal(footnoteSizeOf(8), 12);
  assert.equal(footnoteSizeOf(0), 21);
});

test('模板：make-reference --size 改变正文时，脚注字号跟着推导', { skip: hasPandoc ? false : '未安装 pandoc' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mdle-foot-tpl-'));
  try {
    const sizes = [[21, '18'], [24, '21'], [28, '25'], [32, '29']];
    for (const [bodySize, footSize] of sizes) {
      const out = path.join(dir, 'ref-' + bodySize + '.docx');
      execFileSync(process.execPath, [path.join(SCRIPTS, 'make-reference.mjs'), '--out=' + out, '--size=' + bodySize], { stdio: 'pipe' });
      const styles = readZip(readFileSync(out)).get('word/styles.xml').toString('utf8');
      assert.equal(sizeOf(styles, 'FootnoteText'), footSize, `正文 ${bodySize} 的半磅 → 脚注应为 ${footSize}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('成品：默认模板 + 正文 10.5pt 时脚注字号是 9pt（18）', { skip: hasPandoc ? false : '未安装 pandoc' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mdle-foot-'));
  const md = path.join(dir, 'd.mdtxt');
  const out = path.join(dir, 'd.docx');
  writeFileSync(md, '# 标题\n\n正文[^1]。\n\n[^1]: 批注正文。\n');
  try {
    execFileSync(process.execPath, [path.join(SCRIPTS, 'md2docx.mjs'), md, '-o', out, '--no-mermaid', '--no-style'], { stdio: 'pipe' });
    const styles = readZip(readFileSync(out)).get('word/styles.xml').toString('utf8');
    const dd = (styles.match(/<w:docDefaults>[\s\S]*?<\/w:docDefaults>/) || [''])[0];
    assert.equal((dd.match(/<w:sz w:val="(\d+)"/) || [])[1], '24');
    assert.equal(sizeOf(styles, 'FootnoteText'), '21', '默认 12pt 正文下脚注应小一档为 10.5pt');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('成品：--body-size 覆盖正文字号时，脚注跟着缩一档而不是拉平', { skip: hasPandoc ? false : '未安装 pandoc' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mdle-foot-'));
  const md = path.join(dir, 'd.mdtxt');
  const out = path.join(dir, 'd.docx');
  writeFileSync(md, '# 标题\n\n正文[^1]。\n\n[^1]: 批注正文。\n');
  try {
    execFileSync(process.execPath, [path.join(SCRIPTS, 'md2docx.mjs'), md, '-o', out, '--no-mermaid', '--no-style', '--body-size=21'], { stdio: 'pipe' });
    const styles = readZip(readFileSync(out)).get('word/styles.xml').toString('utf8');
    assert.equal(sizeOf(styles, 'BodyText'), '21');
    assert.equal(sizeOf(styles, 'FootnoteText'), '18', '正文 21 时脚注应为 18（9pt）');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('成品：风格档案正文 21 时脚注字号也是 18', { skip: hasPandoc ? false : '未安装 pandoc' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mdle-foot-'));
  const md = path.join(dir, 'd.mdtxt');
  const profile = path.join(dir, 'd.style.json');
  const out = path.join(dir, 'd.docx');
  writeFileSync(md, '# 标题\n\n正文[^1]。\n\n[^1]: 批注正文。\n');
  writeFileSync(profile, JSON.stringify({
    profileVersion: 1,
    page: { size: 'A4', w: 11906, h: 16838, margins: { top: 1440, right: 1440, bottom: 1440, left: 1440, header: 720, footer: 720, gutter: 0 } },
    body: { fontLatin: 'Calibri', fontEastAsia: '宋体', sizeHalfPt: 21, color: '000000', spacingBefore: 0, spacingAfter: 0, line: 240, lineRule: 'auto' },
    headings: { 1: { fontLatin: 'Calibri', fontEastAsia: '黑体', sizeHalfPt: 32, bold: true, color: '000000', spacingBefore: 0, spacingAfter: 0, line: 240, lineRule: 'auto', align: null } },
    title: { fontEastAsia: '黑体', sizeHalfPt: 44, bold: true, align: 'center' },
  }));
  try {
    execFileSync(process.execPath, [path.join(SCRIPTS, 'md2docx.mjs'), md, '-o', out, '--no-mermaid', '--style=' + profile], { stdio: 'pipe' });
    const styles = readZip(readFileSync(out)).get('word/styles.xml').toString('utf8');
    assert.equal(sizeOf(styles, 'BodyText'), '21');
    assert.equal(sizeOf(styles, 'FootnoteText'), '18');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
