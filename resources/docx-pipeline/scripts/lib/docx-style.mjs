// scripts/lib/docx-style.mjs —— 风格档案（style profile）内核：从 docx 提取、把档案写进 Word 模板、两份档案比对
//
// 档案是一份可读可改的 JSON，描述「这份文档长什么样」：页面、正文、各级标题、表格、代码块、引用、目录。
// docx -> mdtxt 时自动抽出档案；mdtxt -> docx 时用同一份档案重建模板，从而把 round-trip 的风格漂移压到最小。
import fs from 'node:fs';
import path from 'node:path';
import { readZip, writeZip } from './zip.mjs';

const R = (s, f = '') => new RegExp(s, f);

/**
 * 往 <w:style> 里补 <w:rPr>，**按 OOXML 规定的顺序插入**。
 *
 * CT_Style 的子元素顺序是：name → aliases → basedOn → next → link → autoRedefine →
 * hidden → uiPriority → semiHidden → unhideWhenUsed → qFormat → locked → personal →
 * personalCompose → personalReply → rsid → pPr → rPr → tblPr → trPr → tcPr → tblStylePr。
 *
 * 为什么不能直接拼到 </w:style> 前（曾经的写法）：表格样式里本来就有 tblPr 与
 * tblStylePr，追加 rPr 会让顺序变成 … → tblPr → tblStylePr → rPr。Word 不报错，
 * 只是**静默丢弃** rPr 之后的 tblPr —— 表现就是「导出的表格没有边框、也没有单元格边距」。
 * 这个 bug 存在了很久，2026-11-29 由用户「导出的文档没有了表格框图」发现。
 *
 * 插到 tblPr / trPr / tcPr / tblStylePr 中**最靠前**的那个之前；没有就插到
 * pPr 之后；再没有就追加到末尾（此时没有会被 rPr 遮挡的元素，顺序天然合法）。
 */
export function ensureRPr(blockXml, rPrXml) {
  if (/<w:rPr>/.test(blockXml)) return blockXml.replace(/<w:rPr>/, rPrXml.replace(/<\/w:rPr>$/, ''));
  const anchor = ['<w:tblPr>', '<w:trPr>', '<w:tcPr>', '<w:tblStylePr']
    .map((tag) => blockXml.indexOf(tag))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b)[0];
  if (anchor !== undefined) return blockXml.slice(0, anchor) + rPrXml + blockXml.slice(anchor);
  const pPr = blockXml.indexOf('</w:pPr>');
  if (pPr >= 0) return blockXml.slice(0, pPr + 8) + rPrXml + blockXml.slice(pPr + 8);
  return blockXml.replace(/<\/w:style>/, rPrXml + '</w:style>');
}

/**
 * 脚注字号：按 Word 惯例比正文小一档，**由正文字号推导**，不写死。
 *
 * 用 `- 3`（半磅，即 1.5pt）而不是枚举「小四→五号、五号→小五 …」：
 *   - 24（12pt 小四）→ 21（10.5pt 五号）
 *   - 21（10.5pt 五号）→ 18（9pt 小五）
 *   - 28（14pt 四号）→ 25（12.5pt）
 * 枚举表在用户自定义字号（如 22 / 26）上会落空成「不缩小」；连续缩小一档
 * 在任何正文字号下都成立。下限 12（6pt）防止极小字号被减成 0 —— 0 会让 Word
 * 静默回退到默认字号，等于把脚注放大回正文。
 */
export const footnoteSizeOf = (bodySizeHalfPt) => Math.max(12, Number(bodySizeHalfPt || 24) - 3);
export const PROFILE_VERSION = 1;
// 模板生成算法版本：改了 applyProfile 的写法就 +1，避免旧缓存模板被当成新结果复用。
//
// 7：list/body 合并顺序改成「列表优先」。这一改**必须** +1 —— 旧缓存模板里 Compact
// 的字体与段距还是被正文覆盖的版本，缓存命中时 applyProfile 根本不跑，改动会静默失效。
// 这不是假设：改完没 +1 时实测过，成品 Compact 拿到的仍是 body 的值。
// 9：Table 样式改用「先剥旧 tblPr/tblStylePr、再按顺序重拼」。
// 10：FootnoteText 显式写「比正文小一档」的字号（applyProfile / style-override）。
// 8：ensureRPr 修复 <w:rPr> 的插入顺序。旧缓存模板里表格样式的 rPr 排在 tblPr 之后，
// Word 会静默丢弃 tblPr —— 表现是「导出的表格没有边框」。缓存命中时同样不会重跑。
export const TEMPLATE_REV = '10';

/**
 * 校验一份风格档案里**必填**的字段，返回缺/坏字段的具名清单（空数组 = 通过）。
 *
 * 为什么必须显式校验、而不是靠 `??` 兜底：applyProfile 里这几个字段是**直接解引用**的
 * （`profile.page.margins`、`profile.body.fontLatin`、`profile.title`）。
 * 缺一个就抛 TypeError，而 md2docx 收到子进程失败后只打印一句
 * 「退回默认模板」就继续 —— 用户拿到的是**样式全丢的成品**，扩展还报成功。
 * 2026-11-29 实测：删掉 page / body / headings / title 任意一个，就是这个下场。
 *
 * `headings` 这里只要求「1–6 级里至少有一级」—— 抽取器只记录源文档用过的级别，
 * 要求必须有 1 级会把合法档案判成坏档案（见下方标题那段的注释）。
 *
 * 为什么不给出厂默认值兜底：档案是从**用户自己的 docx** 抽出来的，缺字段说明抽取
 * 或者手工编辑出了问题。静默按 A4 / 宋体 12pt 导出一份「看着正常但不是你要的版式」，
 * 比直接报错难发现得多 —— 这个项目反复栽在静默上。四个字段都是版式的基本盘，
 * 缺失一定是故障，不是用户的偏好。
 */
