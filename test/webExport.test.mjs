import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = path.join(ROOT, 'resources', 'document-pipeline', 'scripts');

const {
  buildWebExportArgs,
  buildPdfExportArgs,
  defaultWebOutputPath,
  defaultPdfOutputPath,
  parseWebExportReport,
} = await import('../dist/test/webExportCore.js');

test('默认输出路径：同目录同名，后缀分别为 .html / .epub', () => {
  assert.equal(defaultWebOutputPath('D:/docs/说明.md', 'html'), 'D:/docs/说明.html');
  assert.equal(defaultWebOutputPath('D:/docs/说明.mdtxt', 'epub'), 'D:/docs/说明.epub');
});

test('导出参数：选对应脚本，带上输出路径与 --json', () => {
  const base = { scriptsDir: '/ext/resources/document-pipeline/scripts', markdownPath: '/docs/a.md', outputPath: '/docs/a.out' };
  const html = buildWebExportArgs('html', base);
  assert.equal(html[0], `${base.scriptsDir}/md2html.mjs`);
  assert.deepEqual(html.slice(1), ['/docs/a.md', '-o', '/docs/a.out', '--json']);
  const epub = buildWebExportArgs('epub', base);
  assert.equal(epub[0], `${base.scriptsDir}/md2epub.mjs`);
  assert.deepEqual(epub.slice(1), ['/docs/a.md', '-o', '/docs/a.out', '--json']);
});

test('报告解析：成功时读出计数与警告；失败时保留错误原因', () => {
  const ok = parseWebExportReport(
    '前置日志\n' + JSON.stringify({
      ok: true,
      format: 'epub',
      out: '/docs/a.epub',
      title: '测试文档',
      source: { headings: 2, tables: 1, mermaid: 1, pageBreaks: 1 },
      output: { headings: 2, tables: 1, images: 2, xhtml: 3, entries: 9, bytes: 1234 },
      warnings: ['示例警告'],
    }) + '\n',
    '',
    0,
    '/docs/a.epub',
    'epub'
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.title, '测试文档');
  assert.equal(ok.source.mermaid, 1);
  assert.equal(ok.output.images, 2);
  assert.equal(ok.output.xhtml, 3);
  assert.deepEqual(ok.warnings, ['示例警告']);

  const failed = parseWebExportReport('', 'mermaid 渲染失败', 1, '/docs/a.html', 'html');
  assert.equal(failed.ok, false);
  assert.match(failed.error, /mermaid 渲染失败/);

  const broken = parseWebExportReport('not json', '', 0, '/docs/a.html', 'html');
  assert.equal(broken.ok, false);
  assert.match(broken.error, /没有输出 JSON 报告|解析导出报告失败/);
});

const hasPandoc = spawnSync('pandoc', ['--version'], { stdio: 'ignore', timeout: 15000 }).status === 0;

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

function makeSample() {
  const dir = mkdtempSync(path.join(tmpdir(), 'mdman-web-export-'));
  mkdirSync(path.join(dir, 'assets'));
  writeFileSync(path.join(dir, 'assets', 'pic.png'), PNG);
  const md = path.join(dir, 'doc.mdtxt');
  writeFileSync(
    md,
    [
      '---',
      'title: 测试文档',
      'author: 张三',
      '---',
      '',
      '# 第一章',
      '',
      '正文 **粗体** 与公式 $x^2$。',
      '',
      '$$',
      '\\frac{1}{3}',
      '$$',
      '',
      '[toc]',
      '',
      '## 第二节',
      '',
      '| 字段 | 说明 |',
      '| --- | --- |',
      '| id | 主键 |',
      '',
      '![示例图](assets/pic.png)',
      '',
      '图: 示例图',
      '',
      '<!-- pagebreak -->',
      '',
      '见 {{图:示例图}}。',
      '',
    ].join('\n'),
    'utf8'
  );
  return { dir, md };
}

