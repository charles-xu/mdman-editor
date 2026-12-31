import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  buildDocxToMarkdownArgs,
  defaultImportOutputPath,
  assetsDirForImport,
  suggestedTemplateName,
  templateImportChoices,
  listDocxFiles,
  batchImportOutputPath,
  batchAssetsDirForImport,
  classifyImportFailure,
} from '../dist/test/docxCore.js';
import { normalizePandocImages } from '../resources/document-pipeline/scripts/docx2md.mjs';
import { readZip, writeZip, diagnoseUnreadableDocx, docxProtectionInfo } from '../resources/document-pipeline/scripts/lib/zip.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('导入参数：md2docx 成对的 docx2md 脚本与媒体/中间目录', () => {
  const args = buildDocxToMarkdownArgs({
    scriptsDir: '/s/scripts',
    sourceDocx: '/in/报告.docx',
    outputMarkdown: '/out/报告.md',
    assetsDir: '/out/assets',
    buildDir: '/tmp/build',
    noStyle: true,
  });
  assert.deepEqual(args, [
    '/s/scripts/docx2md.mjs',
    '/in/报告.docx',
    '/out/报告.md',
    '--assets=/out/assets',
    '--build=/tmp/build',
    '--no-style',
  ]);
});

test('导入默认落点：源 DOCX 同目录同名的 .md', () => {
  assert.equal(defaultImportOutputPath('/d/文档.docx'), '/d/文档.md');
  assert.equal(defaultImportOutputPath('/d/REPORT.DOCX'), '/d/REPORT.md');
  assert.equal(defaultImportOutputPath('/d/无扩展名'), '/d/无扩展名.md');
});

test('图片目录：跟随 mdman.imageFolder，并支持 ${projectRoot} 锚点', () => {
  assert.equal(assetsDirForImport('/out/doc.md', '/ws', 'assets'), path.join('/out', 'assets'));
  assert.equal(assetsDirForImport('/out/doc.md', '/ws', ''), path.join('/out', 'assets'));
  assert.equal(assetsDirForImport('/ws/docs/doc.md', '/ws', '${projectRoot}/assets'), path.join('/ws', 'assets'));
  assert.equal(assetsDirForImport('/out/doc.md', null, '${projectRoot}/assets'), path.join('/out', 'assets'));
});

test('模板落点随状态变化：项目里可选本地/全局，单文件只能全局或丢弃', () => {
  const project = templateImportChoices(true);
  assert.deepEqual(
    project.map(choice => choice.action === 'save' ? choice.scope : 'discard'),
    ['project', 'global', 'discard'],
  );
  const single = templateImportChoices(false);
  assert.deepEqual(
    single.map(choice => choice.action === 'save' ? choice.scope : 'discard'),
    ['global', 'discard'],
  );
  assert.match(single.find(choice => choice.action === 'save').description, /单文件/);
});

test('模板名建议沿用源文件名，非法时退回「模板」', () => {
  assert.equal(suggestedTemplateName('/d/公司规范.docx'), '公司规范');
  assert.equal(suggestedTemplateName('/d/a:b.docx'), '模板');
});

test('pandoc 图片语法规范化：figure 带图注 / 单张 img / 其他 HTML 不动', () => {
  const figure = [
    '<figure>',
    '<img src="assets/media/rId9.png" style="width:1in" alt="图 1" />',
    '<figcaption aria-hidden="true"><p>图 1</p></figcaption>',
    '</figure>',
  ].join('\n');
  assert.equal(normalizePandocImages(figure), '![图 1](assets/media/rId9.png)\n\n图 1');

  assert.equal(
    normalizePandocImages('<img src="assets/media/rId9.png" style="width:1in" />'),
    '![](assets/media/rId9.png)',
  );
  assert.equal(
    normalizePandocImages('<div align="center">保留</div>\n<img src="a b.png" alt="A &amp; B">'),
    '<div align="center">保留</div>\n![A & B](<a b.png>)',
  );
});

const hasPandoc = spawnSync('pandoc', ['--version'], { stdio: 'ignore' }).status === 0;