export function validateProfile(profile) {
  const missing = [];
  if (!profile || typeof profile !== 'object') return ['整个档案不是对象'];

  if (!profile.page || typeof profile.page !== 'object') missing.push('page');
  else {
    for (const k of ['w', 'h']) {
      if (typeof profile.page[k] !== 'number') missing.push(`page.${k}`);
    }
    const m = profile.page.margins;
    if (!m || typeof m !== 'object') missing.push('page.margins');
    else {
      for (const k of ['top', 'right', 'bottom', 'left', 'header', 'footer']) {
        if (typeof m[k] !== 'number') missing.push(`page.margins.${k}`);
      }
    }
  }

  if (!profile.body || typeof profile.body !== 'object') missing.push('body');
  else {
    if (typeof profile.body.fontEastAsia !== 'string' || !profile.body.fontEastAsia) missing.push('body.fontEastAsia');
    if (typeof profile.body.sizeHalfPt !== 'number' || !(profile.body.sizeHalfPt > 0)) missing.push('body.sizeHalfPt');
  }

  // 标题：至少要有一级（1–6 任一）。缺某一级是正常的（源文档里没有该级标题），
  // applyProfile 对缺级本来就是 `continue`。
  //
  // 曾经这里写的是「必须有 1 级」。而抽取器只记录源文档**实际用过**的级别 ——
  // 一份用 `##` 起头、把唯一一个 `#` 当封面标题的文档（`# 标题` 是全文唯一的 H1，
  // 在《示例文档》里就是这样），抽出来只有 2/3/4 级，于是自己抽出的
  // 档案过不了自己的校验：2026-11-29 用户报「导出失败」，卡的就是这一条。
  // 审查时的实验（删 1 级看会不会崩）没覆盖到「源文档本来就没有 1 级」这个真实场景。
  if (!profile.headings || typeof profile.headings !== 'object') missing.push('headings');
  else if (![1, 2, 3, 4, 5, 6].some((lv) => profile.headings[lv])) missing.push('headings（1–6 级一个都没有）');

  if (!profile.title || typeof profile.title !== 'object') missing.push('title');

  return missing;
}

/** 把校验结果写成一句人能看懂的错误（给 CLI 直接打印）。 */
export function formatProfileProblems(profilePath, missing) {
  return (
    `❌ 风格档案缺字段，已中止（不让「样式全丢的成品」溜出去）：${profilePath}\n` +
    `   缺失/非法：${missing.join('、')}\n` +
    `   这些字段版式的基本盘，没有安全的默认值可填：填出厂值会导出一份「看着正常但不是你要的版式」的文档。\n` +
    `   修法：用 extract-style.mjs 从原始 docx 重新抽一份档案，或按缺失项补齐 JSON。`
  );
}


/**
 * 引用块（pandoc 的 BlockText 样式）的默认外观 —— 浅灰底 + 左侧深灰竖条 + 缩进，
 * 而不是只有缩进。
 *
 * 用户原话：「导出 docx 的 markdown 引用，只有缩进，可以采用 markdown 渲染的样式，
 * 采用灰色调」。pandoc 默认的 BlockText 只写了 `ind left=480 right=480`，在 Word 里
 * 就是「一段缩进的普通文字」，和正文没有视觉区分。
 *
 * **这一组值不是自己挑的，是照一份现成的参照件抄的。** 那一份从 5 个对比样例里
 * 选定了「变体 E」，取值如下：
 *
 *  - `shading` 用 `F5F5F5`，**不是** `F2F2F2`。F2F2F2 与表格表头底纹**完全同色**，
 *    引用块紧挨表格时会被读成表格的延伸（那份选型记录里就是这么否掉变体 D 的）。
 *  - `borderLeft` 用 `7F7F7F` / `sz=24`（3 磅）/ `space=8`：比浅灰竖条重，底色浅了
 *    就得靠竖条把块框住，否则整块会「浮」起来。
 *  - `indent` 缩到 `240` + `indentRight: 120`：底色已经把块框出来了，不再靠大缩进
 *    区分，横向省出的位置留给宽表格。
 *  - **不给字色**（Word 里就是 `w:color w:val="auto"`，即正文色）。上一版在这里写了
 *    `595959`，与参考件不一致 —— 灰底灰字加一起对比度太低，满页表格的文档里反而
 *    更难读。
 *
 * 用户模板里若自带引用样式（从公司 Word 文档抽的档案），extractProfile 会把那套
 * 值填进 profile.quote，这里的默认值就不生效 —— 模板里的值优先于我们的默认值。
 */
export const DEFAULT_QUOTE = {
  indent: 240,
  indentRight: 120,
  shading: 'F5F5F5',
  borderLeft: { sz: 24, space: 8, color: '7F7F7F' },
};

/**
 * 从文档里的引用段落抽出「外观」（底纹 / 左竖条 / 字色 / 左缩进 / 段距）。
 *
 * 只返回**抽到**的字段，没抽到的不出现 —— 调用方用 `{...DEFAULT_QUOTE, ...}` 兜底，
 * 于是「公司模板配了引用样式」和「模板没配」两种情况都能得到合理结果，而不是让
 * 空值把默认值盖掉。
 */
function quoteAppearance(samples) {
  const out = {};
  const shading = mode(samples.map((x) => x.shading));
  const border = samples.map((x) => x.borderLeft).find(Boolean);
  const color = mode(samples.map((x) => x.color));
  const indent = mode(samples.map((x) => x.indLeft));
  if (shading) out.shading = shading;
  if (border) out.borderLeft = border;
  if (color && color !== 'auto') out.color = color;
  if (indent != null) out.indent = indent;
  // 段距只在源文档的引用段**自己确实写了**时才抽出来（own*，不含 docDefaults 兜底）：
  // 它是「照抄用户模板」而不是我们的观感，所以不能给默认值（给了就等于每次导出都
  // 盖掉模板自己的设置），也不能拿 docDefaults 兜底值去填（那会把继承关系钉死）。
  const before = mode(samples.map((x) => x.ownSpacingBefore));
  const after = mode(samples.map((x) => x.ownSpacingAfter));
  if (before != null) out.spacingBefore = before;
  if (after != null) out.spacingAfter = after;
  return out;
}

/**
 * 引用家族：pandoc 把引用块发成两个不同的段落样式 —— 正文里的用 `BlockText`，
 * **脚注里的用 `FootnoteBlockText`**（`FootnoteBlockText` 的 basedOn 是 `FootnoteText`，
 * 所以它天然继承脚注的小字号）。
 *
 * 两个都必须在清单里：只改 `BlockText` 的话，脚注里的引用仍然是「一段缩进的普通
 * 文字」—— 用户在 Word 里翻到脚注时会看到两种引用长相不一样，却没有任何报错。
 * 实测确认过：只改 BlockText 时，成品 styles.xml 里 FootnoteBlockText 的
 * pBdr / shd / color / contextualSpacing 四项全无。
 */
export const QUOTE_STYLE_IDS = ['BlockText', 'FootnoteBlockText'];

/**
 * 引用的「装饰」部分：与字体、字号无关的那几项。
 *
 * 单独拆出来是给脚注引用用的 —— 见 applyQuoteStyle 里为什么脚注只拿装饰。
 */
const quoteDecoration = (q) => ({
  color: q.color,
  indLeft: q.indent == null ? DEFAULT_QUOTE.indent : q.indent,
  indRight: q.indentRight == null ? null : q.indentRight,
  shading: q.shading || null,
  borderLeft: q.borderLeft || null,
  // contextualSpacing **默认关**，与参照件（变体 E）一致：它让相邻同款段落之间
  // 不留段距，多段引用会粘连成一整块。参考件没开，Word 也据此把引用段落渲染成
  // 普通的 `MsoBlockText`（开了会变成 `MsoBlockTextCxSpFirst/Middle/Last` 三件套，
  // 段距被吃掉）。要粘成一块的模板可以显式写 `"contextualSpacing": true`。
  contextualSpacing: q.contextualSpacing === true,
});

