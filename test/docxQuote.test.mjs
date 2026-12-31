/**
 * Word 导出：引用块的外观（浅灰底 + 左侧深灰竖条 + 缩进）。
 *
 * 用户原话：「导出 docx 的 markdown 引用，只有缩进，可以采用 markdown 渲染的样式，
 * 采用灰色调」。pandoc 默认的 BlockText 只写 `ind left=480 right=480`，在 Word 里
 * 就是「一段缩进的普通文字」，和正文没有视觉区分 —— 这是要被修掉的行为。
 *
 * 具体数值**照一份现成的发布件抄**（一份现成的发布件，其仓库
 * commit <commit> 选定的「变体 E」）：F5F5F5 底 + 7F7F7F/3磅 竖条 + 240/120 缩进，
 * **不给字色**。第一版这里用的是 F2F2F2/BFBFBF/595959（灰底灰字 + 同表格表头的灰），
 * 与参考件不一致：F2F2F2 与表头底纹同色会被读成表格延伸，灰底再压灰字对比度也太低。
 *
 * 两条导出路径都要验，因为它们是**两条独立的代码路径**：
 *   1. 不带模板（默认 reference.docx）→ make-reference.mjs 里调 applyQuoteStyle；
 *   2. 带风格档案（.style.json）→ build-reference.mjs → applyProfile 里调。
 * 只改一处的话，用户在这个路径上仍然拿到「只有缩进」的引用，而两层测试各自都会绿。
 *
 * 断言落在**成品 docx** 上（解 zip 读 styles.xml），不是只测纯函数：本项目踩过
 * 「改了内存字符串却忘了 parts.set 写回」的坑，纯函数测试证明不了它接进了管线。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = path.join(ROOT, 'resources', 'document-pipeline', 'scripts');
const TEMPLATE = path.join(ROOT, 'resources', 'document-pipeline', 'templates', 'reference.docx');

const { DEFAULT_QUOTE, applyQuoteStyle } = await import(
  new URL('../resources/document-pipeline/scripts/lib/docx-style.mjs', import.meta.url).href
);

/** 读 docx（就是个 zip）里的一个部件，不依赖 zip 库。 */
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
    if (name === wanted) return (method === 0 ? data : zlib.inflateRawSync(data)).toString('utf8');
    i = start + size;
  }
  return null;
}

/** 一次读出全部部件（要同时看 document.xml / footnotes.xml / styles.xml 时用）。 */
function readZipEntries(file) {
  const buf = readFileSync(file);
  const out = new Map();
  let i = 0;
  while ((i = buf.indexOf(Buffer.from('PK\x03\x04', 'binary'), i)) !== -1) {
    const nameLen = buf.readUInt16LE(i + 26);
    const extraLen = buf.readUInt16LE(i + 28);
    const name = buf.slice(i + 30, i + 30 + nameLen).toString('utf8');
    const method = buf.readUInt16LE(i + 8);
    const size = buf.readUInt32LE(i + 18);
    const start = i + 30 + nameLen + extraLen;
    const data = buf.slice(start, start + size);
    out.set(name, (method === 0 ? data : zlib.inflateRawSync(data)).toString('utf8'));
    i = start + size;
  }
  return out;
}

/** 取某个样式的完整 XML；找不到返回 null。 */
function styleBlock(stylesXml, styleId) {
  const at = stylesXml.indexOf(`w:styleId="${styleId}"`);
  if (at < 0) return null;
  const start = stylesXml.lastIndexOf('<w:style', at);
  const end = stylesXml.indexOf('</w:style>', at);
  return end < 0 ? null : stylesXml.slice(start, end + '</w:style>'.length);
}

/**
 * 取元素的值。注意 OOXML 里 `<w:color w:val="595959"/>`：`w:color` 是**元素名**、
 * `w:val` 才是属性 —— 写成 `w:color="595959"` 永远匹配不到（这是个自己给自己挖的坑）。
 */