test('端到端：HTML 单文件自包含（TOC 锚点、MathML、图片内嵌、分页）', { skip: !hasPandoc }, () => {
  const { dir, md } = makeSample();
  try {
    const out = path.join(dir, 'doc.html');
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'md2html.mjs'), md, '-o', out, '--json'], {
      encoding: 'utf8',
      timeout: 60000,
    });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const report = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'), r.stdout.lastIndexOf('}') + 1));
    assert.equal(report.ok, true);
    assert.equal(report.format, 'html');
    assert.equal(report.title, '测试文档');
    assert.deepEqual(report.warnings, []);
    assert.equal(report.source.pageBreaks, 1);

    const html = readFileSync(out, 'utf8');
    for (const needle of [
      '<title>测试文档</title>',
      '<span id="sec-1"></span>',
      '<span id="sec-2"></span>',
      'href="#sec-1"',
      '<math',
      'data:image/png;base64,',
      'class="page-break"',
      '图: 示例图',
    ]) {
      assert.ok(html.includes(needle), `HTML 缺少片段：${needle}`);
    }
    // pandoc 各版本给 <math> 写属性的顺序不同，按属性本身断言而不依赖固定顺序。
    assert.match(html, /<math\b[^>]*\bdisplay="block"/, '块级公式应输出为 display="block" 的 MathML');
    assert.ok(!/src="assets\//.test(html), '图片必须内嵌为 data URI');
    assert.ok(!/<img[^>]+src="(?!data:)/.test(html), '不应存在未内嵌的 img');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('端到端：EPUB 3 含 mimetype / OPF / nav / 正文、图片与 MathML', { skip: !hasPandoc }, async () => {
  const { dir, md } = makeSample();
  const { readZip } = await import(
    new URL('../resources/document-pipeline/scripts/lib/zip.mjs', import.meta.url).href
  );
  try {
    const out = path.join(dir, 'doc.epub');
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'md2epub.mjs'), md, '-o', out, '--json'], {
      encoding: 'utf8',
      timeout: 60000,
    });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const report = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'), r.stdout.lastIndexOf('}') + 1));
    assert.equal(report.ok, true);
    assert.equal(report.format, 'epub');
    assert.deepEqual(report.warnings, []);
    assert.ok(existsSync(out));

    const parts = readZip(readFileSync(out));
    const names = [...parts.keys()];
    assert.equal(parts.get('mimetype')?.toString('utf8').trim(), 'application/epub+zip');
    assert.ok(parts.get('META-INF/container.xml'), '缺少 container.xml');
    const opfName = names.find(name => name.endsWith('.opf'));
    assert.ok(opfName, '缺少 OPF 包文档');
    assert.match(parts.get(opfName).toString('utf8'), /<dc:title[^>]*>测试文档<\/dc:title>/);
    const navName = names.find(name => /(^|\/)nav\.xhtml$/i.test(name));
    assert.ok(navName, '缺少 nav.xhtml 导航目录');
    assert.match(parts.get(navName).toString('utf8'), /第一章/);
    const xhtml = names.filter(name => /\.xhtml$/i.test(name) && !/(^|\/)(nav|toc)\.xhtml$/i.test(name));
    assert.ok(xhtml.length > 0, '缺少正文 XHTML');
    const content = xhtml.map(name => parts.get(name).toString('utf8')).join('\n');
    for (const needle of ['<h1', '<math', 'page-break', '图: 示例图']) {
      assert.ok(content.includes(needle), `EPUB 正文缺少：${needle}`);
    }
    assert.match(content, /<math\b[^>]*\bdisplay="block"/, 'EPUB 正文的块级公式应为 display="block" 的 MathML');
    assert.ok(names.some(name => /\.(png|jpg|jpeg|svg)$/i.test(name)), 'EPUB 里没有图片');
    const nav = parts.get(navName).toString('utf8');
    assert.ok(!/<a\b[^>]*>\s*<a\b/.test(nav), '导航里不应出现嵌套 <a>');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('未闭合的 mermaid 围栏：脚本报错退出，不生成残缺文件', { skip: !hasPandoc }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mdman-web-bad-'));
  try {
    const md = path.join(dir, 'bad.mdtxt');
    writeFileSync(md, '# 标题\n\n```mermaid\ngraph LR\n  A --> B\n', 'utf8');
    const out = path.join(dir, 'bad.html');
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'md2html.mjs'), md, '-o', out], {
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /没有闭合/);
    assert.equal(existsSync(out), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const hasChrome = [
  process.env.PLANTUML_BROWSER,
  process.env.MERMAID_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean).some(p => existsSync(p));

test('端到端：Mermaid 与 PlantUML 在 HTML / EPUB 里都渲染为图片', { skip: !hasPandoc || !hasChrome ? '需要 pandoc 与 Chrome/Edge' : false }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mdman-web-diagrams-'));
  try {
    const md = path.join(dir, 'd.mdtxt');
    writeFileSync(
      md,
      [
        '# 图',
        '',
        '```mermaid',
        'flowchart LR',
        '  A --> B',
        '```',
        '',
        '图: 流程',
        '',
        '```plantuml',
        '@startuml',
        'Alice -> Bob : 你好',
        '@enduml',
        '```',
        '',
        '图: 时序',
        '',
      ].join('\n'),
      'utf8'
    );
    const htmlOut = path.join(dir, 'd.html');
    const rHtml = spawnSync(process.execPath, [path.join(SCRIPTS, 'md2html.mjs'), md, '-o', htmlOut, '--json'], {
      encoding: 'utf8',
      timeout: 120000,
    });
    assert.equal(rHtml.status, 0, rHtml.stderr || rHtml.stdout);
    const htmlReport = JSON.parse(rHtml.stdout.slice(rHtml.stdout.indexOf('{'), rHtml.stdout.lastIndexOf('}') + 1));
    assert.equal(htmlReport.source.mermaid, 1);
    assert.equal(htmlReport.source.plantuml, 1);
    assert.ok(htmlReport.output.images >= 2, `HTML 应内嵌 2 张图：${htmlReport.output.images}`);
    assert.deepEqual(htmlReport.warnings, []);
    const html = readFileSync(htmlOut, 'utf8');
    assert.ok((html.match(/src="data:image\/png/g) || []).length >= 2, 'HTML 缺少内嵌图');
    assert.ok(!html.includes('@startuml'), 'PlantUML 源码不应留在 HTML 正文');
    assert.ok(!/@startuml|language-plantuml/.test(html), 'PlantUML 代码块不应残留');

    const epubOut = path.join(dir, 'd.epub');
    const rEpub = spawnSync(process.execPath, [path.join(SCRIPTS, 'md2epub.mjs'), md, '-o', epubOut, '--json'], {
      encoding: 'utf8',
      timeout: 120000,
    });
    assert.equal(rEpub.status, 0, rEpub.stderr || rEpub.stdout);
    const epubReport = JSON.parse(rEpub.stdout.slice(rEpub.stdout.indexOf('{'), rEpub.stdout.lastIndexOf('}') + 1));
    assert.equal(epubReport.source.plantuml, 1);
    assert.ok(epubReport.output.images >= 2, `EPUB 应包含 2 张图：${epubReport.output.images}`);
    assert.deepEqual(epubReport.warnings, []);
    const { readZip } = await import(
      new URL('../resources/document-pipeline/scripts/lib/zip.mjs', import.meta.url).href
    );
    const parts = readZip(readFileSync(epubOut));
    const media = [...parts.keys()].filter(k => /\.(png|jpe?g|svg)$/i.test(k));
    assert.ok(media.length >= 2, `EPUB media 应至少有 2 张图：${media.join(', ')}`);
    const content = [...parts.keys()]
      .filter(k => /\.xhtml$/i.test(k) && !/(^|\/)(nav|toc)\.xhtml$/i.test(k))
      .map(k => parts.get(k).toString('utf8'))
      .join('\n');
    assert.ok((content.match(/<img\b/g) || []).length >= 2, 'EPUB 正文缺少图片标签');
    assert.ok(!content.includes('@startuml'), 'PlantUML 源码不应留在 EPUB 正文');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('端到端：HTML / EPUB 标题计数与源文一致（setext / 引用 / 原始 HTML 标题）', { skip: !hasPandoc ? '未安装 pandoc' : false }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mdman-web-headings-'));
  try {
    const md = path.join(dir, 'h.mdtxt');
    writeFileSync(
      md,
      [
        '---',
        'title: 测试',
        '---',
        '',
        '一级标题',
        '========',
        '',
        '正文',
        '',
        '## 二级标题',
        '',
        '> ## 引用里的标题',
        '',
        '<div><h3>HTML 标题</h3></div>',
        '',
        '<h4>直接的 HTML 标题</h4>',
        '',
        '- ## 列表里的标题',
        '',
      ].join('\n'),
      'utf8'
    );
    for (const format of ['html', 'epub']) {
      const out = path.join(dir, `h.${format}`);
      const r = spawnSync(process.execPath, [path.join(SCRIPTS, format === 'html' ? 'md2html.mjs' : 'md2epub.mjs'), md, '-o', out, '--json'], {
        encoding: 'utf8',
        timeout: 60000,
      });
      assert.equal(r.status, 0, r.stderr || r.stdout);
      const report = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'), r.stdout.lastIndexOf('}') + 1));
      assert.equal(report.source.headings, 6, `${format} 源文件应统计 6 个标题`);
      assert.ok(report.output.headings >= 6, `${format} 输出应至少有 6 个标题`);
      assert.deepEqual(report.warnings, [], `${format} 不应报标题数不一致`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('端到端：文档没有一级标题时，pandoc EPUB 自动插入的书名 h1 不触发标题数误报', { skip: !hasPandoc ? '未安装 pandoc' : false }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mdman-web-h2-'));
  try {
    const md = path.join(dir, 'hello.mdtxt');
    writeFileSync(md, '## 甲\n\n正文\n\n### 乙\n\n更多正文\n', 'utf8');
    const out = path.join(dir, 'hello.epub');
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'md2epub.mjs'), md, '-o', out, '--json'], {
      encoding: 'utf8',
      timeout: 60000,
    });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const report = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'), r.stdout.lastIndexOf('}') + 1));
    assert.equal(report.source.headings, 2);
    assert.equal(report.output.headings, 2, '自动插入的书名 h1 不应计入正文标题数');
    assert.deepEqual(report.warnings, []);
    const { readZip } = await import(
      new URL('../resources/document-pipeline/scripts/lib/zip.mjs', import.meta.url).href
    );
    const parts = readZip(readFileSync(out));
    const xhtml = [...parts.keys()].filter(k => /\.x?html$/i.test(k) && !/(^|\/)(nav|toc|title_page)\.x?html$/i.test(k)).map(k => parts.get(k).toString('utf8')).join('\n');
    assert.ok(!/unnumbered[^>]*>[^<]*<\/h1>/.test(xhtml), '不应把文件名书名作为可见 h1 留在正文');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PDF 导出参数：默认路径、页面尺寸、页边距与页码', () => {
  assert.equal(defaultPdfOutputPath('D:/docs/说明.md'), 'D:/docs/说明.pdf');
  const args = buildPdfExportArgs({
    scriptsDir: '/s/scripts',
    markdownPath: '/docs/a.md',
    outputPath: '/docs/a.pdf',
    pageSize: 'letter',
    margins: 'narrow',
    pageNumbers: false,
  });
  assert.deepEqual(args.slice(0, 7), [
    '/s/scripts/md2pdf.mjs',
    '/docs/a.md',
    '-o',
    '/docs/a.pdf',
    '--page-size=letter',
    '--margins=narrow',
    '--json',
  ]);
  assert.ok(args.includes('--no-page-numbers'));
});

test('端到端：PDF 导出生成有效 PDF 文件', { skip: !hasPandoc || !hasChrome ? '需要 pandoc 与 Chrome/Edge' : false }, () => {
  const { dir, md } = makeSample();
  try {
    const out = path.join(dir, 'doc.pdf');
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'md2pdf.mjs'), md, '-o', out, '--json'], {
      encoding: 'utf8',
      timeout: 120000,
    });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const report = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'), r.stdout.lastIndexOf('}') + 1));
    assert.equal(report.ok, true);
    assert.equal(report.format, 'pdf');
    assert.equal(report.output.pageSize, 'a4');
    const bytes = readFileSync(out);
    assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.ok(bytes.length > 1000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