/**
 * 取某个样式**自己**的段距/首行缩进，好让 patchStyle 整段替换 pPr 时把它们带上。
 *
 * 为什么必须带：`patchStyle` 是**整段替换** `<w:pPr>`，没传的项就等于从样式里删掉。
 * pandoc 给引用样式写的是 `spacing before=100 after=100` + `ind firstLine=0`，
 * 一经替换就变成「没有 spacing」→ 继承 BodyText 的 180/180，引用比 pandoc 原意更松；
 * `firstLine=0` 更隐蔽：它本来是**取消**首行缩进的（中文公文模板常在 docDefaults
 * 里设首行缩进两字符），删掉之后引用段会跟着缩进两字符。
 *
 * 这两项都没进 DEFAULT_QUOTE —— 它们是「沿用模板原样」，不是我们要设计的观感。
 */
const ownParagraphSpacing = (stylesXml, styleId) => {
  const st = parseStyles(stylesXml).get(styleId);
  if (!st) return {};
  const p = pPrOf(st.pPr);
  return {
    spacingBefore: p.before,
    spacingAfter: p.after,
    line: p.line,
    lineRule: p.lineRule,
    firstLine: p.firstLine,
  };
};

/**
 * 把引用外观写进 styles.xml，返回新 XML。
 *
 * 单独导出而不是塞在 applyProfile 里，是因为**两条导出路径都要用它**：
 * 走风格档案时由 applyProfile 调，不做档案（默认模板）时由 make-reference.mjs 调。
 * 只改一处的话，用户不带模板导出时引用仍然只有缩进 —— 而「默认就该像 Markdown
 * 渲染」正是这次的诉求。
 *
 * 两个样式**在样式表里显式写成一样**，而不是让 FootnoteBlockText 去 basedOn
 * BlockText：继承只能拿到「它自己没定义」的那几项，而它自己就定义了 ind，于是
 * 结果是「一半继承一半覆盖」—— 以后调引用外观时，「脚注那条为什么没跟着变」
 * 会成为下一个坑。显式写两份，用同一份代码生成，改一处两处都变。
 */
export function applyQuoteStyle(stylesXml, quote) {
  const q = { ...DEFAULT_QUOTE, ...(quote || {}) };
  let xml = stylesXml;
  for (const id of QUOTE_STYLE_IDS) {
    // 先记下这个样式自己原有的段距与首行缩进 —— patchStyle 整段替换 pPr，
    // 不带上就等于把它们删了（见 ownParagraphSpacing 的注释）。
    const keep = ownParagraphSpacing(xml, id);
    // 档案里带了引用段距就用档案的（那是从用户模板抽出来的，比基准模板的原值更权威）；
    // 没带就保留基准模板的原值。两者都不是 DEFAULT_QUOTE 的默认值 —— 段距属于
    // 「照抄模板」，不是我们要设计的观感。
    if (q.spacingBefore != null) keep.spacingBefore = q.spacingBefore;
    if (q.spacingAfter != null) keep.spacingAfter = q.spacingAfter;
    // 脚注引用**只给装饰，不给字体字号**：脚注的字号按 Word 惯例比正文小一档
    // （FootnoteBlockText basedOn FootnoteText），把正文的字号一起写上去会让
    // 脚注里的引用比周围脚注文字还大。字体同理，交给 FootnoteText → Normal
    // → docDefaults 那条链，别在这里截断。
    const props =
      id === 'BlockText'
        ? { ...keep, fontLatin: q.fontLatin, fontEastAsia: q.fontEastAsia, sizeHalfPt: q.sizeHalfPt, ...quoteDecoration(q) }
        : { ...keep, ...quoteDecoration(q) };
    xml = patchStyle(xml, id, props).xml;
  }
  return xml;
}

// ---------------------------------------------------------------- 基础解析
export function parseStyles(stylesXml) {
  const map = new Map();
  for (const m of stylesXml.matchAll(R('<w:style [^>]*>[\\s\\S]*?<\\/w:style>', 'g'))) {
    const block = m[0];
    const id = (block.match(/w:styleId="([^"]+)"/) || [])[1];
    if (!id) continue;
    map.set(id, {
      id,
      type: (block.match(/w:type="([a-z]+)"/) || [])[1] || 'paragraph',
      name: (block.match(/<w:name w:val="([^"]+)"/) || [])[1] || id,
      basedOn: (block.match(/<w:basedOn w:val="([^"]+)"/) || [])[1] || null,
      rPr: (block.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/) || [])[1] || '',
      pPr: (block.match(/<w:pPr>([\s\S]*?)<\/w:pPr>/) || [])[1] || '',
      tblPr: (block.match(/<w:tblPr>([\s\S]*?)<\/w:tblPr>/) || [])[1] || '',
      block,
    });
  }
  return map;
}

// 布尔开关：pandoc 会把空元素重写成 <w:b />（带空格），也可能写 w:val="0" 表示关
const flagOn = (xml, tag) => {
  const m = xml.match(new RegExp('<w:' + tag + '(?:\\s+w:val="([^"]+)")?\\s*(?:/>|>)'));
  if (!m) return false;
  const v = (m[1] || '').toLowerCase();
  return m[1] === undefined ? true : !['0', 'false', 'none', 'off'].includes(v);
};