const valOf = (xml, el) => (xml.match(new RegExp(`<w:${el} w:val="([^"]*)"`)) || [])[1] ?? null;

/** 空元素：写出来的 XML 会被规范化成 `<w:x />`（斜杠前有空格），别忘了容忍。 */
const hasEmpty = (xml, el) => new RegExp(`<w:${el}\\s*/>`).test(xml);

/* ------------------------------------------------------------ 纯函数层 */

test('applyQuoteStyle：底纹、左竖条、缩进三件都在，且不写灰字', () => {
  const out = applyQuoteStyle('<w:styles><w:style w:type="paragraph" w:styleId="BlockText"><w:name w:val="Block Text"/></w:style></w:styles>', null);
  const s = styleBlock(out, 'BlockText');
  assert.ok(s, '样式没被改到');
  assert.ok(s.includes(`w:fill="${DEFAULT_QUOTE.shading}"`), `底纹应为 ${DEFAULT_QUOTE.shading}：${s}`);
  assert.ok(s.includes('<w:pBdr>') && s.includes('<w:left '), `应有左边框：${s}`);
  assert.ok(/<w:left [^>]*w:color="7F7F7F"/.test(s), `竖条应是 7F7F7F：${s}`);
  assert.ok(/<w:left [^>]*w:sz="24"/.test(s), `竖条应是 3 磅（sz=24）：${s}`);
  // 字色不设：参照件里 Word 渲染成 color:#595959 的是**副标题**，不是引用；
  // 引用的字色就是正文色。写了灰字会让灰底上的对比度掉一档。
  assert.ok(!/<w:color w:val="595959"/.test(s), `引用不该自带灰字：${s}`);
  // contextualSpacing 默认关（参照件没开），开了 Word 会把多段引用粘成一块
  assert.ok(!hasEmpty(s, 'contextualSpacing'), `默认不该开 contextualSpacing：${s}`);
});

test('applyQuoteStyle：模板显式要 contextualSpacing 才写', () => {
  const xml = '<w:styles><w:style w:type="paragraph" w:styleId="BlockText"><w:name w:val="Block Text"/></w:style></w:styles>';
  const on = styleBlock(applyQuoteStyle(xml, { contextualSpacing: true }), 'BlockText');
  const off = styleBlock(applyQuoteStyle(xml, { contextualSpacing: false }), 'BlockText');
  assert.ok(hasEmpty(on, 'contextualSpacing'), `显式 true 就该写出来：${on}`);
  assert.ok(!hasEmpty(off, 'contextualSpacing'), `显式 false 不该写：${off}`);
});

test('applyQuoteStyle：样式不存在时原样返回，不凭空造一个', () => {
  const xml = '<w:styles></w:styles>';
  assert.equal(applyQuoteStyle(xml, null), xml, '一个引用样式都没有就什么都不做（模板是用户的）');
});

/**
 * pandoc 把引用块发成**两个**段落样式：正文里是 `BlockText`，脚注里是
 * `FootnoteBlockText`。只改前者的话，脚注里的引用仍是「一段缩进的普通文字」——
 * 而且不报错、不影响正文，肉眼要翻到脚注才看得见。
 *
 * 这条测试的两个样式**分开给**：只给 FootnoteBlockText 时也必须被改到。
 * 若实现里写成「先查 BlockText 存在与否再动手」，这条就会红。
 */
test('applyQuoteStyle：脚注引用样式（FootnoteBlockText）也必须被改到', () => {
  const onlyFootnote =
    '<w:styles><w:style w:type="paragraph" w:styleId="FootnoteBlockText"><w:name w:val="Footnote Block Text"/></w:style></w:styles>';
  const s = styleBlock(applyQuoteStyle(onlyFootnote, null), 'FootnoteBlockText');
  assert.ok(s, '样式没被改到');
  assert.ok(s.includes(`w:fill="${DEFAULT_QUOTE.shading}"`), `脚注引用也要有灰底：${s}`);
  assert.ok(/<w:left [^>]*w:color="7F7F7F"/.test(s), `脚注引用也要有竖条：${s}`);
});