test('导入图片：Word 缓存的绝对路径不能作为 alt 写入 Markdown', () => {
  const html = '<figure><img src="assets/media/image1.png" alt="C:\\Temp\\cache\\image.tmp" /><figcaption>图 1 架构</figcaption></figure>';
  assert.equal(normalizePandocImages(html), '![图 1 架构](assets/media/image1.png)\n\n图 1 架构');
  assert.equal(normalizePandocImages('<img src="assets/media/a.png" alt="C:\\Cache\\temp\\shot.png" />'), '![](assets/media/a.png)');
});

test('端到端：docx2md 转出 Markdown、抽取图片并还原为 Markdown 图片', { skip: hasPandoc ? false : '未安装 pandoc，跳过真实导入测试' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-import-'));
  try {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3l5wAAAABJRU5ErkJggg==',
      'base64',
    );
    fs.writeFileSync(path.join(dir, 'pic.png'), png);
    const sourceMd = path.join(dir, 'source.md');
    fs.writeFileSync(sourceMd, '# 导入标题\n\n正文 **粗体**\n\n![图](pic.png)\n\n| A | B |\n|---|---|\n| 1 | 2 |\n');
    const docx = path.join(dir, 'source.docx');
    const made = spawnSync('pandoc', [sourceMd, '-o', docx], { cwd: dir, encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);

    const out = path.join(dir, 'out.md');
    const assetsDir = path.join(dir, 'assets');
    const buildDir = path.join(dir, 'build');
    const script = path.join(ROOT, 'resources', 'document-pipeline', 'scripts', 'docx2md.mjs');
    const run = spawnSync(process.execPath, [
      script, docx, out, `--assets=${assetsDir}`, `--build=${buildDir}`, '--no-style',
    ], {
      cwd: dir,
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const markdown = fs.readFileSync(out, 'utf8');
    assert.match(markdown, /导入标题/);
    assert.match(markdown, /\| A\s+\| B\s+\|/);
    assert.match(markdown, /!\[[^\]]*\]\(assets\/fig-[^)]+\.png\)/);
    assert.ok(!/<figure|<img/i.test(markdown), '不应残留 pandoc 的图片 HTML');
    assert.ok(fs.existsSync(assetsDir), '图片应抽取到 assets');
    assert.ok(fs.readdirSync(assetsDir).some(name => name.endsWith('.png')));
    assert.ok(!fs.existsSync(path.join(dir, 'out.style.json')), '--no-style 不应挨着输出写风格档案');
  } finally {
    for (let i = 0; i < 5; i += 1) {
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); break; } catch { /* Windows 上偶发文件锁，稍后重试 */ }
    }
  }
});
test('合并单元格：rowspan 后续行不左移、纵向合并值在续行重复', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-post-'));
  try {
    const step = path.join(dir, 'step1.md');
    const out = path.join(dir, 'out.md');
    fs.writeFileSync(step, [
      '<table>',
      '<thead>',
      '<tr><th rowspan="2">Service Catalog</th><th>Standard</th><th>Non-Standard</th></tr>',
      '<tr><th>09:00</th><th>17:30</th></tr>',
      '</thead>',
      '<tbody><tr><td>Event Monitoring</td><td>√</td><td>N/A</td></tr></tbody>',
      '</table>',
      '',
      '|  |  |',
      '|---|---|',
      '| Impact level | Critical |',
      '| Impact Statement | Fatal |',
      '',
    ].join('\n'));
    const script = path.join(ROOT, 'resources', 'document-pipeline', 'scripts', 'postprocess.mjs');
    const run = spawnSync(process.execPath, [script, '--in', step, '--out', out], { cwd: dir, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const md = fs.readFileSync(out, 'utf8');
    assert.match(md, /\| Service Catalog \| 09:00 \| 17:30 \|/);
    assert.match(md, /\| Event Monitoring \| √ \| N\/A \|/);
    assert.match(md, /\| Impact level \| Critical \|\n\|---\|---\|\n\| Impact Statement \| Fatal \|/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('修订删除线进表格：表格单元格里的 <del> 变成 ~~，不再被剥掉', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-post-'));
  try {
    const step = path.join(dir, 'step1.md');
    const out = path.join(dir, 'out.md');
    fs.writeFileSync(step, [
      '<table>',
      '<tr><td><del><strong>Old heading</strong></del></td><td><del>gone</del></td></tr>',
      '<tr><td><del>still there</del></td><td>normal</td></tr>',
      '</table>',
      '',
    ].join('\n'));
    const script = path.join(ROOT, 'resources', 'document-pipeline', 'scripts', 'postprocess.mjs');
    const run = spawnSync(process.execPath, [script, '--in', step, '--out', out], { cwd: dir, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const md = fs.readFileSync(out, 'utf8');
    assert.match(md, /\| ~~\*\*Old heading\*\*~~ \| ~~gone~~ \|/);
    assert.match(md, /\| ~~still there~~ \| normal \|/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('修订删除线的几种 flanking 失败写法规整成可渲染形式', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-post-'));
  try {
    const step = path.join(dir, 'step1.md');
    const out = path.join(dir, 'out.md');
    fs.writeFileSync(step, [
      '**4.**~~**4**~~ **5** **Secure trust**',
      '',
      'right~~,~~ and obligations~~.~~, provided',
      '',
      '~~Appendix A~~Joint CSMS~~.==> Include this~~',
      '',
      '5.  ~~**5.5**~~ **Monitoring, detection, and incident response**',
      '',
      '6.  **Vulnerability management and patching**',
      '',
    ].join('\n'));
    const script = path.join(ROOT, 'resources', 'document-pipeline', 'scripts', 'postprocess.mjs');
    const run = spawnSync(process.execPath, [script, '--in', step, '--out', out], { cwd: dir, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const md = fs.readFileSync(out, 'utf8');
    assert.ok(md.includes('**4.~~4~~** **5** **Secure trust**'), md);
    assert.ok(md.includes('right ~~,~~ and obligations ~~.~~, provided'), md);
    assert.ok(md.includes('~~Appendix A~~Joint CSMS ~~.==> Include this~~'), md);
    assert.ok(md.includes('~~**5.5**~~ **Monitoring, detection, and incident response**'), 'Word 编号伪标题应去掉列表标记');
    assert.ok(!md.includes('5.  ~~**5.5**~~'), md);
    assert.ok(md.includes('**Vulnerability management and patching**'), md);
    assert.ok(!md.includes('6.  **Vulnerability management'), md);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('normalize.lua：手打编号标题不叠加、嵌套删除压平、批注正文不进入正文', () => {
  const probe = spawnSync('pandoc', ['--version'], { stdio: 'ignore' });
  if (probe.status !== 0) return; // 没装 pandoc 就跳过
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-lua-'));
  try {
    // 用 .txt 而非 .md：部分企业环境的透明加密会在写盘时把 .md 变成密文，pandoc 会读到乱码
    const input = path.join(dir, 'in.txt');
    fs.writeFileSync(input, [
      '# 4.7 Supplier-chain accountability',
      '',
      '# Operations Service',
      '',
      '[[inner]{.deletion} outer]{.deletion} tail.',
      '',
      'Strike [post-[ok]{.comment-start author="张三(Helen) [3]" date="2026-09-22"}SOP]{.deletion} tail.',
      '',
      'Text [Ok]{.comment-start author="李四" date="2026-09-22T11:15:00Z"} more.',
      '',
      'Word 下划线 [整段文字]{.underline} 保留文字。',
      '',
    ].join('\n'));
    const lua = path.join(ROOT, 'resources', 'document-pipeline', 'scripts', 'normalize.lua');
    const r = spawnSync('pandoc', [input, '-f', 'markdown', '-t', 'gfm', '--wrap=none', '--lua-filter', lua], {
      encoding: 'utf8',
      env: { ...process.env, MD_NUMBERING: '1' },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes('# 4.7 Supplier-chain accountability'), '手打编号标题不应叠加自动编号');
    assert.ok(r.stdout.includes('# 1 Operations Service'), '无编号标题应按层级编 1');
    assert.ok(r.stdout.includes('~~inner outer~~ tail.'), '嵌套删除压平成一层');
    assert.ok(r.stdout.includes('Text more.'), '批注正文不应作为脚注进入 Markdown');
    assert.ok(!r.stdout.includes('[^1]') && !r.stdout.includes('[^2]'), '不应再生成批注脚注');
    assert.ok(r.stdout.includes('~~post-SOP~~ tail.'), '批注正文移除后删除线内容仍完整');
    assert.ok(r.stdout.includes('Word 下划线 整段文字 保留文字。'), 'Word 下划线只当排版：文字保留、不导入 <u> 标签');
    assert.ok(!r.stdout.includes('<u>'), 'Word 下划线不应变成原始 HTML <u>');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('批量枚举：仅当前目录与递归子目录，跳过 ~$ 锁文件与非 docx，剪枝目的地', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdle-list-'));
  try {
    fs.mkdirSync(path.join(dir, 'sub', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'b.docx'), '');
    fs.writeFileSync(path.join(dir, 'a.DOCX'), '');
    fs.writeFileSync(path.join(dir, '~$a.docx'), '');
    fs.writeFileSync(path.join(dir, 'note.md'), '');
    fs.writeFileSync(path.join(dir, 'sub', 'c.docx'), '');
    fs.writeFileSync(path.join(dir, 'sub', 'deep', 'd.docx'), '');
    assert.deepEqual(listDocxFiles(dir, { recursive: false }), ['a.DOCX', 'b.docx']);
    assert.deepEqual(listDocxFiles(dir, { recursive: true }), ['a.DOCX', 'b.docx', 'sub/c.docx', 'sub/deep/d.docx']);
    assert.deepEqual(
      listDocxFiles(dir, { recursive: true, excludeDir: path.join(dir, 'sub') }),
      ['a.DOCX', 'b.docx'],
      '目的地就在源目录里时必须剪枝，不能把目的地里的 .docx 又扫进来'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('批量输出路径：保留相对目录结构，扩展名换成 .md；拒绝 .. 穿越', () => {
  const flat = batchImportOutputPath('/out', 'a.docx');
  assert.equal(flat, path.join('/out', 'a.md'));
  const deep = batchImportOutputPath('/out', 'sub/deep/c.docx');
  assert.equal(deep, path.join('/out', 'sub', 'deep', 'c.md'));
  assert.equal(path.isAbsolute(deep), true);
  for (const bad of ['../evil.docx', 'sub/../../evil.docx', '', '.']) {
    assert.throws(() => batchImportOutputPath('/out', bad), `应拒绝 ${JSON.stringify(bad)}`);
  }
});

test('批量图片目录：相对 assets 按文档名再分一层；项目根/绝对目录保留相对路径', () => {
  assert.equal(
    batchAssetsDirForImport('/out/sub/doc.md', 'sub/doc.docx', null, 'assets'),
    path.join('/out/sub/assets/doc')
  );
  assert.equal(
    batchAssetsDirForImport('/out/a.md', 'a.docx', null, 'assets'),
    path.join('/out/assets/a')
  );
  assert.equal(
    batchAssetsDirForImport('/out/sub/doc.md', 'sub/doc.docx', '/ws', '${projectRoot}/assets'),
    path.join('/ws/assets/sub/doc')
  );
  assert.equal(
    batchAssetsDirForImport('/out/doc.md', 'doc.docx', null, '/shared/assets'),
    path.join('/shared/assets/doc')
  );
});

/** 构造一个 CFB（OLE）头 + 指定流名，模拟 Office 加密/RMS/旧 .doc 容器。 */
function cfbStub(streamName) {
  const buf = Buffer.alloc(1024);
  buf.writeUInt32LE(0xe011cfd0, 0);
  buf.writeUInt32LE(0xe11ab1a1, 4);
  Buffer.from(streamName, 'utf16le').copy(buf, 512);
  return buf;
}

test('加密/权限保护的 DOCX：识别成可行动的中文错误，而不是「未找到 EOCD」', () => {
  const pwd = cfbStub('EncryptedPackage');
  assert.equal(diagnoseUnreadableDocx(pwd)?.kind, 'encrypted-package');
  assert.match(diagnoseUnreadableDocx(pwd).message, /密码|加密/);
  assert.throws(() => readZip(pwd), error => {
    assert.equal(error.code, 'encrypted-package');
    assert.match(error.message, /无法解密/);
    return true;
  });

  const irm = cfbStub('DRMEncryptedDataSpace');
  assert.equal(diagnoseUnreadableDocx(irm)?.kind, 'encrypted-irm');
  assert.match(diagnoseUnreadableDocx(irm).message, /RMS|IRM|敏感度/);

  const legacy = cfbStub('WordDocument');
  assert.equal(diagnoseUnreadableDocx(legacy)?.kind, 'legacy-doc');
  assert.match(diagnoseUnreadableDocx(legacy).message, /Word 97-2003/);

  const notDocx = Buffer.from('hello world');
  assert.equal(diagnoseUnreadableDocx(notDocx)?.kind, 'not-docx');
  assert.deepEqual(diagnoseUnreadableDocx(Buffer.alloc(0))?.kind, 'empty');

  // 终端透明加密/DLP：非白名单进程读到带 E-SafeNet 标记的密文
  const transparent = Buffer.from('xx\x00E-SafeNet\x00LOCK\x00\x00data', 'latin1');
  assert.equal(diagnoseUnreadableDocx(transparent)?.kind, 'transparent-encryption');
  assert.match(diagnoseUnreadableDocx(transparent).message, /E-SafeNet|白名单/);
});

test('编辑保护的 DOCX（documentProtection）：内容可读，只报告保护类型', () => {
  const parts = readZip(fs.readFileSync(path.join(ROOT, 'resources', 'document-pipeline', 'templates', 'reference.docx')));
  let settings = (parts.get('word/settings.xml') || Buffer.from('')).toString('utf8');
  const tag = '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>';
  settings = settings.includes('</w:settings>')
    ? settings.replace('</w:settings>', tag + '</w:settings>')
    : '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' + tag + '</w:settings>';
  parts.set('word/settings.xml', Buffer.from(settings));
  const buf = writeZip([...parts].map(([name, data]) => ({ name, data })));
  const reread = readZip(buf);
  const info = docxProtectionInfo(reread);
  assert.equal(info.documentProtection?.edit, 'readOnly');
  // 保护只是编辑限制：zip 仍可读，pandoc 不受影响
  assert.ok(reread.has('word/document.xml'));
  // 干净模板没有保护
  const clean = docxProtectionInfo(parts);
  assert.equal(clean.writeProtection, false);
  assert.equal(clean.readOnlyRecommended, false);
  assert.equal(clean.markAsFinal, false);
  // Word「标记为最终状态」：docProps/custom.xml 的 _MarkAsFinal=true（内容未加密）
  parts.set('docProps/custom.xml', Buffer.from(
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties">' +
    '<property name="_MarkAsFinal" fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2"><vt:bool>true</vt:bool></property></Properties>'
  ));
  assert.equal(docxProtectionInfo(readZip(writeZip([...parts].map(([name, data]) => ({ name, data }))))).markAsFinal, true);
});

test('失败归类：加密/受保护/不可读/其他映射到宿主提示', () => {
  assert.equal(classifyImportFailure('', '❌ 无法读取 DOCX（encrypted-package）：这份 DOCX 用了「打开密码」加密').kind, 'encrypted');
  assert.equal(classifyImportFailure('', '❌ 无法读取 DOCX（encrypted-irm）：受 RMS / IRM 保护').kind, 'encrypted');
  assert.equal(classifyImportFailure('', '❌ 无法读取 DOCX（legacy-doc）：Word 97-2003').kind, 'unreadable');
  assert.equal(classifyImportFailure('ℹ 文档带只读编辑保护（documentProtection edit=readOnly）', '').kind, 'protected');
  assert.match(classifyImportFailure('❌ 无法读取 DOCX（encrypted-package）：请解除', '').reason, /无法读取 DOCX/);
  assert.equal(classifyImportFailure('', 'steps failed: boom').kind, 'other');
});