export function rPrOf(xml, theme) {
  const f = (xml.match(/<w:rFonts[^>]*\/>/) || [])[0] || '';
  const sz = (xml.match(/<w:sz w:val="(\d+)"/) || [])[1];
  const pickFont = (explicit, themeKey) => {
    if (explicit) return explicit;
    const tk = themeKey && (f.match(new RegExp('w:' + themeKey + '="([^"]+)"')) || [])[1];
    if (tk && theme) return theme[tk] || null;
    return null;
  };
  return {
    ascii: pickFont((f.match(/w:ascii="([^"]*)"/) || [])[1], 'asciiTheme'),
    hAnsi: pickFont((f.match(/w:hAnsi="([^"]*)"/) || [])[1], 'hAnsiTheme'),
    eastAsia: pickFont((f.match(/w:eastAsia="([^"]*)"/) || [])[1], 'eastAsiaTheme'),
    cs: pickFont((f.match(/w:cs="([^"]*)"/) || [])[1], 'cstheme'),
    sz: sz ? Number(sz) : null,
    color: (xml.match(/<w:color w:val="([^"]+)"/) || [])[1] || null,
    bold: flagOn(xml, 'b'),
    italic: flagOn(xml, 'i'),
  };
}

// theme1.xml -> { majorEastAsia, minorEastAsia, majorLatin, minorLatin }（注意命名空间是 a:）
export function parseTheme(xml) {
  if (!xml) return null;
  const out = {};
  for (const m of xml.matchAll(/<(?:w|a):(major|minor)Font>([\s\S]*?)<\/(?:w|a):\1Font>/g)) {
    const latin = (m[2].match(/<a:latin typeface="([^"]*)"/) || [])[1];
    const ea = (m[2].match(/<a:ea typeface="([^"]*)"/) || [])[1];
    out[m[1] + 'Latin'] = latin || null;
    out[m[1] + 'EastAsia'] = ea || null;
  }
  return out;
}

export function pPrOf(xml) {
  const sp = (xml.match(/<w:spacing([^/>]*)\/>/) || [])[1] || '';
  const ind = (xml.match(/<w:ind([^/>]*)\/>/) || [])[1] || '';
  const num = (xml.match(/<w:numId w:val="(\d+)"/) || [])[1];
  return {
    before: sp && /w:before="(\d+)"/.test(sp) ? Number(sp.match(/w:before="(\d+)"/)[1]) : null,
    after: sp && /w:after="(\d+)"/.test(sp) ? Number(sp.match(/w:after="(\d+)"/)[1]) : null,
    line: sp && /w:line="(\d+)"/.test(sp) ? Number(sp.match(/w:line="(\d+)"/)[1]) : null,
    lineRule: (sp.match(/w:lineRule="([^"]+)"/) || [])[1] || null,
    indLeft: ind && /w:left="(-?\d+)"/.test(ind) ? Number(ind.match(/w:left="(-?\d+)"/)[1]) : null,
    firstLine: ind && /w:firstLine="(\d+)"/.test(ind) ? Number(ind.match(/w:firstLine="(\d+)"/)[1]) : null,
    hanging: ind && /w:hanging="(\d+)"/.test(ind) ? Number(ind.match(/w:hanging="(\d+)"/)[1]) : null,
    align: (xml.match(/<w:jc w:val="([^"]+)"/) || [])[1] || null,
    keepNext: flagOn(xml, 'keepNext'),
    pageBreakBefore: flagOn(xml, 'pageBreakBefore'),
    outlineLvl: (xml.match(/<w:outlineLvl w:val="(\d)"/) || [])[1],
    numId: num ? Number(num) : null,
  };
}

const mode = (vals) => {
  const c = new Map();
  for (const v of vals) if (v !== null && v !== undefined) c.set(v, (c.get(v) || 0) + 1);
  let best = null, n = 0;
  for (const [k, v] of c) if (v > n) ((best = k), (n = v));
  return best;
};

// ---------------------------------------------------------------- 提取
export function extractProfile(docxPath, meta = {}) {
  const parts = readZip(fs.readFileSync(docxPath));
  const doc = (parts.get('word/document.xml') || Buffer.from('')).toString('utf8');
  const stylesXml = (parts.get('word/styles.xml') || Buffer.from('')).toString('utf8');
  const styles = parseStyles(stylesXml);
  const theme = parseTheme((parts.get('word/theme/theme1.xml') || Buffer.from('')).toString('utf8'));
  const defaults = rPrOf((stylesXml.match(/<w:docDefaults>[\s\S]*?<\/w:docDefaults>/) || [])[0] || '', theme);
  const defaultP = pPrOf((stylesXml.match(/<w:docDefaults>[\s\S]*?<\/w:docDefaults>/) || [])[0] || '');

  const styleIdByLevel = new Map(); // 大纲级别 -> styleId
  for (const [, s] of styles) {
    const lv = (s.name.match(/^(?:heading|标题)\s*([1-9])$/i) || [])[1];
    if (lv) styleIdByLevel.set(Number(lv), s.id);
  }

  const paras = doc.match(R('<w:p(?: [^>]*)?>[\\s\\S]*?<\\/w:p>', 'g')) || [];
  const inTable = new Set();
  for (const t of doc.matchAll(R('<w:tbl>[\\s\\S]*?<\\/w:tbl>', 'g'))) {
    for (const p of t[0].matchAll(R('<w:p(?: [^>]*)?>[\\s\\S]*?<\\/w:p>', 'g'))) inTable.add(p[0].slice(0, 120));
  }

  const samples = { body: [], headings: { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] }, table: [], list: [], quote: [] };
  for (const p of paras) {
    const text = [...p.matchAll(R('<w:t(?: [^>]*)?>([\\s\\S]*?)</w:t>', 'g'))].map((m) => m[1]).join('').trim();
    if (!text) continue;
    const pPr = (p.match(/<w:pPr>[\s\S]*?<\/w:pPr>/) || [])[0] || '';
    const sid = (pPr.match(/<w:pStyle w:val="([^"]+)"/) || [])[1];
    const st = sid ? styles.get(sid) : null;
    const lvlFromStyle = st ? (st.name.match(/^(?:heading|标题)\s*([1-9])$/i) || [])[1] : null;
    const lvlFromOutline = (pPr.match(/<w:outlineLvl w:val="(\d)"/) || [])[1];
    const lvl = lvlFromStyle ? Number(lvlFromStyle) : lvlFromOutline !== undefined ? Number(lvlFromOutline) + 1 : null;
    const runs = [...p.matchAll(R('<w:r(?: [^>]*)?>([\\s\\S]*?)</w:r>', 'g'))]
      .map((m) => m[1])
      .filter((r) => /<w:t[ >]/.test(r));
    const runProps = runs.map((r) => rPrOf(r, theme));
    const eff = (key) => mode(runProps.map((x) => x[key] ?? (st ? (rPrOf(st.rPr, theme)[key] ?? defaults[key]) : defaults[key])));
    // 引用段：pandoc 用 BlockText（脚注里是 FootnoteBlockText，见 QUOTE_STYLE_IDS），
    // Word 原生用 Quote / Intense Quote / 中文「引用」。
    // 样式名与 styleId 两头认，因为中文 Word 的样式名是「引用」而不是 Quote；
    // 名字里的 "footnote " 前缀可有可无（Footnote Block Text 也是引用块）。
    const isQuote =
      !!st &&
      (/^(?:footnote\s+)?(?:block\s*text|block\s*quote|quote|intense\s*quote|引用|块引用)$/i.test(st.name) ||
        /^(?:footnote)?(?:blocktext|blockquote|quote|intensequote)$/i.test(st.id));
    // 底纹与左竖条常只在样式里（段落本身没有），所以 pPr 与样式的 pPr 一起看。
    const pPrAll = pPr + (st ? st.pPr : '');
    const shd = (pPrAll.match(/<w:shd[^>]*w:fill="([0-9A-Fa-f]{6})"/) || [])[1];
    const bd = pPrAll.match(/<w:left w:val="[^"]*"[^>]*w:sz="(\d+)"[^>]*w:color="([^"]+)"/);
    const base = {
      fontLatin: eff('ascii') || eff('hAnsi'),
      fontEastAsia: eff('eastAsia'),
      sizeHalfPt: eff('sz'),
      // 段落级 bold 只能看「多数 run」——原文里一段通常只有几个词加粗，
      // 用 some() 会把「含任意加粗词」的段落判成整段加粗，进而把正文样式写成 bold。
      bold: (() => {
        const styleBold = st ? rPrOf(st.rPr, theme).bold : false;
        if (!runProps.length) return styleBold;
        const nb = runProps.filter((x) => x.bold).length;
        return nb === 0 ? styleBold : nb * 2 > runProps.length;
      })(),
      color: eff('color'),
      spacingBefore: pPrOf(pPr).before ?? (st ? pPrOf(st.pPr).before : null) ?? defaultP.before,
      spacingAfter: pPrOf(pPr).after ?? (st ? pPrOf(st.pPr).after : null) ?? defaultP.after,
      // 只算「段落自己或它那个样式自己」写的段距，**不含 docDefaults 兜底**。
      // 引用段距要用这一对：带兜底的话，源文档的引用样式若靠 basedOn 继承段距，
      // 抽出来的是 docDefaults 的值，再显式写回就把「继承 BodyText」钉成了固定值
      // —— 实测踩过：pandoc 基线的 docDefaults 是 200、BodyText 是 180，
      // 于是重导后引用段的段距从 180 变成 200（看似无事，实为漂移）。
      ownSpacingBefore: pPrOf(pPr).before ?? (st ? pPrOf(st.pPr).before : null),
      ownSpacingAfter: pPrOf(pPr).after ?? (st ? pPrOf(st.pPr).after : null),
      line: pPrOf(pPr).line ?? (st ? pPrOf(st.pPr).line : null) ?? defaultP.line,
      lineRule: pPrOf(pPr).lineRule ?? (st ? pPrOf(st.pPr).lineRule : null) ?? defaultP.lineRule,
      align: pPrOf(pPr).align,
      indLeft: pPrOf(pPr).indLeft ?? (st ? pPrOf(st.pPr).indLeft : null),
      shading: shd || null,
      borderLeft: bd ? { sz: Number(bd[1]), color: bd[2] } : null,
    };
    if (lvl && samples.headings[lvl]) samples.headings[lvl].push(base);
    else if (inTable.has(p.slice(0, 120))) samples.table.push(base);
    else if (isQuote) samples.quote.push(base);
    else if (pPr.includes('<w:numPr>')) samples.list.push(base);
    else if (text.length > 12) samples.body.push(base);
  }

  /**
   * Reduce a list of samples to one representative value per property.
   *
   * `align` is opt-in. Paragraph alignment is the one property where a
   * per-paragraph override (`<w:jc w:val="center"/>` written on the paragraph
   * itself, not inherited from its style) is almost always about THAT paragraph
   * - a cover line, a signature block, a table caption - and says nothing about
   * body text. Taking the mode over all body samples meant a template whose
   * cover page had a few centred lines produced `body.align = "center"`, which
   * applyProfile then wrote into Normal / BodyText / FirstParagraph: **every
   * paragraph in the export came out centred**. Reported by the user.
   *
   * Headings and tables still want alignment (a centred heading is a real
   * design decision), so callers opt in explicitly.
   */
  const pick = (arr, { withAlign = false } = {}) => ({
    fontLatin: mode(arr.map((x) => x.fontLatin)),
    fontEastAsia: mode(arr.map((x) => x.fontEastAsia)),
    sizeHalfPt: mode(arr.map((x) => x.sizeHalfPt)),
    bold: arr.length ? arr.filter((x) => x.bold).length * 2 > arr.length : false,
    color: mode(arr.map((x) => x.color)),
    spacingBefore: mode(arr.map((x) => x.spacingBefore)),
    spacingAfter: mode(arr.map((x) => x.spacingAfter)),
    line: mode(arr.map((x) => x.line)),
    lineRule: mode(arr.map((x) => x.lineRule)),
    ...(withAlign ? { align: mode(arr.map((x) => x.align)) } : {}),
  });

  // 页面
  const sect = (doc.match(R('<w:sectPr[\\s\\S]*?<\\/w:sectPr>')) || [])[0] || '';
  const pgSz = (sect.match(/<w:pgSz([^/>]*)\/>/) || [])[1] || '';
  const pgMar = (sect.match(/<w:pgMar([^/>]*)\/>/) || [])[1] || '';
  const num = (s, k, d) => { const m = (s || '').match(new RegExp('w:' + k + '="(-?\\d+)"')); return m ? Number(m[1]) : d; };
  const w = num(pgSz, 'w', 11906), h = num(pgSz, 'h', 16838);
  const near = (x, y, tol) => Math.abs(x - y) <= tol;
  const pageSize = near(w, 11906, 40) && near(h, 16838, 40) ? 'A4' : near(w, 12240, 40) && near(h, 15840, 40) ? 'Letter' : 'custom';

  // 表格边框/底纹
  const tbl = (doc.match(R('<w:tbl>')) || [])[0];
  const tblPr = tbl ? (doc.match(/<w:tblPr>([\s\S]*?)<\/w:tblPr>/) || [])[1] || '' : '';
  const shd = (doc.match(/<w:shd w:val="clear" w:color="auto" w:fill="([0-9A-Fa-f]{6})"/) || [])[1] || null;
  // 边框粗细：内联 tblPr 没有就退到表格样式里找；取最常见的 sz（Word 单位 1/8 磅）
  const borderSizes = [...tblPr.matchAll(/<w:(?:top|bottom|left|right|insideH|insideV)[^>]*w:sz="(\d+)"/g)].map((m) => Number(m[1]));
  const tblStyleId = (tblPr.match(/<w:tblStyle w:val="([^"]+)"/) || [])[1];
  if (!borderSizes.length && tblStyleId && styles.get(tblStyleId))
    for (const m of (styles.get(tblStyleId).tblPr || '').matchAll(/<w:(?:top|bottom|left|right|insideH|insideV)[^>]*w:sz="(\d+)"/g)) borderSizes.push(Number(m[1]));
  const borderSz = mode(borderSizes);

  // 代码/等宽：只认真正的等宽字体，否则用 Consolas（别把正文字体当代码字体）
  const MONO = /consolas|courier|mono|menlo|monaco|source code|sarasa|jetbrains/i;
  let mono = null;
  for (const [, s] of styles) if (/code|source|verbatim|html/i.test(s.name) || /code|source/i.test(s.id)) { const f = rPrOf(s.rPr, theme); if (f.ascii && MONO.test(f.ascii)) { mono = { ascii: f.ascii, eastAsia: f.eastAsia, sz: f.sz }; break; } }
  if (!mono) {
    const fonts = [];
    for (const m of doc.matchAll(/<w:rFonts[^>]*w:ascii="([^"]+)"/g)) if (MONO.test(m[1])) fonts.push(m[1]);
    mono = { ascii: mode(fonts) || 'Consolas', eastAsia: null, sz: null };
  }

  const headings = {};
  for (const lv of [1, 2, 3, 4, 5, 6]) {
    const s = samples.headings[lv];
    if (!s.length) continue;
    const h = { ...pick(s, { withAlign: true }), samples: s.length };
    // 标题字体常常只写在主题里（majorFont）；抽不到就逐级回退，并标记为推断值
    if (!h.fontEastAsia) h.fontEastAsia = (theme && theme.majorEastAsia) || (theme && theme.minorEastAsia) || pick(samples.body).fontEastAsia || '黑体', (h.fontInferred = true);
    if (!h.fontLatin) h.fontLatin = (theme && theme.majorLatin) || (theme && theme.minorLatin) || pick(samples.body).fontLatin || 'Times New Roman';
    headings[lv] = h;
  }

  return {
    profileVersion: PROFILE_VERSION,
    name: meta.name || path.basename(docxPath).replace(/\.docx$/i, ''),
    source: path.basename(docxPath),
    extractedAt: new Date().toISOString().slice(0, 10),
    units: { size: '半磅（24=12pt 小四，21=10.5pt 五号，32=16pt 三号）', spacing: '缇（twip，240=12pt=1行）', line: '行距：360=1.5倍，240=单倍（lineRule=auto）' },
    page: {
      size: pageSize,
      w, h,
      margins: { top: num(pgMar, 'top', 1440), right: num(pgMar, 'right', 1800), bottom: num(pgMar, 'bottom', 1440), left: num(pgMar, 'left', 1800), header: num(pgMar, 'header', 851), footer: num(pgMar, 'footer', 992), gutter: num(pgMar, 'gutter', 0) },
    },
    body: { ...pick(samples.body), samples: samples.body.length },
    headings,
    table: {
      borderSz: borderSz == null || borderSz === 0 ? 4 : borderSz,
      borderColor: (tblPr.match(/<w:top w:val="single"[^>]*w:color="([^"]+)"/) || [])[1] || 'auto',
      headerShading: shd,
      cellMargin: num((tblPr.match(/<w:tblCellMar>([\s\S]*?)<\/w:tblCellMar>/) || [])[1], 'left', 108),
      ...pick(samples.table, { withAlign: true }),
      samples: samples.table.length,
    },
    list: { ...pick(samples.list), samples: samples.list.length },
    code: { fontLatin: mono.ascii, fontEastAsia: mono.eastAsia || '宋体', sizeHalfPt: mono.sz || 18, shading: 'F2F2F2', highlight: false },
    // 引用：优先抄文档里**真实存在**的引用外观（有的公司模板确实给 BlockText 配了
    // 底纹/竖条）；抽不到的部分落回 DEFAULT_QUOTE —— pandoc 默认的 BlockText 只有
    // 缩进，直接照抄等于「引用和正文长得一样」，而用户要的正是 Markdown 渲染的样子。
    quote: {
      ...DEFAULT_QUOTE,
      fontLatin: pick(samples.body).fontLatin,
      fontEastAsia: pick(samples.body).fontEastAsia,
      sizeHalfPt: pick(samples.body).sizeHalfPt,
      ...quoteAppearance(samples.quote),
    },
    toc: { depth: 3, headingText: '目录' },
    title: { fontEastAsia: headings[1]?.fontEastAsia || '黑体', sizeHalfPt: 44, bold: true, align: 'center' },
  };
}

// ---------------------------------------------------------------- 应用
const rPrXml = (o) => {
  const parts = [];
  if (o.fontLatin || o.fontEastAsia)
    parts.push(`<w:rFonts w:ascii="${o.fontLatin || 'Times New Roman'}" w:hAnsi="${o.fontLatin || 'Times New Roman'}" w:eastAsia="${o.fontEastAsia || '宋体'}" w:cs="${o.fontLatin || 'Times New Roman'}"/>`);
  if (o.bold) parts.push('<w:b/>', '<w:bCs/>');
  if (o.italic) parts.push('<w:i/>', '<w:iCs/>');
  if (o.color && o.color !== 'auto') parts.push(`<w:color w:val="${o.color}"/>`);
  else parts.push('<w:color w:val="auto"/>');
  if (o.sizeHalfPt) parts.push(`<w:sz w:val="${o.sizeHalfPt}"/>`, `<w:szCs w:val="${o.sizeHalfPt}"/>`);
  return `<w:rPr>${parts.join('')}</w:rPr>`;
};

const pPrXml = (o, { outlineLvl } = {}) => {
  const parts = [];
  if (o.keepNext) parts.push('<w:keepNext/>');
  if (o.pageBreakBefore) parts.push('<w:pageBreakBefore/>');
  // 段落边框 / 底纹：OOXML 顺序要求 pBdr → shd 排在 spacing / ind 之前
  if (o.borderLeft) {
    const b = o.borderLeft;
    parts.push(`<w:pBdr><w:left w:val="single" w:sz="${b.sz || 18}" w:space="${b.space == null ? 8 : b.space}" w:color="${b.color || 'auto'}"/></w:pBdr>`);
  }
  if (o.shading) parts.push(`<w:shd w:val="clear" w:color="auto" w:fill="${o.shading}"/>`);
  const sp = [];
  if (o.spacingBefore != null) sp.push(`w:before="${o.spacingBefore}"`);
  if (o.spacingAfter != null) sp.push(`w:after="${o.spacingAfter}"`);
  if (o.line != null) sp.push(`w:line="${o.line}"`, `w:lineRule="${o.lineRule || 'auto'}"`);
  if (sp.length) parts.push(`<w:spacing ${sp.join(' ')}/>`);
  const ind = [];
  if (o.indLeft != null) ind.push(`w:left="${o.indLeft}"`);
  if (o.indRight != null) ind.push(`w:right="${o.indRight}"`);
  if (o.firstLine != null) ind.push(`w:firstLine="${o.firstLine}"`);
  if (o.hanging != null) ind.push(`w:hanging="${o.hanging}"`);
  if (ind.length) parts.push(`<w:ind ${ind.join(' ')}/>`);
  // contextualSpacing 消除**同一样式相邻段落**之间的段间距。引用块靠它把多段引用
  // 连成一块：否则每段各带底纹与竖条、中间还被 spacing 撑开，看上去是一串小方框
  // 而不是一个引用块。OOXML 顺序：ind 之后、jc 之前。
  if (o.contextualSpacing) parts.push('<w:contextualSpacing/>');
  if (o.align) parts.push(`<w:jc w:val="${o.align}"/>`);
  if (outlineLvl !== undefined) parts.push(`<w:outlineLvl w:val="${outlineLvl}"/>`);
  return parts.length ? `<w:pPr>${parts.join('')}</w:pPr>` : '';
};

function patchStyle(stylesXml, styleId, props, kind = 'paragraph') {
  const re = R('<w:style [^>]*w:styleId="' + styleId + '"[^>]*>[\\s\\S]*?</w:style>', 'g');
  if (!re.test(stylesXml)) return { xml: stylesXml, created: true };
  const out = stylesXml.replace(re, (block) => {
    let b = block;
    const rp = rPrXml(props);
    // 没有 rPr 时必须按 OOXML 顺序插到 tblPr/tblStylePr 之前 —— 追加到末尾会让
    // Word 静默丢弃后面的 tblPr（表格就没了边框）。见 ensureRPr 的注释。
    b = /<w:rPr>[\s\S]*?<\/w:rPr>/.test(b) ? b.replace(/<w:rPr>[\s\S]*?<\/w:rPr>/, rp) : ensureRPr(b, rp);
    const pp = pPrXml(props, { outlineLvl: props.outlineLvl });
    if (pp) b = /<w:pPr>[\s\S]*?<\/w:pPr>/.test(b) ? b.replace(/<w:pPr>[\s\S]*?<\/w:pPr>/, pp) : b.replace(/(<w:basedOn[^>]*\/>|<w:link[^>]*\/>|<w:semiHidden\/>|<w:unhideWhenUsed\/>|<w:qFormat\/>|<w:name[^>]*\/>)/, '$1' + pp);
    b = b.replace(/<w:numPr>[\s\S]*?<\/w:numPr>/g, ''); // 标题一律不带自动编号（编号已写进 md 标题文本）
    return b;
  });
  return { xml: out, created: false };
}

function addStyle(stylesXml, styleId, name, props, kind = 'paragraph', extra = '') {
  if (R('<w:style [^>]*w:styleId="' + styleId + '"').test(stylesXml)) return patchStyle(stylesXml, styleId, props, kind).xml;
  const style = `<w:style w:type="${kind}" w:styleId="${styleId}"><w:name w:val="${name}"/>${extra}${pPrXml(props, { outlineLvl: props.outlineLvl })}${rPrXml(props)}</w:style>`;
  return stylesXml.replace('</w:styles>', style + '</w:styles>');
}

export function applyProfile(refPath, profile, outPath) {
  // 缺字段就抛（带具名清单），不静默退回默认模板 —— 见 validateProfile 的注释。
  // 放在最前面：验不过就不要写任何文件，免得留下半成品让调用方以为成功。
  const problems = validateProfile(profile);
  if (problems.length) {
    throw new Error(formatProfileProblems(refPath, problems));
  }

  const parts = readZip(fs.readFileSync(refPath));
  let styles = parts.get('word/styles.xml').toString('utf8');
  const touched = [];

  // 正文族（连 docDefaults 一起改：pandoc 默认 after=200 / line=276 会影响全文行距）
  //
  // `align` 一律丢弃，即使档案里带着它。正文是左对齐的基线，而 profile 里的
  // body.align 只能来自「模板正文样本里显式写了 jc」——那通常属于封面/落款某个
  // 特定段落，不是正文设计。写进 Normal / BodyText / FirstParagraph 会让**整篇
  // 导出**居中（用户报障）。抽取端已不再产出该字段，这里再兜一层，兼容旧档案。
  const { align: _ignoredBodyAlign, ...bodyRest } = profile.body;
  const body = { ...bodyRest, fontLatin: profile.body.fontLatin || 'Times New Roman', fontEastAsia: profile.body.fontEastAsia || '宋体' };
  styles = styles.replace(/<w:docDefaults>([\s\S]*?)<\/w:docDefaults>/, (whole, inner) => {
    const sp = [];
    if (body.spacingBefore != null) sp.push(`w:before="${body.spacingBefore}"`);
    if (body.spacingAfter != null) sp.push(`w:after="${body.spacingAfter}"`);
    if (body.line != null) sp.push(`w:line="${body.line}"`, `w:lineRule="${body.lineRule || 'auto'}"`);
    const p = sp.length ? `<w:pPr><w:spacing ${sp.join(' ')}/></w:pPr>` : '';
    const d = inner.replace(/<w:pPr>[\s\S]*?<\/w:pPr>/g, '');
    return `<w:docDefaults>${p}${d}</w:docDefaults>`;
  });
  for (const id of ['Normal', 'BodyText', 'FirstParagraph']) {
    const r = patchStyle(styles, id, body);
    styles = r.xml;
    if (!r.created) touched.push(id);
  }
  // 脚注：Word 惯例比正文小一档（正文 21 → 18，正文 24 → 21）。
  // pandoc 默认模板的 FootnoteText 只 basedOn Normal、不写字号，会跟正文一样大；
  // 这里显式写小一档。FootnoteBlockText basedOn FootnoteText，天然继承这个字号
  // （applyQuoteStyle 对它只写装饰、不写字号 —— 见那里的注释）。
  const footSizeHalfPt = footnoteSizeOf(body.sizeHalfPt);
  styles = patchStyle(styles, 'FootnoteText', {
    fontLatin: body.fontLatin,
    fontEastAsia: body.fontEastAsia,
    color: body.color,
    sizeHalfPt: footSizeHalfPt,
  }).xml;
  // 列表/紧凑段（pandoc 把列表项与表格单元都落到 Compact）。
  //
  // ⚠️ 合并顺序：`body` 在前、`list` 在后 —— **列表自己写了的值优先**，只有它没写的
  // 才落到正文值。曾经是反的（`{...list, ...body}`），于是列表的字体/段距**永远**被正文
  // 覆盖，只有 sizeHalfPt 因为特殊照顾才幸存。实测：档案里 list 写「仿宋/18/444-555」、
  // body 写「Segoe UI/21/100-100」，成品 Compact 拿到的是 Segoe UI + 18 + 100/100 ——
  // 源文档里「列表比正文小一号、段距更紧」的设计**无声消失**。
  //
  // 这与模板/设置/出厂的三层取值是同一个原则：**谁更具体谁优先**，不是谁后写谁赢。
  const list = { ...body, ...(profile.list || {}) };
  styles = patchStyle(styles, 'Compact', list).xml;
  // 标题
  const headIds = { 1: 'Heading1', 2: 'Heading2', 3: 'Heading3', 4: 'Heading4', 5: 'Heading5', 6: 'Heading6' };
  for (const [lv, id] of Object.entries(headIds)) {
    const h = profile.headings[lv];
    if (!h) continue;
    styles = patchStyle(styles, id, { ...h, keepNext: true, outlineLvl: Number(lv) - 1 }).xml;
    styles = patchStyle(styles, id + 'Char', h).xml;
    touched.push(id);
  }
  // 封面标题
  styles = patchStyle(styles, 'Title', profile.title).xml;
  styles = patchStyle(styles, 'Subtitle', { ...(profile.title || {}), sizeHalfPt: 28, bold: false, align: 'center' }).xml;
  // 引用块：除缩进外还支持底纹（shading）与左边框（borderLeft）
  styles = applyQuoteStyle(styles, profile.quote);
  // 代码块：pandoc 会写 SourceCode 段落样式 + VerbatimChar 字符样式；
  // 默认模板里没 SourceCode，而 VerbatimChar 存在但字号是正文的 22 -> 两个都要 upsert
  const code = profile.code || {};
  const codeProps = { fontLatin: code.fontLatin || 'Consolas', fontEastAsia: code.fontEastAsia || '宋体', sizeHalfPt: code.sizeHalfPt || 18 };
  styles = addStyle(
    styles,
    'SourceCode',
    'Source Code',
    { ...codeProps, spacingBefore: 60, spacingAfter: 60 },
    'paragraph',
    '<w:basedOn w:val="BodyText"/><w:next w:val="BodyText"/>',
  );
  styles = addStyle(styles, 'VerbatimChar', 'Verbatim Char', codeProps, 'character', '<w:basedOn w:val="DefaultParagraphFont"/>');
  // 表格样式：边框 + 单元格边距 + 首行底纹
  const t = profile.table || {};
  styles = styles.replace(R('<w:style [^>]*w:styleId="Table"[^>]*>[\\s\\S]*?</w:style>', 'g'), (block) => {
    // 先把已有的 tblPr / firstRow 样式剥掉，再按 OOXML 顺序重新拼 —— **不能**直接
    // 追加到 </w:style> 前：那里已经有 rPr，追加后 rPr 会排在 tblPr 之后，
    // Word 静默丢弃 tblPr，表格就没边框（2026-11-29 用户报的就是这个）。
    let b = block
      .replace(/<w:tblPr>[\s\S]*?<\/w:tblPr>/, '')
      .replace(/<w:tblStylePr w:type="firstRow">[\s\S]*?<\/w:tblStylePr>/, '');
    const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
      .map((k) => `<w:${k} w:val="single" w:sz="${t.borderSz || 4}" w:space="0" w:color="${t.borderColor || 'auto'}"/>`)
      .join('');
    const tblPr =
      `<w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${borders}</w:tblBorders>` +
      `<w:tblCellMar><w:top w:w="${t.cellMargin || 108}" w:type="dxa"/><w:left w:w="${t.cellMargin || 108}" w:type="dxa"/><w:bottom w:w="${t.cellMargin || 108}" w:type="dxa"/><w:right w:w="${t.cellMargin || 108}" w:type="dxa"/></w:tblCellMar>` +
      `<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>`;
    const firstRow = t.headerShading ? `<w:tblStylePr w:type="firstRow"><w:rPr><w:b/></w:rPr><w:pPr><w:jc w:val="left"/></w:pPr><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="${t.headerShading}"/></w:tcPr></w:tblStylePr>` : '';
    // 顺序：… rPr → tblPr → tblStylePr。tblPr 插在 </w:rPr> 之后（若有），否则插在
    // 第一个 tblStylePr / </w:style> 之前。
    const rPrEnd = b.lastIndexOf('</w:rPr>');
    const at = rPrEnd >= 0 ? rPrEnd + '</w:rPr>'.length : b.indexOf('<w:tblStylePr');
    const pos = at >= 0 ? at : b.lastIndexOf('</w:style>');
    return b.slice(0, pos) + tblPr + firstRow + b.slice(pos);
  });

  // 页面
  //
  // `profile.page` 的完整性已由 validateProfile 保证（w/h/margins 全在），这里不再兜底：
  // 兜底会让「档案是坏的」变成「档案是好的但页面是默认的」，反而更难查。
  let doc = parts.get('word/document.xml').toString('utf8');
  const m = profile.page.margins;
  doc = doc.replace(/<w:pgSz[^>]*\/>/, '').replace(/<w:pgMar[^>]*\/>/, '');
  const sect = `<w:pgSz w:w="${profile.page.w}" w:h="${profile.page.h}"/><w:pgMar w:top="${m.top}" w:right="${m.right}" w:bottom="${m.bottom}" w:left="${m.left}" w:header="${m.header}" w:footer="${m.footer}" w:gutter="${m.gutter}"/>`;
  if (R('<w:sectPr[^>]*/>').test(doc)) {
    // 自闭合标签：展开成完整 sectPr 再填页面设置
    doc = doc.replace(R('<w:sectPr([^>]*?)/>'), (whole, attrs) => `<w:sectPr${attrs}>${sect}</w:sectPr>`);
  } else if (R('<w:sectPr[^>]*>').test(doc)) {
    // 已有开标签：只在后面插入 pgSz/pgMar（原有的 pgSz/pgMar 已在上面清掉），不能重复补闭标签
    doc = doc.replace(R('<w:sectPr([^>]*?)>'), (whole, attrs) => `<w:sectPr${attrs}>${sect}`);
  } else {
    doc = doc.replace('</w:body>', `<w:sectPr>${sect}</w:sectPr></w:body>`);
  }

  parts.set('word/styles.xml', Buffer.from(styles, 'utf8'));
  parts.set('word/document.xml', Buffer.from(doc, 'utf8'));
  const buf = writeZip([...parts].map(([name, data]) => ({ name, data })));
  if (outPath) fs.writeFileSync(outPath, buf);
  return { bytes: buf.length, touched: [...new Set(touched)] };
}

// ---------------------------------------------------------------- 比对
export function diffProfiles(a, b) {
  const rows = [];
  const cmp = (field, x, y, tol = 0) => {
    const same = x === y || (typeof x === 'number' && typeof y === 'number' && Math.abs(x - y) <= tol);
    if (x == null && y == null) return;
    rows.push({ field, 原: x == null ? '—' : String(x), 新: y == null ? '—' : String(y), 判定: same ? '✅' : '⚠' });
  };
  cmp('页面', a.page.size + ' ' + a.page.w + 'x' + a.page.h, b.page.size + ' ' + b.page.w + 'x' + b.page.h);
  for (const k of ['top', 'bottom', 'left', 'right']) cmp('页边距 ' + k, a.page.margins[k], b.page.margins[k], 20);
  for (const k of ['fontEastAsia', 'fontLatin', 'sizeHalfPt', 'line', 'spacingAfter']) cmp('正文 ' + k, a.body[k], b.body[k], 2);
  for (const lv of Object.keys({ ...a.headings, ...b.headings })) {
    const ha = a.headings[lv] || {}, hb = b.headings[lv] || {};
    for (const k of ['fontEastAsia', 'sizeHalfPt', 'bold', 'spacingBefore', 'spacingAfter']) cmp(`${lv} 级标题 ${k}`, ha[k], hb[k], 2);
  }
  for (const k of ['borderSz', 'cellMargin', 'headerShading', 'sizeHalfPt']) cmp('表格 ' + k, a.table?.[k], b.table?.[k], 2);
  for (const k of ['fontLatin', 'sizeHalfPt']) cmp('代码 ' + k, a.code?.[k], b.code?.[k]);
  const warn = rows.filter((r) => r.判定 === '⚠').length;
  return { rows, total: rows.length, diff: warn, score: rows.length ? Math.round(((rows.length - warn) / rows.length) * 100) : 100 };
}