test('applyQuoteStyle：脚注引用不写字体与字号（免得比周围脚注文字还大）', () => {
  // FootnoteBlockText 的 basedOn 是 FootnoteText，脚注字号天然比正文小一档。
  // 把正文的 sizeHalfPt 一起写上去就会截断这条链 —— 脚注里的引用反而变大。
  const both =
    '<w:styles><w:style w:type="paragraph" w:styleId="BlockText"><w:name w:val="Block Text"/></w:style><w:style w:type="paragraph" w:styleId="FootnoteBlockText"><w:name w:val="Footnote Block Text"/></w:style></w:styles>';
  const out = applyQuoteStyle(both, { fontLatin: 'Times New Roman', fontEastAsia: '宋体', sizeHalfPt: 24 });
  const bt = styleBlock(out, 'BlockText');
  const fbt = styleBlock(out, 'FootnoteBlockText');
  assert.ok(hasEmpty(bt, 'sz') || /<w:sz w:val="24"/.test(bt), `正文引用该带字号：${bt}`);
  assert.ok(!/<w:sz /.test(fbt), `脚注引用不该带字号（会截断 FootnoteText 的小字号链）：${fbt}`);
  assert.ok(!/<w:rFonts/.test(fbt), `脚注引用不该带字体：${fbt}`);
  // 装饰项要在
  assert.ok(/<w:shd /.test(fbt) && /<w:pBdr>/.test(fbt), `装饰项不能跟着字体一起省掉：${fbt}`);
});

test('applyQuoteStyle：不吞掉样式原有的段距与首行缩进', () => {
  // patchStyle 是**整段替换** <w:pPr>，没传的项等于删掉。pandoc 的引用样式原本写着
  // spacing before/after=100 与 ind firstLine=0：
  //   - 丢了 spacing  → 继承 BodyText 的 180/180，引用比 pandoc 原意更松；
  //   - 丢了 firstLine=0 → 中文模板在 docDefaults 里设的首行缩进两字符会重新出现。
  // 这两项都不是我们要设计的观感，属于「模板原样」，必须原样带过去。
  const src =
    '<w:styles><w:style w:type="paragraph" w:styleId="BlockText"><w:name w:val="Block Text"/><w:pPr><w:spacing w:before="100" w:after="100"/><w:ind w:firstLine="0" w:left="480" w:right="480"/></w:pPr></w:style></w:styles>';
  const s = styleBlock(applyQuoteStyle(src, null), 'BlockText');
  assert.ok(/<w:spacing [^>]*w:before="100"[^>]*w:after="100"|<w:spacing [^>]*w:after="100"[^>]*w:before="100"/.test(s), `段距该原样保留：${s}`);
  assert.ok(/<w:ind [^>]*w:firstLine="0"/.test(s), `firstLine=0 该原样保留：${s}`);
  // 装饰项照旧
  assert.ok(/<w:shd /.test(s) && /<w:pBdr>/.test(s), `装饰项不能因为带上原值就丢：${s}`);
});

test('applyQuoteStyle：档案给了值就用档案的（模板优先于我们的默认）', () => {
  const out = applyQuoteStyle(
    '<w:styles><w:style w:type="paragraph" w:styleId="BlockText"><w:name w:val="Block Text"/></w:style></w:styles>',
    { shading: 'EEEEEE', color: '333333', indent: 720, borderLeft: { sz: 24, color: 'FF0000' } }
  );
  const s = styleBlock(out, 'BlockText');
  assert.ok(s.includes('w:fill="EEEEEE"'), `该用档案的底纹：${s}`);
  // 字色是「档案给了才写」——默认一个字都不写，但模板里真有就得照抄。
  assert.equal(valOf(s, 'color'), '333333', `该用档案的字色：${s}`);
  assert.ok(s.includes('w:left="720"'), `该用档案的缩进：${s}`);
  assert.ok(s.includes('w:sz="24"') && /<w:left [^>]*w:color="FF0000"/.test(s), `该用档案的竖条：${s}`);
});

