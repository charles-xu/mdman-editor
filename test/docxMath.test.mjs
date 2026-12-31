/**
 * 公式导出：Word 里必须是 OMML 公式，不能留 $...$ / TeX 源文。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = path.join(ROOT, 'resources', 'document-pipeline', 'scripts');
const hasPandoc = spawnSync('pandoc', ['--version'], { stdio: 'ignore', timeout: 15000 }).status === 0;

const { readZip } = await import(
  new URL('../resources/document-pipeline/scripts/lib/zip.mjs', import.meta.url).href
);

test('DOCX 导出：行内与块级公式渲染为 OMML，不留 TeX 源文', { skip: !hasPandoc ? '未安装 pandoc' : false }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mdman-math-'));
  try {
    const md = path.join(dir, 'doc.mdtxt');
    writeFileSync(
      md,
      [
        '# 公式测试',
        '',
        '行内公式 $E = mc^2$ 结束。',
        '',
        '$$',
        '\\int_0^1 x^2 dx = \\frac{1}{3}',
        '$$',
        '',
        '正文。',
        '',
      ].join('\n'),
      'utf8'
    );
    const out = path.join(dir, 'doc.docx');
    const r = spawnSync(
      process.execPath,
      [path.join(SCRIPTS, 'md2docx.mjs'), md, '-o', out, '--no-style', '--no-mermaid', '--no-plantuml', '--json'],
      { encoding: 'utf8', timeout: 90000 }
    );
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const report = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'), r.stdout.lastIndexOf('}') + 1));
    assert.deepEqual(report.warnings, []);
    const parts = readZip(readFileSync(out));
    const xml = parts.get('word/document.xml').toString('utf8');
    const text = [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map(m => m[1]).join('');
    assert.ok((xml.match(/<m:oMath[ >]/g) || []).length >= 2, '应输出至少 2 个 OMML 公式');
    assert.ok(/<m:oMathPara[ >]/.test(xml), '块级公式应包在 m:oMathPara');
    assert.ok(!text.includes('$'), `正文不应残留 $ 标记：${text}`);
    assert.ok(!text.includes('\\frac') && !text.includes('\\int'), `正文不应残留 TeX 源文：${text}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
