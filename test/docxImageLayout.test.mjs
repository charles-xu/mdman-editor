/**
 * Image paragraphs must be centered and un-indented, whatever the source layout.
 *
 * The regression this guards: a ```mermaid fence (or a standalone image line)
 * placed directly under a list item with no blank line is a Markdown LAZY
 * CONTINUATION - pandoc absorbs it into the list item, so the image paragraph
 * inherits `numPr`/`ilvl` and renders pushed to the right in Word. The centering
 * pass requires a paragraph with a drawing and NO text; the merged paragraph has
 * the list item's text, so the pass skipped it and the image stayed indented.
 *
 * Measured on the real document: 5 of 5 image paragraphs carried list indents.
 * The fix (blank lines + flush-left on the image line) is invisible in the
 * Markdown but decisive in the OOXML, so it is pinned here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const SCRIPTS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'resources',
  'document-pipeline',
  'scripts'
);

// 这些用例走 md2docx 真实导出，需要本机有 pandoc（CI 的 windows-latest 镜像不预装，
// 工作流里会装；本地没装则跳过，与其他 docx 测试保持同一口径）。
const hasPandoc = (() => {
  try { execFileSync('pandoc', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();
const noPandoc = hasPandoc ? false : '未安装 pandoc，跳过真实导出测试';

/** Minimal PNG so pandoc has a real image to embed. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAGQAAAAyCAYAAACqNX6+AAAAJUlEQVR42u3BAQ0AAADCoPdPbQ43oAAAAAAAAAAAAAAAAAAAAOBmQAAB6iM7IwAAAABJRU5ErkJggg==',
  'base64'
);

/** Read one entry out of a docx (a plain zip) without a zip library. */
function docxEntry(file, wanted) {
  const buf = readFileSync(file);
  let i = 0;
  while ((i = buf.indexOf(Buffer.from('PK\x03\x04', 'binary'), i)) !== -1) {
    const nameLen = buf.readUInt16LE(i + 26);
    const extraLen = buf.readUInt16LE(i + 28);
    const name = buf.slice(i + 30, i + 30 + nameLen).toString('utf8');
    const method = buf.readUInt16LE(i + 8);
    const size = buf.readUInt32LE(i + 18);
    const start = i + 30 + nameLen + extraLen;
    const data = buf.slice(start, start + size);
    if (name === wanted) {
      return (method === 0 ? data : zlib.inflateRawSync(data)).toString('utf8');
    }
    i = start + size;
  }
  return null;
}

/** Every paragraph containing a drawing, as its `<w:pPr>` string. */
function imageParagraphs(docxPath) {
  const doc = docxEntry(docxPath, 'word/document.xml') ?? '';
  return [...doc.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)]
    .map(m => m[0])
    .filter(p => /<w:drawing>/.test(p))
    .map(p => ({
      xml: p,
      pPr: (p.match(/<w:pPr>[\s\S]*?<\/w:pPr>/) || [''])[0],
      hasText: /<w:t[^>]*>/.test(p),
    }));
}

function exportDoc(markdown) {
  const dir = mkdtempSync(path.join(tmpdir(), 'mdle-img-'));
  writeFileSync(path.join(dir, 'fig.png'), PNG);
  writeFileSync(path.join(dir, 'doc.mdtxt'), markdown);
  const out = path.join(dir, 'out.docx');
  execFileSync(
    process.execPath,
    [path.join(SCRIPTS, 'md2docx.mjs'), path.join(dir, 'doc.mdtxt'), '-o', out, '--no-style', '--no-mermaid'],
    { stdio: 'pipe' }
  );
  return { dir, out };
}

function assertCentered(paras, label) {
  assert.ok(paras.length > 0, `${label}: 没找到图片段落`);
  for (const p of paras) {
    assert.equal(p.hasText, false, `${label}: 图片段落里混了文字（懒续行把它并进列表项了）`);
    assert.match(p.pPr, /<w:jc w:val="center"\/>/, `${label}: 图片段落没有居中`);
    assert.match(p.pPr, /w:left="0"/, `${label}: 图片段落没有清零缩进`);
    assert.doesNotMatch(p.pPr, /<w:numPr>/, `${label}: 图片段落带着列表编号（说明被吸进列表项了）`);
  }
}

test('独立图片段落：居中 + 零缩进', { skip: noPandoc }, () => {
  const { dir, out } = exportDoc(['# 标题', '', '正文。', '', '![独立图](fig.png)', '', '后面一段。', ''].join('\n'));
  try {
    assertCentered(imageParagraphs(out), '普通独立图');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * The exact shape found in the real document: an indented list item followed by
 * a fence/ image line with NO blank line between them.
 */
test('紧跟在列表项后、中间没有空行的图片：仍然要独立居中', { skip: noPandoc }, () => {
  const md = [
    '# 标题',
    '',
    '- 顶层项',
    '  - 嵌套项',
    '    - 缩进很深的项',
    '![紧跟列表的图](fig.png)',
    '',
    '之后正文。',
    '',
  ].join('\n');
  const { dir, out } = exportDoc(md);
  try {
    assertCentered(imageParagraphs(out), '懒续行图');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mermaid 围栏紧跟列表项（无空行）渲染成的图同样居中', { skip: noPandoc }, () => {
  // 用 --no-mermaid 跳过 Chrome：这里只验证「围栏替换出来的图片行」被摆成独立段落，
  // 渲染本身由 render-mermaid 自己的测试与质量门负责。
  const md = ['# 标题', '', '- 顶层项', '  - 嵌套项', '    - 很深的项', '', '![围栏位置的图](fig.png)', '', '之后。', ''].join('\n');
  const { dir, out } = exportDoc(md);
  try {
    assertCentered(imageParagraphs(out), '围栏位置图');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('行内图（与文字同一行）不被动，也不该被居中', { skip: noPandoc }, () => {
  const md = ['# 标题', '', '这句话里有一张小图 ![行内](fig.png) 后面还有文字。', ''].join('\n');
  const { dir, out } = exportDoc(md);
  try {
    const paras = imageParagraphs(out);
    assert.ok(paras.length > 0, '没找到含行内图的段落');
    // 行内图所在段落有文字，所以不该被居中规则碰过。
    for (const p of paras) {
      if (!p.hasText) continue;
      assert.doesNotMatch(p.pPr, /<w:jc w:val="center"\/>/, '行内图所在的正文段落被居中了，正文会被毁掉');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