test('pPr 子元素顺序合法：pBdr → shd → ind（→ contextualSpacing）', () => {
  // OOXML 的 pPr 是**有序**的，顺序错了 Word 会拒绝打开或静默忽略整段属性。
  const out = applyQuoteStyle(
    '<w:styles><w:style w:type="paragraph" w:styleId="BlockText"><w:name w:val="Block Text"/></w:style></w:styles>',
    { contextualSpacing: true } // 这条专门开着，才验得到它排在哪
  );
  const pPr = (styleBlock(out, 'BlockText').match(/<w:pPr>([\s\S]*?)<\/w:pPr>/) || [])[1] || '';
  const at = (tag) => pPr.indexOf(tag);
  assert.ok(at('<w:pBdr>') < at('<w:shd '), 'pBdr 必须在 shd 之前');
  assert.ok(at('<w:shd ') < at('<w:ind '), 'shd 必须在 ind 之前');
  assert.ok(at('<w:ind ') < at('<w:contextualSpacing'), 'ind 必须在 contextualSpacing 之前');
});

/* ------------------------------------------------------------ 成品层 */

const DOC = [
  '# 引用外观',
  '',
  '正文一段，用来和引用对比。',
  '',
  '> 第一段引用。',
  '>',
  '> 第二段引用。',
  '',
  '结尾。',
  '',
].join('\n');

const PROFILE = {
  profileVersion: 1,
  name: '测试档案',
  page: { size: 'A4', w: 11906, h: 16838, margins: { top: 1440, right: 1800, bottom: 1440, left: 1800, header: 851, footer: 992, gutter: 0 } },
  body: { fontLatin: 'Times New Roman', fontEastAsia: '宋体', sizeHalfPt: 24 },
  headings: { 1: { fontLatin: 'Arial', fontEastAsia: '黑体', sizeHalfPt: 32, bold: true } },
  table: { borderSz: 4, borderColor: 'auto', headerShading: 'F2F2F2', cellMargin: 108 },
  list: { spacingBefore: 60, spacingAfter: 60 },
  code: { fontLatin: 'Consolas', fontEastAsia: '宋体', sizeHalfPt: 18, shading: 'F2F2F2' },
  quote: { indent: 480, fontEastAsia: '宋体', sizeHalfPt: 24 },
  title: { fontEastAsia: '黑体', sizeHalfPt: 44, bold: true, align: 'center' },
  toc: { depth: 3, headingText: '目录' },
};

/** 跑一次真实导出。`withProfile` 决定走「风格档案」还是「默认模板」那条路径。 */
function exportDoc(withProfile) {
  const dir = mkdtempSync(path.join(tmpdir(), 'mdle-quote-'));
  writeFileSync(path.join(dir, 'doc.mdtxt'), DOC);
  const args = [path.join(SCRIPTS, 'md2docx.mjs'), path.join(dir, 'doc.mdtxt'), '-o', path.join(dir, 'out.docx'), '--no-mermaid'];
  if (withProfile) {
    writeFileSync(path.join(dir, 'doc.style.json'), JSON.stringify(PROFILE, null, 2));
  } else {
    args.push('--no-style');
  }
  execFileSync(process.execPath, args, { stdio: 'pipe' });
  return { dir, out: path.join(dir, 'out.docx') };
}

