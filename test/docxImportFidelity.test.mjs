import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  parseOutlineStyles,
  paragraphOutlineLevel,
  paragraphHasAutoNumbering,
  isTocStyle,
} from '../resources/document-pipeline/scripts/lib/docx-outline.mjs';
import * as pkgZip from '../resources/document-pipeline/scripts/lib/zip.mjs';
const { readZip } = pkgZip;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const POST = path.join(ROOT, 'resources', 'document-pipeline', 'scripts', 'postprocess.mjs');

function runPost(input) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-fid-'));
  try {
    const inp = path.join(dir, 'in.txt');
    const out = path.join(dir, 'out.txt');
    fs.writeFileSync(inp, input);
    const r = spawnSync(process.execPath, [POST, '--in', inp, '--out', out, '--no-todo'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    return fs.readFileSync(out, 'utf8');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

test('大纲级别：样式 heading 1 + numPr ilvl=1 的段落按二级标题处理', () => {
  const stylesXml = `
    <w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
    <w:style w:type="paragraph" w:styleId="2"><w:name w:val="heading 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>`;
  const { styles } = parseOutlineStyles(stylesXml);
  const p = '<w:p><w:pPr><w:pStyle w:val="1"/><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>示例-REQ-1身份认证</w:t></w:r></w:p>';
  assert.equal(paragraphOutlineLevel(styles, p), 1);
  // numId=0 是「取消编号」，不拉深
  const p0 = p.replace('w:numId w:val="1"', 'w:numId w:val="0"');
  assert.equal(paragraphOutlineLevel(styles, p0), 0);
});

test('TOC 样式识别：TOC1…TOC9 与 TOC Heading 都算目录', () => {
  const stylesXml = `
    <w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/></w:style>
    <w:style w:type="paragraph" w:styleId="TOC"><w:name w:val="TOC Heading"/></w:style>
    <w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/></w:style>`;
  const { styles } = parseOutlineStyles(stylesXml);
  assert.equal(isTocStyle(styles, 'TOC1'), true);
  assert.equal(isTocStyle(styles, 'TOC'), true);
  assert.equal(isTocStyle(styles, '1'), false);
  assert.equal(isTocStyle(styles, undefined), false);
});

test('非列表段落左侧缩进被剥离，避免 pandoc 读成 BlockQuote', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-fid-'));
  try {
    const src = path.join(dir, 'in.docx');
    const md = path.join(dir, 'in.txt');
    fs.writeFileSync(md, '正常段落\n\n- 列表项\n');
    const mk = spawnSync('pandoc', [md, '-o', src], { encoding: 'utf8' });
    assert.equal(mk.status, 0, mk.stderr);
    const out = path.join(dir, 'out.docx');
    const r = spawnSync(process.execPath, [path.join(ROOT, 'resources', 'document-pipeline', 'scripts', 'patch-document-xml.mjs'), src, out], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const doc = readZip(fs.readFileSync(out)).get('word/document.xml').toString('utf8');
    assert.ok(!/w:left="[1-9]/.test(doc), '非列表段落不应残留正 left 缩进');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('非列表段落左侧缩进被剥离，避免 pandoc 读成 BlockQuote', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-fid-'));
  try {
    const src = path.join(dir, 'in.docx');
    const md = path.join(dir, 'in.txt');
    fs.writeFileSync(md, '正常段落\n\n- 列表项\n');
    const mk = spawnSync('pandoc', [md, '-o', src], { encoding: 'utf8' });
    assert.equal(mk.status, 0, mk.stderr);
    const out = path.join(dir, 'out.docx');
    const r = spawnSync(process.execPath, [path.join(ROOT, 'resources', 'document-pipeline', 'scripts', 'patch-document-xml.mjs'), src, out], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const doc = readZip(fs.readFileSync(out)).get('word/document.xml').toString('utf8');
    assert.ok(!/w:left="[1-9]/.test(doc), '非列表段落不应残留正 left 缩进');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('自动编号判定：标题没有 numPr/样式编号时不能凭空补章节号', () => {
  const stylesXml = `
    <w:style w:type="paragraph" w:styleId="2"><w:name w:val="heading 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
    <w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
    <w:style w:type="paragraph" w:styleId="9"><w:name w:val="heading 9"/><w:basedOn w:val="2"/><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="5"/></w:numPr></w:pPr></w:style>`;
  const { styles } = parseOutlineStyles(stylesXml);
  const plain = '<w:p><w:pPr><w:pStyle w:val="2"/></w:pPr><w:r><w:t>总体思路概述</w:t></w:r></w:p>';
  assert.equal(paragraphHasAutoNumbering(styles, plain), false);
  const direct = '<w:p><w:pPr><w:pStyle w:val="2"/><w:numPr><w:ilvl w:val="1"/><w:numId w:val="41"/></w:numPr></w:pPr><w:r><w:t>软件功能需求概述</w:t></w:r></w:p>';
  assert.equal(paragraphHasAutoNumbering(styles, direct), true);
  // 继承样式上的编号也算自动编号；numId=0 取消不算
  const fromStyle = '<w:p><w:pPr><w:pStyle w:val="9"/></w:pPr><w:r><w:t>某标题</w:t></w:r></w:p>';
  assert.equal(paragraphHasAutoNumbering(styles, fromStyle), true);
  const cancelled = '<w:p><w:pPr><w:pStyle w:val="9"/><w:numPr><w:numId w:val="0"/></w:numPr></w:pPr><w:r><w:t>5.1.1 根CA结构设计</w:t></w:r></w:p>';
  assert.equal(paragraphHasAutoNumbering(styles, cancelled), false);
});

test('粗体定界符：`**术语：**说明` 把标点移出 **，表格单元格里的相邻粗体补空格', () => {
  const md = runPost([
    '**功能描述**：说明文字。',
    '',
    '| **1. 安全与隐私中心（**展示今日**）** | 1.1 详情页 |',
    '',
  ].join('\n'));
  assert.ok(md.includes('**功能描述**：说明文字。'), md);
  assert.ok(md.includes('| **1. 安全与隐私中心**（展示今日 **）** |'), md);
});

test('单元格里的字面星号保持转义，不干扰粗体配对', () => {
  const md = runPost('| 1 | 脱敏 | 例如欧阳沐风，脱敏成欧\\*\\*风；+86 \\*\\*\\*111；用\\*替换 |\n');
  assert.ok(md.includes('欧\\*\\*风'), md);
  assert.ok(md.includes('+86 \\*\\*\\*111'), md);
  assert.ok(md.includes('用\\*替换'), md);
});

test('嵌套 HTML 表格按行摊平；表格里的 HTML 脚注转回 GFM 脚注', () => {
  const md = runPost([
    '<table><tbody><tr><td><strong>补充说明</strong>',
    '<table><thead><tr><th><p>字段</p></th><th><p>示例值</p></th></tr></thead>',
    '<tbody><tr><td><p>事件类型</p></td><td><p>恶意网站拦截</p></td></tr></tbody></table>',
    '<p>收尾</p></td></tr></tbody></table>',
    '',
    '<table><tbody><tr><td><p><a href="#fn1" class="footnote-ref" id="fnref1" role="doc-noteref"><sup>1</sup></a><strong>统计维度：</strong></p></td></tr></tbody></table>',
    '',
    '<section id="footnotes" class="footnotes footnotes-end-of-document" role="doc-endnotes">',
    '<hr />',
    '<ol>',
    '<li id="fn1"><p>批注 · 李四（2026-05-20）：内容<a href="#fnref1" class="footnote-back" role="doc-backlink">↩︎</a></p></li>',
    '</ol>',
    '</section>',
    '',
  ].join('\n'));
  // 内层表格每行摊成一行（列之间用 |，行之间换行→<br>），不再压成一句
  assert.ok(md.includes('字段 \\| 示例值<br>事件类型 \\| 恶意网站拦截'), md);
  assert.ok(!md.includes('<table'), md);
  assert.ok(md.includes('[^1]'), md);
  assert.ok(md.includes('批注 · 李四（2026-05-20）：内容'), md);
  assert.ok(!md.includes('<section'), md);
  assert.ok(!md.includes('footnote-back'), md);
});

test('pandoc 分隔哨兵与 1) 子序号列表：子序号缩进到父条目下，安全哨兵清掉、必需哨兵保留', () => {
  const md = runPost([
    '**实现参考：**', '',
    '1.  顶层条目一', '',
    '    说明段落。', '',
    '1)  子项一', '',
    '2)  子项二', '',
    '<!-- -->', '',
    '2.  顶层条目二', '',
    '<!-- -->', '',
    '1)  伪标题后子序号', '',
    '10. 顶层条目十', '',
    '<!-- -->', '',
    '1.  同定界符重新起算', '',
  ].join('\n'));
  // 1) 2) 在 1. 条目块里 -> 缩进成嵌套列表
  assert.ok(md.includes('    1)  子项一'), md);
  assert.ok(md.includes('    2)  子项二'), md);
  // 2. 与 1) 之间（点 vs 括号）以及 10. 前的哨兵都被清掉
  assert.ok(!md.includes('2.  顶层条目二\n\n<!-- -->'), md);
  // 10. 与后面的 1. 都是点定界符、编号重新起算：哨兵必须保留
  assert.ok(md.includes('10. 顶层条目十\n\n<!-- -->\n\n1.  同定界符重新起算'), md);
});

test('Markdown 特殊字符保持转义：字面 # / [ ] / < > 不被反转义成语法', () => {
  const md = runPost([
    '\\# license_policy.yaml',
    '',
    '\\- "MIT"',
    '',
    '\\[SR-01\\]宜存储和使用加密资料',
    '',
    '通过\\<测试\\>或\\<审查\\>验证需求',
    '',
  ].join('\n'));
  assert.ok(md.includes('\\# license_policy.yaml'), md);
  assert.ok(md.includes('\\- "MIT"'), md);
  assert.ok(md.includes('\\[SR-01\\]'), md);
  assert.ok(md.includes('\\<测试\\>'), md);
});

test('单元格内多行/嵌套表格按行摊平，不用压成一段', () => {
  const md = runPost([
    '<table><tbody><tr><td><strong>补充说明</strong></td><td>',
    '<ul><li><p><strong>举例</strong></p></li><li><p>事件类型：恶意网站拦截</p></li></ul>',
    '<table><tbody><tr><td><p>字段</p></td><td><p>示例值</p></td></tr>',
    '<tr><td><p>风险等级</p></td><td><p>高危</p></td></tr></tbody></table>',
    '<p>收尾段落</p></td></tr></tbody></table>',
    '',
  ].join('\n'));
  assert.ok(md.includes('- **举例**<br>- 事件类型：恶意网站拦截'), md);
  assert.ok(md.includes('字段 \\| 示例值<br>风险等级 \\| 高危'), md);
  assert.ok(md.includes('<br>收尾段落'), md);
});

test('Word 自动编号复算：表/图/注/附录/—— 有字面前缀，纯数字的标题编号不作字面标签', async () => {
  const { parseNumbering, parseStyleNumPr, computeNumberingLabels } = await import('../resources/document-pipeline/scripts/lib/docx-numbering.mjs');
  const numberingXml = `
    <w:abstractNum w:abstractNumId="1">
      <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="表%1　"/></w:lvl>
    </w:abstractNum>
    <w:abstractNum w:abstractNumId="2">
      <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="upperLetter"/><w:lvlText w:val="附录%1"/></w:lvl>
      <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/></w:lvl>
    </w:abstractNum>
    <w:abstractNum w:abstractNumId="3">
      <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
    </w:abstractNum>
    <w:num w:numId="10"><w:abstractNumId w:val="1"/></w:num>
    <w:num w:numId="20"><w:abstractNumId w:val="2"/></w:num>
    <w:num w:numId="30"><w:abstractNumId w:val="3"/></w:num>`;
  const numbering = parseNumbering(numberingXml);
  const stylesXml = `<w:style w:styleId="cap"><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="10"/></w:numPr></w:pPr></w:style>
    <w:style w:styleId="app"><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="20"/></w:numPr></w:pPr></w:style>
    <w:style w:styleId="h"><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="30"/></w:numPr></w:pPr></w:style>`;
  const styleMap = parseStyleNumPr(stylesXml);
  const paras = [
    '<w:p><w:pPr><w:pStyle w:val="cap"/></w:pPr><w:r><w:t>车载传统通信架构</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:pStyle w:val="cap"/></w:pPr><w:r><w:t>安全资产</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:pStyle w:val="app"/></w:pPr><w:r><w:t>通信端点</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:pStyle w:val="app"/></w:pPr><w:r><w:t>车载网关</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:pStyle w:val="h"/></w:pPr><w:r><w:t>范围</w:t></w:r></w:p>',
  ];
  const labels = computeNumberingLabels({ numbering, styleMap, basedOnMap: new Map(), paragraphs: paras });
  assert.equal(labels[0].text.trim(), '表1');
  assert.equal(labels[0].textual, true);
  assert.equal(labels[1].text.trim(), '表2');
  assert.equal(labels[2].text.trim(), '附录A');
  assert.equal(labels[2].textual, true);
  assert.equal(labels[3].text.trim(), '附录B');
  // 纯数字 %1. 的标题编号：不把数字当字面标签（交给标题层级处理）
  assert.equal(labels[4].textual, false);
});

test('编辑器序列化：顶层段落以 # / - / 1. 开头时补回反斜杠转义', () => {
  const r = (() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-esc-'));
    try {
      const inp = path.join(dir, 'in.txt');
      const out = path.join(dir, 'out.txt');
      fs.writeFileSync(inp, '\\# license_policy.yaml\n\n\\- "MIT"\n\n1\\. first\n');
      const r2 = spawnSync(process.execPath, [POST, '--in', inp, '--out', out, '--no-todo'], { encoding: 'utf8' });
      assert.equal(r2.status, 0, r2.stderr || r2.stdout);
      return fs.readFileSync(out, 'utf8');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  })();
  assert.ok(r.includes('\\# license_policy.yaml'), r);
  assert.ok(r.includes('\\- "MIT"'), r);
  assert.ok(r.includes('1\\. first'), r);
});

test('编辑器序列化：Word 导入保留的字面 # / - / 1. 在往返后仍是转义文本', async () => {
  const { installDom } = await import('./fixtures/jsdom.mjs');
  installDom();
  const { createEditor } = await import('../dist/test/realEditor.js');
  const el = document.createElement('div');
  document.body.appendChild(el);
  const ed = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, { onDocumentChanged: () => {}, onLinkClick: () => {} });
  const md = '\\# license_policy.yaml\n\n\\- "MIT"\n\n1\\. first\n';
  ed.commands.setContent(md, { contentType: 'markdown', emitUpdate: false });
  const out = ed.getMarkdown();
  ed.destroy();
  el.remove();
  assert.ok(out.includes('\\# license'), out);
  assert.ok(out.includes('\\- "MIT"'), out);
  assert.ok(out.includes('1\\. first'), out);
});

test('单元格列表按有序/无序与层级摊平成行内标记', () => {
  const md = runPost([
    '<table><tbody><tr><td>',
    '<ol><li><p><strong>一项</strong></p>',
    '<ul><li><p>子说明</p></li></ul></li>',
    '<li><p>二项</p></li></ol>',
    '</td></tr></tbody></table>',
    '',
  ].join('\n'));
  assert.ok(md.includes('1. **一项**<br>\u00A0\u00A0- 子说明<br>2. 二项'), md);
});
test('图片链接：目录名含空格时按段百分号编码，重导入后再处理不重命名错位', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-img-'));
  try {
    const inp = path.join(dir, 'in.txt');
    const out = path.join(dir, 'out.txt');
    const assets = path.join(dir, 'assets', '项目 文档');
    fs.mkdirSync(assets, { recursive: true });
    fs.writeFileSync(path.join(assets, 'image1.png'), 'x');
    fs.writeFileSync(
      inp,
      [
        '# 1 概述',
        '',
        `![](assets/项目 文档/image1.png)`,
        '',
        '正文。',
        '',
      ].join('\n'),
    );
    const r = spawnSync(process.execPath, [POST, '--in', inp, '--out', out, '--assets', assets, '--no-todo'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const md = fs.readFileSync(out, 'utf8');
    const link = (/!\[[^\]]*\]\(([^)]+)\)/.exec(md) || [])[1] || '';
    assert.ok(link.includes('%20'), `目录名含空格时图片链接必须编码：${md}`);
    assert.ok(link.includes('fig-01-1.png'), `扩展名/文件名解析不能受编码影响：${md}`);
    assert.ok(!/\s/.test(link), `图片链接不能含裸空格（会被判成普通文字）：${link}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('列表续段：编号项之间的正文段加 numId=0，下一编号项仍连续计数', () => {
  const pandocProbe = spawnSync('pandoc', ['--version'], { stdio: 'ignore' });
  if (pandocProbe.status !== 0) return; // 没装 pandoc 就跳过
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-listcont-'));
  try {
    const srcMd = path.join(dir, 'in.txt');
    const baseDocx = path.join(dir, 'base.docx');
    fs.writeFileSync(srcMd, '1. 第一项\n\n2. 第二项\n\n3. 第三项\n');
    const mk = spawnSync('pandoc', [srcMd, '-f', 'markdown', '-t', 'docx', '-o', baseDocx], { encoding: 'utf8' });
    assert.equal(mk.status, 0, mk.stderr);
    // 把三个编号段改成「1. 第一项 / 说明正文 / 2. 第二项 / 说明正文 / 3. 第三项」：
    // 在每两个编号段之间插入一个普通说明段（模拟 Word 里列表条目间的正文）。
    const { readZip: rz, writeZip: wz } = pkgZip;
    const parts = new Map(rz(fs.readFileSync(baseDocx)));
    let xml = parts.get('word/document.xml').toString('utf8');
    const paras = [...xml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)].map((m) => m[0]);
    assert.equal(paras.length, 3, `前提：pandoc 生成 3 段，实际 ${paras.length}`);
    const plain = (text) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
    let replaced = xml.replace(paras[0], paras[0] + plain('第一项说明'));
    replaced = replaced.replace(paras[1], paras[1] + plain('第二项说明'));
    parts.set('word/document.xml', Buffer.from(replaced, 'utf8'));
    const modified = path.join(dir, 'in.docx');
    fs.writeFileSync(modified, wz([...parts].map(([name, data]) => ({ name, data }))));

    const outDocx = path.join(dir, 'patched.docx');
    const patch = spawnSync(process.execPath, [path.join(ROOT, 'resources', 'document-pipeline', 'scripts', 'patch-document-xml.mjs'), modified, outDocx], { encoding: 'utf8' });
    assert.equal(patch.status, 0, patch.stderr || patch.stdout);
    const patchedXml = readZip(fs.readFileSync(outDocx)).get('word/document.xml').toString('utf8');
    // 两个插入的说明段都应带上 numId=0（pandoc 把它当列表项的续段）
    assert.equal((patchedXml.match(/<w:numId w:val="0"\/>/g) || []).length >= 2, true, patchedXml.slice(0, 600));
    const gfm = spawnSync('pandoc', [outDocx, '-f', 'docx+styles', '-t', 'gfm', '--wrap=none'], { encoding: 'utf8' });
    assert.equal(gfm.status, 0, gfm.stderr);
    // docx+styles 会给带段落样式的列表项套 <div data-custom-style>，去掉包装后再看编号标记。
    const md = gfm.stdout.replace(/\r/g, '').replace(/<\/?div\b[^>]*>/g, '');
    assert.match(md, /\n2\.\s+第二项/, `第二项应保持连续编号 2.：\n${md}`);
    assert.match(md, /\n3\.\s+第三项/, `第三项应保持连续编号 3.：\n${md}`);
    assert.ok(!/\n1\.\s+第二项/.test(md), `第二项不应重新从 1. 计数：\n${md}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('表格单元格内的直接 numPr 列表：按缩进重写 ilvl 不崩溃', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-celllist-'));
  try {
    const src = path.join(dir, 'in.docx');
    const out = path.join(dir, 'patched.docx');
    const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:tbl><w:tr><w:tc>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:ind w:left="0"/></w:pPr><w:r><w:t>一级条目</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:ind w:left="420"/></w:pPr><w:r><w:t>二级条目</w:t></w:r></w:p>
</w:tc></w:tr></w:tbl>
</w:body></w:document>`;
    const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:abstractNum w:abstractNumId="0">
<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="420"/></w:pPr></w:lvl>
<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%2."/><w:pPr><w:ind w:left="840"/></w:pPr></w:lvl>
</w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
</w:numbering>`;
    fs.writeFileSync(src, pkgZip.writeZip([
      { name: 'word/document.xml', data: Buffer.from(docXml, 'utf8') },
      { name: 'word/numbering.xml', data: Buffer.from(numberingXml, 'utf8') },
    ]));
    const r = spawnSync(process.execPath, [path.join(ROOT, 'resources', 'document-pipeline', 'scripts', 'patch-document-xml.mjs'), src, out], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const patched = readZip(fs.readFileSync(out)).get('word/document.xml').toString('utf8');
    assert.match(patched, /<w:ilvl w:val="1"\/>/, '二级条目应按缩进改写为 ilvl=1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