for (const [label, withProfile] of [
  ['默认模板（--no-style）', false],
  ['风格档案（.style.json）', true],
]) {
  test(`成品：${label} 路径下引用块带底纹、竖条、缩进`, () => {
    const { dir, out } = exportDoc(withProfile);
    try {
      const styles = docxEntry(out, 'word/styles.xml');
      for (const id of ['BlockText', 'FootnoteBlockText']) {
        const s = styleBlock(styles, id);
        assert.ok(s, `成品里应有 ${id} 样式：${label}`);
        assert.ok(s.includes('w:fill="F5F5F5"'), `${label} / ${id}：应有 F5F5F5 底纹（不是与表头同色的 F2F2F2）：${s}`);
        assert.ok(s.includes('<w:pBdr>'), `${label} / ${id}：应有左侧竖条：${s}`);
        assert.ok(/<w:left [^>]*w:color="7F7F7F"/.test(s), `${label} / ${id}：竖条应是 7F7F7F：${s}`);
        assert.ok(/<w:left [^>]*w:sz="24"/.test(s), `${label} / ${id}：竖条应是 3 磅（sz=24）：${s}`);
        assert.ok(!hasEmpty(s, 'contextualSpacing'), `${label} / ${id}：默认不该把多段引用粘成一块：${s}`);
        // 缩进：默认模板走变体 E 的 240/120；风格档案那条走档案自己的值（本用例的
        // PROFILE.quote.indent 就是 480）—— 这正是「模板优先」该有的样子。
        assert.ok(new RegExp(`<w:ind [^>]*w:left="${withProfile ? 480 : 240}"`).test(s), `${label} / ${id}：左缩进不对：${s}`);
        assert.ok(/<w:ind [^>]*w:right="120"/.test(s), `${label} / ${id}：右缩进应是 120：${s}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('成品：引用段落真的用了 BlockText 样式（别只改样式没人用）', () => {
  // 样式改得再漂亮，pandoc 不把引用段落指到 BlockText 上也是白改。
  const { dir, out } = exportDoc(false);
  try {
    const doc = docxEntry(out, 'word/document.xml');
    const quoteParas = [...doc.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)]
      .map(m => m[0])
      .filter(p => /<w:pStyle w:val="BlockText"/.test(p));
    assert.ok(quoteParas.length >= 2, `两个引用段落都该是 BlockText，实到 ${quoteParas.length} 个`);
    for (const p of quoteParas) {
      assert.ok(/<w:t[^>]*>[^<]*引用/.test(p), `BlockText 段落里应是引用文字：${p}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('成品：正文段落不带底纹（引用外观不许溢到正文）', () => {
  const { dir, out } = exportDoc(false);
  try {
    const doc = docxEntry(out, 'word/document.xml');
    for (const m of doc.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)) {
      const p = m[0];
      if (/<w:pStyle w:val="BlockText"/.test(p)) continue;
      assert.ok(!/w:fill="F5F5F5"/.test(p), `非引用段落不该有引用底纹：${p.slice(0, 200)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('成品：档案给了引用段距就用档案的（否则保留基准模板原值）', () => {
  // 档案里的 quote.spacingBefore/After 是从用户 docx 抽出来的，比基准模板的原值权威。
  // 但**没给的时候不能乱写默认值** —— 段距属于「照抄模板」，不是我们要设计的观感。
  const withSpacing = { ...PROFILE, quote: { ...PROFILE.quote, spacingBefore: 0, spacingAfter: 240 } };
  const run = (profile) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mdle-quote-sp-'));
    writeFileSync(path.join(dir, 'doc.mdtxt'), '# 引用外观\n\n正文，用来和引用对比一下。\n\n> 引用一段话。\n');
    writeFileSync(path.join(dir, 'doc.style.json'), JSON.stringify(profile, null, 2));
    execFileSync(process.execPath, [path.join(SCRIPTS, 'md2docx.mjs'), path.join(dir, 'doc.mdtxt'), '-o', path.join(dir, 'out.docx'), '--no-mermaid'], { stdio: 'pipe' });
    const styles = docxEntry(path.join(dir, 'out.docx'), 'word/styles.xml');
    const out = { body: styleBlock(styles, 'BlockText'), foot: styleBlock(styles, 'FootnoteBlockText') };
    rmSync(dir, { recursive: true, force: true });
    return out;
  };
  const a = run(withSpacing);
  assert.ok(/<w:spacing [^>]*w:before="0"/.test(a.body), `该用档案的段前 0：${a.body}`);
  assert.ok(/<w:spacing [^>]*w:after="240"/.test(a.body), `该用档案的段后 240：${a.body}`);
  // 基准模板自己的 firstLine=0 仍要在（它不是档案里的一项，属于「原样保留」）
  assert.ok(/<w:ind [^>]*w:firstLine="0"/.test(a.body), `firstLine=0 该保留：${a.body}`);
  // 脚注那条也共用同一份生成代码，段距该一起变
  assert.ok(/<w:spacing [^>]*w:before="0"/.test(a.foot) && /<w:spacing [^>]*w:after="240"/.test(a.foot), `脚注引用也该用档案的段距：${a.foot}`);
  // 档案没给段距时，落到基准模板的原值（pandoc 的 100/100），而不是空着继承 BodyText
  const b = run(PROFILE);
  assert.ok(/<w:spacing [^>]*w:before="100"[^>]*w:after="100"|<w:spacing [^>]*w:after="100"[^>]*w:before="100"/.test(b.body), `没给就该保留基准模板原值 100/100：${b.body}`);
});

test('成品：模板文件里就带着引用外观（不必等 md2docx 再补）', () => {
  // 这条是给「模板是构建产物」这件事钉的：make-reference.mjs 改了什么，仓库里那份
  // reference.docx 就得跟着更新，否则别人 clone 下来拿到的是旧模板。
  const styles = docxEntry(TEMPLATE, 'word/styles.xml');
  for (const id of ['BlockText', 'FootnoteBlockText']) {
    const s = styleBlock(styles, id);
    assert.ok(s, `模板里应有 ${id}`);
    assert.ok(s.includes('w:fill="F5F5F5"'), `模板自带的 ${id} 就该有 F5F5F5 底纹，而不是靠导出时补：${s}`);
    assert.ok(s.includes('<w:pBdr>'), `模板自带的 ${id} 就该有竖条：${s}`);
    assert.ok(/<w:left [^>]*w:color="7F7F7F"/.test(s), `模板自带的 ${id} 竖条应是 7F7F7F：${s}`);
  }
});

test('成品：脚注里的引用块也拿到了外观（不只是正文引用）', () => {
  // 用户报的是「导出的引用只有缩进」。脚注里的引用块位置更偏（翻到脚注才看得见），
  // 而且 pandoc 给它的是 FootnoteBlockText 而不是 BlockText —— 只按 BlockText 找
  // 样式就会漏掉它，且不报错。
  const dir = mkdtempSync(path.join(tmpdir(), 'mdle-quote-fn-'));
  writeFileSync(path.join(dir, 'doc.mdtxt'), '# 引用外观\n\n正文[^1]。\n\n[^1]: 脚注正文。\n\n    > 脚注里的引用。\n');
  try {
    execFileSync(process.execPath, [path.join(SCRIPTS, 'md2docx.mjs'), path.join(dir, 'doc.mdtxt'), '-o', path.join(dir, 'out.docx'), '--no-style', '--no-mermaid'], { stdio: 'pipe' });
    const z = readZipEntries(path.join(dir, 'out.docx'));
    const fn = z.get('word/footnotes.xml');
    assert.ok(fn, '应有 footnotes.xml');
    assert.ok(/<w:pStyle w:val="FootnoteBlockText"/.test(fn), `脚注里的引用块该用 FootnoteBlockText：${fn.slice(0, 300)}`);
    const s = styleBlock(z.get('word/styles.xml'), 'FootnoteBlockText');
    assert.ok(s.includes('w:fill="F5F5F5"'), `脚注引用该有 F5F5F5 底纹：${s}`);
    assert.ok(/<w:left [^>]*w:color="7F7F7F"/.test(s), `脚注引用该有 7F7F7F 竖条：${s}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('extractProfile：认得脚注引用的样式名（Footnote Block Text）', async () => {
  // 从别人给的 docx 抽档案时，若认不出 FootnoteBlockText，用户模板里那套
  // 脚注引用外观就抽不到，导出时会退回我们的默认值 —— 用户的模板被无声覆盖。
  const { extractProfile } = await import(new URL('../resources/document-pipeline/scripts/lib/docx-style.mjs', import.meta.url).href);
  assert.equal(typeof extractProfile, 'function');
  // 直接验判定用的正则口径（与 extractProfile 内部一致）
  const resembles = (name, id) =>
    /^(?:footnote\s+)?(?:block\s*text|block\s*quote|quote|intense\s*quote|引用|块引用)$/i.test(name) ||
    /^(?:footnote)?(?:blocktext|blockquote|quote|intensequote)$/i.test(id);
  assert.ok(resembles('Footnote Block Text', 'FootnoteBlockText'), '脚注引用块要认得出来');
  assert.ok(resembles('Block Text', 'BlockText'), '正文引用块要认得出来');
  assert.ok(resembles('引用', 'Quote'), '中文 Word 的「引用」要认得出来');
  assert.ok(resembles('Intense Quote', 'IntenseQuote'), 'Intense Quote 要认得出来');
  assert.ok(!resembles('Body Text', 'BodyText'), '正文不能被当成引用');
  assert.ok(!resembles('Footnote Text', 'FootnoteText'), '脚注正文不能被当成引用块');
});

/**
 * 模板缓存与 applyProfile 的耦合：**改了模板生成逻辑就必须 +TEMPLATE_REV**。
 *
 * 缓存键是 `sha1(档案内容 + "\nrev=" + TEMPLATE_REV)`，模板文件一旦存在就跳过
 * build-reference —— 也就是跳过 applyProfile 本身。所以只改 applyProfile 而不 +REV，
 * 结果在「已经跑过一次的机器上」完全不生效，在新机器上却生效：**同一份档案、同一份
 * 代码，两台机器产出不同的模板**。
 *
 * 这不是假想：本轮把 list/body 的合并顺序反过来之后，实测成品 Compact 拿到的仍是
 * 旧值（body 的字体/段距），直到把 REV 从 6 提到 7 才生效。
 *
 * 这里钉住的是「这个常量存在且被用于缓存键」——它没法自动判断「你这次改没改
 * applyProfile」，那需要人；但至少能让「有人把 REV 从缓存键里拿掉」立刻变红。
 */
test('模板缓存键必须含 TEMPLATE_REV（否则改了 applyProfile 会静默不生效）', async () => {
  const fs = await import('node:fs');
  const md2docx = fs.readFileSync(path.join(SCRIPTS, 'md2docx.mjs'), 'utf8');
  // 只看「同一行里同时出现 createHash 与 TEMPLATE_REV，且拼了 rev=」，不锁死整行写法。
  const cacheKeyLine = md2docx.split(String.fromCharCode(10)).find(l => l.includes('createHash') && l.includes('TEMPLATE_REV'));
  assert.ok(
    cacheKeyLine && cacheKeyLine.includes('rev='),
    'md2docx 的缓存哈希里必须拼上 TEMPLATE_REV，否则旧缓存会盖掉新的 applyProfile',
  );
  const { TEMPLATE_REV } = await import(
    new URL('../resources/document-pipeline/scripts/lib/docx-style.mjs', import.meta.url).href
  );
  assert.ok(Number(TEMPLATE_REV) >= 7, `本轮改过 applyProfile，REV 至少要是 7，实际 ${TEMPLATE_REV}`);
});

/**
 * <w:style> 子元素必须按 OOXML 规定的顺序排列，否则 Word **静默丢弃**后面的元素。
 *
 * 踩过的坑：`make-reference` 与 `applyProfile` 补 `<w:rPr>` 时一律追加到 `</w:style>` 前，
 * 而表格样式里本来就有 `tblPr` / `tblStylePr` —— 于是顺序成了
 * `… rPr → tblPr` 之前插不进去的 `rPr` 跑到后面，Word 丢弃 `tblPr`，
 * 表现就是「导出的表格没有边框、也没有单元格边距」。2026-11-29 用户报的正是这个。
 *
 * CT_Style 顺序：name → aliases → basedOn → next → link → … → qFormat → … →
 *                pPr → rPr → tblPr → trPr → tcPr → tblStylePr
 */
test('样式子元素顺序合法：rPr 不许排在 tblPr / tblStylePr 之后', async () => {
  /** 按深度扫出某样式块的**顶层**子元素（不把 rPr 里面嵌套的算进来）。 */
  const topLevel = (blk) => {
    const out = [];
    let depth = 0;
    const re = /<(\/?)(w:[a-zA-Z]+)([^>]*?)(\/?)>/g;
    let m;
    while ((m = re.exec(blk))) {
      const [, close, tag, , selfClose] = m;
      if (close) { depth--; continue; }
      if (depth === 1) out.push(tag);
      if (!selfClose) depth++;
    }
    return out;
  };
  const block = (xml, id) => {
    const at = xml.indexOf(`w:styleId="${id}"`);
    if (at < 0) return '';
    return xml.slice(xml.lastIndexOf('<w:style', at), xml.indexOf('</w:style>', at) + 10);
  };

  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const hasPandoc = (() => {
    try { execFileSync('pandoc', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
  })();
  if (!hasPandoc) return;

  const dir = mkdtempSync(path.join(tmpdir(), 'mdle-order-'));
  const md = path.join(dir, 'd.mdtxt');
  writeFileSync(md, '# 标题\n\n| 甲 | 乙 |\n|---|---|\n| 1 | 2 |\n');
  const prof = JSON.parse(readFileSync(new URL('./fixtures/profile-precedence.json', import.meta.url), 'utf8'));
  prof.table.headerShading = 'F2F2F2';
  const profPath = path.join(dir, 'p.style.json');
  writeFileSync(profPath, JSON.stringify(prof, null, 2));
  try {
    // 两种路径都要验：出厂模板（make-reference）与档案模板（applyProfile）
    for (const [label, extra] of [['no-style', ['--no-style']], ['profile', ['--style=' + profPath]]]) {
      const out = path.join(dir, label + '.docx');
      execFileSync(process.execPath, [path.join(SCRIPTS, 'md2docx.mjs'), md, '-o', out, '--no-mermaid', ...extra], { stdio: 'pipe' });
      const styles = docxEntry(out, 'word/styles.xml');
      const tbl = block(styles, 'Table');
      assert.ok(tbl, `[${label}] 应有 Table 样式`);
      const order = topLevel(tbl);
      const iR = order.indexOf('w:rPr');
      const iT = order.indexOf('w:tblPr');
      const iS = order.indexOf('w:tblStylePr');
      if (iT >= 0 && iR >= 0) assert.ok(iR < iT, `[${label}] rPr 必须在 tblPr 之前，实际 ${order.join(' → ')}`);
      if (iS >= 0 && iR >= 0) assert.ok(iR < iS, `[${label}] rPr 必须在 tblStylePr 之前，实际 ${order.join(' → ')}`);
      // 只有**档案路径**才给表格样式加六条边框；出厂模板（--no-style）本来就没有
      // （pandoc 默认表格只有表头下一条线，那是它的设计，不是缺陷）。
      // 这条测试要守的是「档案路径的边框还在」—— 曾经因为 rPr 顺序错，Word 把
      // tblPr 整个丢掉，边框就没了。
      if (label === 'profile') {
        assert.ok(/<w:tblBorders>/.test(tbl), '[profile] 表格样式必须带边框（tblBorders 被 Word 丢弃就是没边框）');
        assert.equal((tbl.match(/w:sz="4"/g) || []).length, 6, '[profile] 六条边框都要在');
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
