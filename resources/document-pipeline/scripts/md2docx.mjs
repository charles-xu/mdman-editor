// scripts/md2docx.mjs —— Markdown -> Word（正式发布用）
// 用法:
//   node md2docx.mjs <in.mdtxt> [-o out.docx] [--toc] [--toc-depth N] [--reference ref.docx]
//        [--title T] [--author A] [--page a4|letter] [--no-update-fields] [--keep-tmp]
//        [--body-font 宋体] [--latin-font Calibri] [--heading-font 黑体]
//        [--body-size 21] [--heading-size 32]
//        [--style 档案.style.json] [--json]
//        [--assets 目录] [--margins normal|narrow] [--reference-out 模板.docx]
//        [--no-style] [--no-mermaid] [--no-plantuml] [--no-furniture]
//        [--keep-md-toc] [--keep-mermaid-code] [--keep-meta-title]
//        [--no-center-cover-tables] [--no-first-h1-as-title] [--toc-title T]
//        （取值的选项两种写法都认：`--选项=值` 与 `--选项 值`；见 lib/args.mjs）
// 说明:
//   - YAML front matter 由本脚本解析成 pandoc metadata（gfm 阅读器不支持 yaml_metadata_blocks）
//   - 标题编号已写在 Markdown 标题文本里，模板的 Heading 样式没有自动编号，不会出现「1. 1 引言」双编号
//   - --toc 生成 Word 目录域，并在 settings.xml 打开 updateFields，Word 打开时会提示更新域
//   - --body-font / --latin-font / --heading-font / --body-size / --heading-size：
//     把用户显式设过的字体与字号**覆盖**到成品上（越过模板档案）。字号是半磅值。
//     只改导出的那一份产物；详见 lib/style-override.mjs。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { readZip, writeZip } from './lib/zip.mjs';
import { applyPageFurniture } from './lib/page-furniture.mjs';
import { TEMPLATE_REV, validateProfile, formatProfileProblems } from './lib/docx-style.mjs';
import { parseArgs, flagOn, strOpt, assertNoBare } from './lib/args.mjs';
import { replaceFences, scanMermaidFences, scanPlantumlFences } from './lib/mermaid-fences.mjs';
import { replacePageBreaks } from './lib/page-breaks.mjs';
import { styleOverrideDocx } from './lib/style-override.mjs';
import { countTables } from './lib/markdown-utils.mjs';
import { injectDocxComments } from './lib/docx-comments.mjs';
import { styleCaptionParagraphs } from './lib/docx-captions.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.dirname(HERE);
// 用「当前这个 Node」去跑同级脚本，而不是 PATH 里的 `node`。
// 插件里宿主是 Electron 的 Code.exe（ELECTRON_RUN_AS_NODE 已在环境里），
// 外部调用方传进来的 process.execPath 就是它；写死 'node' 会要求用户机器上
// 另装一份 Node —— 而这条管线本来就是随插件走的，不该有这个隐含依赖。
const NODE = process.execPath;
const { pos, opt, bare } = parseArgs(process.argv.slice(2), 'md2docx.mjs');
// 开关统一走 flagOn：老代码到处写 `!opt['no-mermaid']`，而 opt 里存的是**字符串** ——
// `--no-mermaid=0` 的 '0' 是真值，于是「显式关掉」反而把它打开了。开关一律用 flagOn。
// 取值选项给了名字却没给值（裸 `--out` / `--reference`）在下面统一报错：老实现下
// `opt.out === true` 会一路走到 `path.resolve(true)`，报出来是一串 Node 栈，看不出
// 是哪一行参数写错了；`--page` 更糟——它静默按默认值跑。
assertNoBare(bare, 'md2docx.mjs');
const toc = flagOn(opt, 'toc');
const src = pos[0];
if (!src || !fs.existsSync(src)) { console.error('用法: node md2docx.mjs <in.mdtxt> [-o out.docx] [--toc]'); process.exit(2); }
const out = path.resolve(opt.out || src.replace(/\.(mdtxt|md)$/i, '') + '.docx');

// 取值合法性前置校验：非法值必须在**跑 pandoc 之前**拒绝。
//
// 为什么放这么靠前：以前非法值（`--page=legal`、`--margins=wide`）一律静默落成
// A4/normal，报告里还照样写着 `"page": "A4"`、`"margins": "wide"` —— 用户以为生效了。
// 「wide」尤其迷惑：扩展的 enum 里列着它，两个脚本却都只认 narrow，从未实现过。
// 这与裸 `--page`（忘写值）是同一类问题，处置口径一致：点名选项、exit 2、不留成品。
// 放在 pandoc 之前还顺带省掉一次白跑的转换。
const PAGE_CHOICES = new Set(['a4', 'letter', '']);
const MARGIN_CHOICES = new Set(['normal', 'narrow', '']);
if (opt.page !== undefined && !PAGE_CHOICES.has(String(opt.page))) {
  console.error(`❌ --page=${opt.page} 不是合法值（只认 a4 / letter；不写则为 A4）。`);
  process.exit(2);
}
if (opt.margins !== undefined && !MARGIN_CHOICES.has(String(opt.margins))) {
  console.error(
    `❌ --margins=${opt.margins} 不是合法值（只认 normal / narrow；不写则沿用模板或 normal）。\n` +
      '   注：扩展的设置项 enum 里曾列过 "wide"，但两个脚本都从未实现它 —— 已从 enum 移除。',
  );
  process.exit(2);
}

// 1) 模板：--reference 直接指定 > 风格档案重建 > skill 默认模板
let reference = opt.reference ? path.resolve(opt.reference) : null;
let style = null;
const profilePath = opt.style
  ? path.resolve(opt.style)
  : flagOn(opt, 'no-style')
    ? null
    : path.resolve(src.replace(/\.(mdtxt|md)$/i, '') + '.style.json');
/** 档案的 toc 设置作为 --toc-depth / --toc-title 的默认值，命令行显式给了就用命令行的。 */
const tocProfile = (() => {
  try {
    const p = profilePath && fs.existsSync(profilePath) ? JSON.parse(fs.readFileSync(profilePath, 'utf8')) : null;
    return (p && p.toc) || {};
  } catch {
    return {}; // 档案本身坏掉时下面会报错退出，这里只是防御
  }
})();
const tocHeadingText = strOpt(opt, 'toc-title', tocProfile.headingText || '目录');
if (!reference && profilePath && fs.existsSync(profilePath)) {
  // 档案校验要放在缓存查询之前：校验是档案的属性，不是模板生成的属性，每次导出都做。
  let profileText;
  let parsed;
  try {
    profileText = fs.readFileSync(profilePath, 'utf8');
    parsed = JSON.parse(profileText);
  } catch (error) {
    console.error(
      `❌ 风格档案读不了或不是合法 JSON：${profilePath}\n   ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(2);
  }
  const problems = validateProfile(parsed);
  if (problems.length) {
    console.error(formatProfileProblems(profilePath, problems));
    process.exit(2);
  }

  const hash = crypto.createHash('sha1').update(profileText + '\nrev=' + TEMPLATE_REV).digest('hex').slice(0, 10);
  const built = path.resolve(strOpt(opt, 'reference-out', null) || path.join(path.dirname(path.resolve(src)), 'build', `reference-${hash}.docx`));
  if (!fs.existsSync(built)) {
    console.log('用风格档案重建模板：' + profilePath);
    spawnSync(NODE, [path.join(HERE, 'build-reference.mjs'), profilePath, '-o', built], { stdio: 'inherit' });
  }
  if (fs.existsSync(built)) {
    reference = built;
    style = { profile: profilePath, reference: built, hash };
  } else {
    // 模板没建出来**不能退回默认模板继续**：用户明确选了模板，退回去意味着整份文档
    // 的字体/字号/页边距全变成出厂值，而成品照样生成、扩展照样报成功 —— 用户要到
    // 打开 Word 才发现版式不对，那时早已找不到原因。build-reference 已经把具体原因
    // （档案缺哪个字段）打在 stderr 上，这里只负责把「不许静默降级」这条钉死。
    console.error(
      `❌ 风格模板生成失败，已中止（不让「样式全丢的成品」溜出去）。档案：${profilePath}\n` +
        '   常见原因：档案缺必填字段（上方 build-reference 的错误里点名了）。',
    );
    process.exit(2);
  }
} else if (!reference && profilePath && !fs.existsSync(profilePath)) {
  console.error(
    `❌ 找不到风格档案：${profilePath}\n` +
      '   显式指定了 --style 却不存在，多半是路径写错或模板被删。\n' +
      '   要么修好路径，要么显式用 --no-style 走出厂模板（那样页面/字体不再来自模板）。',
  );
  process.exit(2);
}
if (!reference) {
  reference = path.join(SKILL, 'templates', 'reference.docx');
  if (!fs.existsSync(reference)) {
    const r = spawnSync(NODE, [path.join(HERE, 'make-reference.mjs'), '--out=' + reference], { stdio: 'inherit' });
    if (r.status !== 0) { console.error('生成 Word 模板失败'); process.exit(1); }
  }
}

// 2) 拆出 YAML front matter
const full = fs.readFileSync(src, 'utf8');
const fmMatch = full.match(/^---\n([\s\S]*?)\n---\n?/);
const meta = {};
if (fmMatch) for (const line of fmMatch[1].split('\n')) { const m = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/); if (m) meta[m[1]] = m[2].trim(); }
const bodyMd = fmMatch ? full.slice(fmMatch[0].length) : full;
const firstH1 = (bodyMd.match(/^# (.+)$/m) || [])[1] || '';
const title = opt.title || firstH1 || meta.title || path.basename(src, path.extname(src)); // 文档标题用正文第一个 H1，不是文件名/front matter

// 2b) mermaid / PlantUML 块 -> PNG（只改送给 pandoc 的临时正文；真源里保留围栏源码）
let bodyForDoc = bodyMd;
let mermaid = null;
let plantuml = null;
let mermaidImages = [];
let plantumlImages = [];
let mermaidRendered = false;
let plantumlRendered = false;
const assetsDir = path.resolve(opt.assets || path.join(path.dirname(path.resolve(src)), 'assets'));

// 围栏识别只走 lib/mermaid-fences.mjs：数块、替换与渲染脚本共用同一份扫描。
const mermaidFences = scanMermaidFences(bodyMd);
const pumlFences = scanPlantumlFences(bodyMd);
const mmdCount = mermaidFences.length;
const pumlCount = pumlFences.length;
const unclosed = [
  ...mermaidFences.filter(f => !f.closed).map(f => ({ line: f.line, lang: 'mermaid' })),
  ...pumlFences.filter(f => !f.closed).map(f => ({ line: f.line, lang: 'PlantUML' })),
];
if (unclosed.length) {
  // 未闭合围栏在 CommonMark 里延伸到文末：图能渲染，但替换会把后面整篇正文吞掉。
  console.error(
    `❌ 第 ${unclosed.map(f => `${f.line}（${f.lang}）`).join('、')} 行的围栏没有闭合（缺少结尾的 \`\`\`）。`
  );
  console.error('   未闭合的围栏按 Markdown 规则会延伸到文末，替换成图片会吞掉后面的正文。请先补上闭合围栏。');
  process.exit(1);
}
if (mmdCount && !flagOn(opt, 'no-mermaid')) {
  const rr = spawnSync(NODE, [path.join(HERE, 'render-mermaid.mjs'), path.resolve(src), '--out-dir=' + assetsDir, '--scale=' + strOpt(opt, 'mermaid-scale', 2)], { encoding: 'utf8', maxBuffer: 1 << 26 });
  try {
    const s = (rr.stdout || '').trim();
    mermaid = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
  } catch { mermaid = { raw: rr.stdout, stderr: rr.stderr }; }
  if (rr.status !== 0 && !flagOn(opt, 'keep-mermaid-code')) {
    console.error('❌ mermaid 渲染失败，已中止（不让缺图的 Word 文档溜出去）。详情：\n' + (rr.stdout || '') + (rr.stderr || ''));
    console.error('绕过：--keep-mermaid-code 把图当代码文本发布，或 --no-mermaid 保留代码块。');
    process.exit(1);
  }
  const imgs = (mermaid && mermaid.images) || [];
  if (imgs.length !== mmdCount) {
    console.error(`❌ mermaid 块 ${mmdCount} 个，只拿到 ${imgs.length} 张图，已中止（不会静默丢图）。详情：\n` + JSON.stringify(mermaid, null, 1));
    console.error('绕过：--keep-mermaid-code 把图当代码文本发布，或 --no-mermaid 保留代码块。');
    process.exit(1);
  }
  mermaidImages = imgs;
  mermaidRendered = true;
}
if (pumlCount && !flagOn(opt, 'no-plantuml')) {
  const rr = spawnSync(NODE, [path.join(HERE, 'render-plantuml.mjs'), path.resolve(src), '--out-dir=' + assetsDir, '--prefix=puml', '--scale=' + strOpt(opt, 'mermaid-scale', 2)], { encoding: 'utf8', maxBuffer: 1 << 26 });
  try {
    const s = (rr.stdout || '').trim();
    plantuml = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
  } catch { plantuml = { raw: rr.stdout, stderr: rr.stderr }; }
  if (rr.status !== 0) {
    console.error('❌ PlantUML 渲染失败，已中止（不让缺图的 Word 文档溜出去）。详情：\n' + (rr.stdout || '') + (rr.stderr || ''));
    console.error('绕过：--no-plantuml 保留代码块。');
    process.exit(1);
  }
  const imgs = (plantuml && plantuml.images) || [];
  if (imgs.length !== pumlCount) {
    console.error(`❌ PlantUML 块 ${pumlCount} 个，只拿到 ${imgs.length} 张图，已中止（不会静默丢图）。详情：\n` + JSON.stringify(plantuml, null, 1));
    process.exit(1);
  }
  plantumlImages = imgs;
  plantumlRendered = true;
}

// 两类图按原文位置合并替换；替换结果独立成段、两侧留空行、顶格不缩进，避免被 pandoc
// 当成列表项的懒续行（否则图片段落继承缩进，居中规则也救不回来）。
const diagramFences = [];
if (mermaidRendered) for (const fence of mermaidFences) diagramFences.push({ ...fence, kind: 'mermaid' });
if (plantumlRendered) for (const fence of pumlFences) diagramFences.push({ ...fence, kind: 'plantuml' });
diagramFences.sort((a, b) => a.start - b.start);
if (diagramFences.length > 0) {
  let mi = 0;
  let pi = 0;
  bodyForDoc = replaceFences(bodyMd, diagramFences, fence => {
    const im = fence.kind === 'mermaid' ? mermaidImages[mi++] : plantumlImages[pi++];
    return im ? `\n![${im.alt}](${im.file})\n` : '\n';
  });
}

// 2b-2) 手写图片行的归一化。**必须独立于图表渲染**：源文档里手写的独立图片行
// 同样会被懒续行吸进上一个列表项，而这个坑与文档有没有 mermaid 无关。
//（初版把它写在 `if (mmdCount)` 块里，于是纯图片文档完全没有这条保护——
//  测试「紧跟列表项的图片」立刻抓到了。）
//
// 把「整行就是一张图」的行顶格并前后补空行，让 pandoc 生成独立段落，
// 再由第 4 步统一去缩进 + 居中。
//
// 只处理**顶格**（列 0）的整行图片。两条限制都是刻意的：
//  - 缩进的图片行可能是列表项的内容（`- 步骤一` 换行后 `  ![图]`），把它拉出
//    列表会破坏作者的结构；
//  - 行内图（`文字 ![图](x) 文字`）本来就不该居中。
bodyForDoc = bodyForDoc.replace(
  /([^\n])\n!\[([^\]\n]*)\]\(([^)\n]+)\)[ \t]*(?=\n|$)/g,
  (whole, prev, alt, file) => `${prev}\n\n![${alt}](${file})\n`,
);


// 2c) 用了 Word 目录域就把 Markdown 自带的目录块剔掉，否则发布件里会有两份目录
//（而且 md 里那份很容易漏更新，变成错的）
let bodyForDoc2 = bodyForDoc;
let droppedToc = false;
if (toc && !flagOn(opt, 'keep-md-toc')) {
  bodyForDoc2 = bodyForDoc.replace(/^\*\*目录\*\*[ \t]*\n[\s\S]*?(?=^---[ \t]*$)/m, () => { droppedToc = true; return ''; });
}

// 2d) 分页符：独立一行的 <!-- pagebreak --> -> Word 分页符。
// Markdown 规范没有分页符；`---` 是主题分隔线（<hr>），不拿它当分页符。
const pageBreakResult = replacePageBreaks(bodyForDoc2);
const pageBreakMarkers = pageBreakResult.markers;
const bodyForDoc3 = pageBreakResult.body;

// 3) 正文写临时文件（去掉 front matter），保证 gfm 阅读器能正常解析
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md2docx-'));
// 注：临时文件绝不能用 .md 后缀！本机的透明加密驱动会把 node 写出的 .md 加密，
// 而 pandoc 不在解密白名单里，会读到密文（表现为 "not UTF-8 encoded: falling back to latin1"）。
const tmpMd = path.join(tmp, 'body.mdtxt');
fs.writeFileSync(tmpMd, bodyForDoc3);

const reader = 'gfm+tex_math_dollars';
const a = [
  tmpMd,
  '-f', reader, // $...$ / $$...$$ 公式转成 Word 公式（OMML）
  '-t', 'docx',
  '--reference-doc=' + reference,
  '--resource-path=' + [path.dirname(path.resolve(src)), path.resolve('.')].join(path.delimiter),
  '--metadata', 'title=' + title,
  toc ? '--metadata' : null, toc ? 'toc-title=' + tocHeadingText : null, // pandoc 默认给英文 "Table of Contents"
];
if (meta.version) a.push('--metadata', 'subtitle=' + meta.version);
if (opt.author || meta.author) a.push('--metadata', 'author=' + (opt.author || meta.author));
if (meta.date) a.push('--metadata', 'date=' + meta.date);
if (toc) a.push('--toc', '--toc-depth=' + strOpt(opt, 'toc-depth', String(tocProfile.depth || 3)));
a.push('-o', out);

const pandocArgs = a.filter((x) => x !== null && x !== undefined && x !== false); // 开关型参数没启用时是 null，必须剔除

console.log('$ pandoc ' + pandocArgs.join(' '));
const r = spawnSync('pandoc', pandocArgs, { stdio: 'inherit' });
if (r.status !== 0) { console.error('pandoc 转换失败（退出码 ' + r.status + '）'); process.exit(r.status || 1); }

// 4) 页面设置与「打开时更新域」
//    用了风格档案时，页面尺寸/边距已写进模板，不要再覆盖（否则档案里的页边距会被默认值抹掉）
const PAGE = opt.page === 'letter' ? { w: 12240, h: 15840 } : { w: 11906, h: 16838 };
const M = opt.margins === 'narrow' ? { top: 720, bottom: 720, left: 720, right: 720, header: 432, footer: 288 } : { top: 1440, bottom: 1440, left: 1800, right: 1800, header: 851, footer: 992 };
const parts = readZip(fs.readFileSync(out));
let doc = parts.get('word/document.xml').toString('utf8');
let shadingApplied = 0;
if (!style || opt.page || opt.margins) {
  const sect = `<w:pgSz w:w="${PAGE.w}" w:h="${PAGE.h}" /><w:pgMar w:top="${M.top}" w:right="${M.right}" w:bottom="${M.bottom}" w:left="${M.left}" w:header="${M.header}" w:footer="${M.footer}" w:gutter="0" />`;
  doc = doc.replace(/<w:pgSz[^>]*\/>/g, '').replace(/<w:pgMar[^>]*\/>/g, '');
  if (/<w:sectPr[^>]*>/.test(doc)) doc = doc.replace(/(<w:sectPr[^>]*>)/, `$1${sect}`);
  else if (/<w:sectPr *\/>/.test(doc)) doc = doc.replace(/<w:sectPr *\/>/, `<w:sectPr>${sect}</w:sectPr>`);
  else doc = doc.replace(/<\/w:body>/, `<w:sectPr>${sect}</w:sectPr></w:body>`);
}

// 元信息里的 Title/Subtitle 等段落：pandoc 会按 metadata 在正文顶部再生成一个标题，与 md 自己的标题重复
let metaTitleRemoved = 0;
if (!flagOn(opt, 'keep-meta-title')) {
  doc = doc.replace(/<w:p(?: [^>]*)?>(?:(?!<\/w:p>)[\s\S])*?<w:pStyle w:val="(?:Title|Subtitle|Author|Date)"\s*\/(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g, () => {
    metaTitleRemoved++;
    return '';
  });
}

// 正文第一个 H1 提升为文档标题（Word Title 样式 + 居中），不再占一级标题
let titlePromoted = false;
if (!flagOn(opt, 'no-first-h1-as-title')) {
  const m = doc.match(/<w:p(?: [^>]*)?>(?:(?!<\/w:p>)[\s\S])*?<w:pStyle w:val="Heading1"\s*\/(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/);
  if (m) {
    const p = m[0].replace(/<w:pStyle w:val="Heading1"\s*\/>/, '<w:pStyle w:val="Title"/>').replace('</w:pPr>', '<w:jc w:val="center"/></w:pPr>');
    doc = doc.replace(m[0], p);
    titlePromoted = true;
  }
}

// 首页（第一个章节标题之前）的表格居中
let coverCentered = 0;
if (!flagOn(opt, 'no-center-cover-tables')) {
  const headAt = doc.search(/<w:pStyle w:val="Heading[1-9]"/);
  if (headAt > 0) {
    const head = doc.slice(0, headAt);
    const patched = head.replace(/<w:tblPr>(?:(?!<\/w:tblPr>)[\s\S])*?<w:tblW[^>]*\/>/g, (whole) => {
      if (/<w:jc\b/.test(whole)) return whole;
      coverCentered++;
      return whole + '<w:jc w:val="center"/>';
    });
    if (patched !== head) doc = patched + doc.slice(headAt);
  }
}

// 分页哨兵 -> 真正的 Word 分页符（统一在 doc 变量上改，最后一并写回，避免互相覆盖）
let pbApplied = 0;
if (pageBreakMarkers) {
  doc = doc.replace(/<w:p(?: [^>]*)?>(?:(?!<\/w:p>)[\s\S])*?@@PGBRK@@(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g, () => {
    pbApplied++;
    return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  });
}

// 表头底纹：pandoc 不会给表头加 shading，按风格档案补到每张表的首行单元格
const profileObj = style && style.profile ? JSON.parse(fs.readFileSync(style.profile, 'utf8')) : null;
const fill = profileObj && profileObj.table && profileObj.table.headerShading;
if (fill) {
  const shd = `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>`;
  doc = doc.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, (whole) => {
    const first = whole.match(/<w:tr(?: [^>]*)?>[\s\S]*?<\/w:tr>/);
    if (!first) return whole;
    // 一次过处理两种形态：自闭合 <w:tcPr /> 和有内容的 <w:tcPr>…（分两次改会插两遍 shd）
    const row = first[0].replace(/<w:tcPr\s*\/>|<w:tcPr>(?!\s*<\/w:tcPr>|\s*<w:shd)/g, (mm) => (mm.endsWith('/>') ? `<w:tcPr>${shd}</w:tcPr>` : mm + shd));
    if (row === first[0]) return whole;
    shadingApplied++;
    return whole.replace(first[0], row);
  });
}
// 表列禁止换行：Markdown 里紧贴表格上方写 <!-- nowrap: 1,3 -->（1 基列号）
// 给该表这些列的所有单元格加 <w:noWrap/>，Word 中该列文字不再折行
let nowrapApplied = 0;
{
  const specLines = bodyForDoc3.split('\n');
  const specs = new Map(); // 表序号(0 基) -> 列号数组(0 基)
  let tableNo = -1;
  for (let i = 0; i < specLines.length; i++) {
    const l = specLines[i];
    const isTbl = /^\s*\|/.test(l) && !/^\s*\|[\s:|-]+\|\s*$/.test(l);
    if (isTbl) {
      if (!(i > 0 && /^\s*\|/.test(specLines[i - 1]))) tableNo++; // 表格块的第一行
    }
    const m = l.match(/^<!--\s*nowrap\s*:\s*([\d,\s]+?)\s*-->\s*$/i);
    if (m) {
      // 该指令作用于紧随其后的第一张表
      let k = i + 1;
      while (k < specLines.length && !/^\s*\|/.test(specLines[k])) k++;
      if (k < specLines.length) {
        let idx = -1, seen = -1;
        for (let j = 0; j < specLines.length && j <= k; j++) {
          if (/^\s*\|/.test(specLines[j]) && !(j > 0 && /^\s*\|/.test(specLines[j - 1]))) seen++;
        }
        idx = seen;
        const cols = m[1].split(',').map((x) => Number(x.trim()) - 1).filter((n) => n >= 0);
        if (cols.length) specs.set(idx, cols);
      }
    }
  }
  if (specs.size) {
    let t = -1;
    doc = doc.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, (whole) => {
      t++;
      const cols = specs.get(t);
      if (!cols) return whole;
      // ① 先量出标记列需要多宽（按单元格文字估算），并把总宽按原比例分摊给其余列
      const gridM = whole.match(/<w:tblGrid>([\s\S]*?)<\/w:tblGrid>/);
      const grid = gridM ? [...gridM[1].matchAll(/<w:gridCol w:w="(\d+)"/g)].map((x) => Number(x[1])) : [];
      if (grid.length) {
        const total = grid.reduce((a, b) => a + b, 0);
        // 逐列取最长单元格文字（CJK 按 1em、ASCII 按 0.5em 估；字号 9.5pt → 1em≈9.5pt≈190 twips）
        const rowsAll = [...whole.matchAll(/<w:tr(?: [^>]*)?>[\s\S]*?<\/w:tr>/g)].map((x) => x[0]);
        const need = grid.map((w, ci) => {
          let maxEm = 0;
          for (const row of rowsAll) {
            const cells = [...row.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((x) => x[0]);
            if (!cells[ci]) continue;
            const txt = [...cells[ci].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((x) => x[1]).join('');
            let em = 0;
            for (const ch of txt) em += /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) ? 1 : 0.5;
            if (em > maxEm) maxEm = em;
          }
          return Math.round(maxEm * 190 * 1.15 + 216); // 文字宽×1.15 安全系数 + 左右单元格边距(108×2)
        });
        const fixed = {};
        let used = 0;
        for (const ci of cols) { fixed[ci] = Math.max(need[ci] || 0, 400); used += fixed[ci]; }
        const rest = Math.max(total - used, 400 * (grid.length - cols.length));
        const freeIdx = grid.map((_, i) => i).filter((i) => !cols.includes(i));
        const freeSum = freeIdx.reduce((a, i) => a + grid[i], 0) || 1;
        for (const i of freeIdx) fixed[i] = Math.max(Math.round((rest * grid[i]) / freeSum), 600);
        const newGrid = grid.map((_, i) => `<w:gridCol w:w="${fixed[i]}"/>`).join('');
        whole = whole.replace(/<w:tblGrid>[\s\S]*?<\/w:tblGrid>/, `<w:tblGrid>${newGrid}</w:tblGrid>`);
        // 固定布局 + 表宽写死，否则 Word 仍会重算
        const newTotal = Object.values(fixed).reduce((a, b) => a + b, 0);
        whole = whole.replace(/<w:tblW[^>]*\/>/, `<w:tblW w:w="${newTotal}" w:type="dxa"/>`);
        if (!/<w:tblLayout/.test(whole)) whole = whole.replace(/<\/w:tblPr>/, '<w:tblLayout w:type="fixed"/></w:tblPr>');
        // 每个单元格的 tcW 跟着改
        let ci = -1;
        whole = whole.replace(/<w:tr(?: [^>]*)?>[\s\S]*?<\/w:tr>/g, (row) => {
          let k = -1;
          return row.replace(/<w:tc>[\s\S]*?<\/w:tc>/g, (cell) => {
            k++;
            const w = fixed[k];
            if (!w) return cell;
            return cell.replace(/<w:tcW w:w="\d+" w:type="dxa"\/>/, `<w:tcW w:w="${w}" w:type="dxa"/>`)
                       .replace(/<w:tcPr\s*\/>/, `<w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>`);
          });
        });
        ci = 0;
      }
      let rowSeen = 0;
      const out = whole.replace(/<w:tr(?: [^>]*)?>[\s\S]*?<\/w:tr>/g, (row) => {
        let c = -1;
        return row.replace(/<w:tc>[\s\S]*?<\/w:tc>/g, (cell) => {
          c++;
          if (!cols.includes(c)) return cell;
          if (/<w:noWrap\/>/.test(cell)) return cell; // 已有则跳过
          const nowrap = '<w:noWrap/>';
          // 注意 pandoc 写的是自闭合 <w:tcPr />（带空格），必须用正则而不是字面量替换
          if (/<w:tcPr\s*\/>/.test(cell)) {
            nowrapApplied++;
            return cell.replace(/<w:tcPr\s*\/>/, '<w:tcPr>' + nowrap + '</w:tcPr>');
          }
          // tcPr 子元素顺序：tcW → … → shd → noWrap → tcMar → vAlign → …
          // 有 tcMar/vAlign/textDirection/tcFitText/hideMark 就插在它们前面，否则追加到末尾
          const patched = cell.replace(/<w:tcPr>([\s\S]*?)<\/w:tcPr>/, (mm, inner) => {
            if (/<w:tcMar|<w:vAlign|<w:textDirection|<w:tcFitText|<w:hideMark/.test(inner)) {
              return '<w:tcPr>' + inner.replace(/(<w:tcMar|<w:vAlign|<w:textDirection|<w:tcFitText|<w:hideMark)/, nowrap + '$1') + '</w:tcPr>';
            }
            return '<w:tcPr>' + inner + nowrap + '</w:tcPr>';
          });
          if (patched !== cell) nowrapApplied++;
          return patched;
        });
      });
      rowSeen++;
      return out;
    });
  }
}

// 4) 图片段落去缩进 + 居中。
//
// pandoc 给独立图片段落套 `<w:pStyle w:val="BodyText">`。若模板的 BodyText 带
// 首行缩进（ind）或段落缩进，图片会被整体推向右侧——当图接近页宽时，右缘被
// 挤出页边，Word 里表现为「图太偏、只能看见部分」。修法是：对「只含 drawing、
// 不含文字」的图片段落，去掉继承缩进（清 pStyle 落到 Normal），并显式居中。
// 单独一行的图片居中也是文档惯例（Word 插图默认居中）。
//
// 只处理表格外的图片段落：表格单元格里的图受单元格宽度约束，居中会失真，
// 且单元格样式是模板显式给的，不该被这里覆盖。先把 `<w:tbl>…</w:tbl>` 整块
// 换成唯一 token 保护起来，处理完图片段落后再原样还原。
const savedTables = [];
let imgParaCentered = 0;
let imgScaled = 0;
// 页面可显示区域（EMU）：给图片段落留出 caption / 段间距空间，避免超过页高被 Word 裁切。
const pageDims = (() => {
  const sect = (doc.match(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/) || [''])[0];
  const attr = (tag, name) => {
    const m = tag && tag.match(new RegExp(name + '="(\\d+)"'));
    return m ? Number(m[1]) : null;
  };
  const pgSz = (sect.match(/<w:pgSz\b[^>]*>/) || [''])[0];
  const pgMar = (sect.match(/<w:pgMar\b[^>]*>/) || [''])[0];
  const pageW = attr(pgSz, 'w:w') || 11906;
  const pageH = attr(pgSz, 'w:h') || 16838;
  const left = attr(pgMar, 'w:left') || 1800;
  const right = attr(pgMar, 'w:right') || 1800;
  const top = attr(pgMar, 'w:top') || 1440;
  const bottom = attr(pgMar, 'w:bottom') || 1440;
  const TWIP = 635;
  return {
    maxW: Math.max(100000, (pageW - left - right) * TWIP),
    maxH: Math.max(100000, (pageH - top - bottom) * TWIP - 450000),
  };
})();
doc = doc.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, (whole) => {
  const token = `\u0001mdle-tbl-${savedTables.length}\u0001`;
  savedTables.push(whole);
  return token;
});

// 图片尺寸上限：超过页面可显示区域的按比例缩小（同时改 wp:extent 与 a:ext），
// 保证长图 / 大图在 Word 里整张可见，而不是被页面裁掉一部分。
doc = doc.replace(/<w:drawing>[\s\S]*?<\/w:drawing>/g, block => {
  const m = block.match(/<wp:extent cx="(\d+)" cy="(\d+)"/);
  if (!m) return block;
  const cx = Number(m[1]);
  const cy = Number(m[2]);
  if (!cx || !cy) return block;
  const scale = Math.min(1, pageDims.maxW / cx, pageDims.maxH / cy);
  if (scale >= 0.999) return block;
  const ncx = Math.round(cx * scale);
  const ncy = Math.round(cy * scale);
  imgScaled++;
  return block.split(`cx="${cx}" cy="${cy}"`).join(`cx="${ncx}" cy="${ncy}"`);
});

// 图片段落：去样式继承、行高按图片实际高度（atLeast）+ 缩进清零 + 居中。
doc = doc.replace(/(<w:p\b[^>]*>)([\s\S]*?)(<\/w:p>)/g, (whole, open, body, close) => {
  if (!/<w:drawing>/.test(body) || /<w:t[^>]*>/.test(body)) return whole;
  let pPr = '';
  const pPrMatch = body.match(/<w:pPr>([\s\S]*?)<\/w:pPr>/);
  const ext = body.match(/<wp:extent\b[^>]*\bcy="(\d+)"/);
  const lineTwips = Math.max(240, Math.ceil((ext ? Number(ext[1]) : 0) / 635) + 20);
  // 行高用「最小值 atLeast」= 图片高度（twip），不继承模板的固定行距，也不依赖
  // 渲染器是否会给内嵌图片自动撑开行高；缩进归零、关闭网格对齐、居中。
  const fixed = `<w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="${lineTwips}" w:lineRule="atLeast"/><w:ind w:left="0" w:leftChars="0" w:right="0" w:hanging="0" w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="center"/>`;
  if (pPrMatch) {
    // 去掉样式引用与旧的缩进/行距/网格/对齐设置，用下面的字面值接管。
    const cleaned = pPrMatch[1]
      .replace(/<w:pStyle[^>]*\/>/g, '')
      .replace(/<w:ind[^>]*\/>/g, '')
      .replace(/<w:spacing[^>]*\/>/g, '')
      .replace(/<w:snapToGrid[^>]*\/>/g, '')
      .replace(/<w:jc[^>]*\/>/g, '');
    pPr = `<w:pPr>${cleaned}${fixed}</w:pPr>`;
  } else {
    pPr = `<w:pPr>${fixed}</w:pPr>`;
  }
  const replacedBody = body.replace(/<w:pPr>[\s\S]*?<\/w:pPr>/, pPr);
  imgParaCentered++;
  return `${open}${replacedBody}${close}`;
});

// 还原被保护的表格（token 是唯一的，替换回原始 XML）。
for (let i = 0; i < savedTables.length; i++) {
  doc = doc.replace(`\u0001mdle-tbl-${i}\u0001`, savedTables[i]);
}
// 导入时被保留成独立段落的图/表标题，导出时套回 Word 的 Caption 样式；
// 只处理紧邻图片/表格的段落，避免把正文里的「图 1 说明」误判成题注。
const captionResult = styleCaptionParagraphs(doc);
doc = captionResult.xml;
if (captionResult.styled) {
  console.log(`[md2docx] 图表标题套用 Caption 样式：${captionResult.styled} 处`);
  const stylesXml = (parts.get('word/styles.xml') || Buffer.from('')).toString('utf8');
  if (stylesXml && !/<w:style\b[^>]*w:styleId="Caption"/.test(stylesXml)) {
    const captionStyle = '<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/></w:style>';
    parts.set('word/styles.xml', Buffer.from(stylesXml.replace('</w:styles>', captionStyle + '</w:styles>'), 'utf8'));
  }
}

// **必须在此写回 document.xml**：图片居中是在 `doc` 内存字符串上做的，
// 漏掉这次 `parts.set` 会把居中改动丢进黑洞——成品里的图片段落仍是旧的
// 继承缩进/左对齐，等于白改。
parts.set('word/document.xml', Buffer.from(doc, 'utf8'));

if (toc && !flagOn(opt, 'no-update-fields')) {
  let s = (parts.get('word/settings.xml') || Buffer.from('<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"></w:settings>')).toString('utf8');
  if (!/<w:updateFields/.test(s)) s = s.includes('</w:settings>') ? s.replace('</w:settings>', '<w:updateFields w:val="true"/></w:settings>') : s.replace(/^<w:settings([^>]*)>/, '<w:settings$1><w:updateFields w:val="true"/>');
  parts.set('word/settings.xml', Buffer.from(s, 'utf8'));
}
fs.writeFileSync(out, writeZip([...parts].map(([name, data]) => ({ name, data }))));

// 4b) 页眉/页脚/背景水印：从风格档案的 sidecar 注回成品（pandoc 不会替我们保留这些）
let furnitureResult = null;
if (!flagOn(opt, 'no-furniture') && style && style.profile) {
  try {
    const prof = JSON.parse(fs.readFileSync(style.profile, 'utf8'));
    const f = prof.pageFurniture;
    // 没有页眉页脚、只有背景的模板也要注：背景记在档案 JSON 里，不靠 sidecar。
    if (f && ((f.parts && f.parts.length) || f.background)) {
      const sidecar = path.join(path.dirname(path.resolve(style.profile)), f.dirBase || (path.basename(style.profile, '.style.json') + '.page'));
      furnitureResult = applyPageFurniture(out, f, sidecar);
    }
  } catch (e) {
    furnitureResult = { applied: false, reason: String(e.message || e) };
  }
}

// 4c) 版式覆盖：把**用户显式改过的**字体 / 字号 / 页边距写进成品。
//
// 为什么在成品上做、而不是改档案或模板：档案是「这份文档本来长什么样」的记录，
// 是 round-trip 的基准；把临时偏好写进去会污染它，下次从 docx 抽档案就把
// 「我这次想用五号」当成原始设计。所以覆盖只作用于这一份导出的成品。
//
// 为什么用 `--body-font` 这种「覆盖」语义、而不是「档案没写才用」：档案里的
// fontEastAsia / sizeHalfPt **永远有值**（extractProfile 抽取时就兜底了），
// 「档案没写才用设置」这条链对这些字段是空转 —— 要让设置真的能用，只能让它
// 越过档案 —— 与 page / margins / tocDepth 同一条规则（设置 > 模板 > 出厂）。
//
// 必须排在 4b 之后：页眉页脚注入时会把 `pf-` 前缀的样式并进 styles.xml，
// 只覆盖正文会让页眉停在旧字号。也必须在 5) 自检之前 —— 自检要看到最终产物。
const bodyFont = strOpt(opt, 'body-font', null);
const latinFont = strOpt(opt, 'latin-font', null);
const headingFont = strOpt(opt, 'heading-font', null);
const bodySize = opt['body-size'] === undefined ? null : Number(opt['body-size']);
const headingSize = opt['heading-size'] === undefined ? null : Number(opt['heading-size']);
let styleOverride = null;
if (bodyFont || latinFont || headingFont || bodySize !== null || headingSize !== null) {
  const bad = [];
  // 字号是半磅值。0 会让 Word 静默回退默认字号 —— 同 font-scale 那条老教训。
  if (bodySize !== null && !(Number.isFinite(bodySize) && bodySize > 0)) bad.push(`--body-size=${opt['body-size']}（必须是 > 0 的半磅值，21=五号、24=小四）`);
  if (headingSize !== null && !(Number.isFinite(headingSize) && headingSize > 0)) bad.push(`--heading-size=${opt['heading-size']}（必须是 > 0 的半磅值）`);
  if (bad.length) {
    console.error(`❌ 版式覆盖参数无效：${bad.join('，')}`);
    try { fs.rmSync(out, { force: true }); } catch { /* 没写出来也无所谓 */ }
    process.exit(2);
  }
  styleOverride = styleOverrideDocx(out, { bodyFont, latinFont, headingFont, bodySize, headingSize });
  console.log(
    `[md2docx] 版式覆盖：${[
      bodyFont && `正文中文 ${bodyFont}`,
      latinFont && `正文西文 ${latinFont}`,
      headingFont && `标题中文 ${headingFont}`,
      bodySize !== null && `正文字号 ${bodySize}（${bodySize / 2}pt）`,
      headingSize !== null && `标题字号 ${headingSize}（${headingSize / 2}pt）`,
    ].filter(Boolean).join('、')}（改动 ${styleOverride.changed} 处样式）`,
  );
}

// 4d) 评审 sidecar 批注 → Word 原生 comments
let commentsResult = null;
if (opt.reviews && fs.existsSync(path.resolve(String(opt.reviews)))) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.resolve(String(opt.reviews)), 'utf8'));
    const threads = Array.isArray(parsed?.threads) ? parsed.threads : Array.isArray(parsed) ? parsed : [];
    commentsResult = injectDocxComments(out, threads);
    console.log(`[md2docx] 批注写入 Word：${commentsResult.injected} 条（跳过 ${commentsResult.skipped} 条）`);
  } catch (e) {
    console.error('⚠ 批注写入失败（不影响正文导出）：' + String(e.message || e));
  }
}

// 5) OPC 结构自检（改过包就要查：关系目标、内容类型、sectPr 引用）
const v = spawnSync(NODE, [path.join(HERE, 'validate-docx.mjs'), out, '--json'], { encoding: 'utf8', maxBuffer: 1 << 26 });
let opx = null;
try { opx = JSON.parse((v.stdout || '').trim()); } catch {}
if (v.status !== 0) {
  console.error('❌ 成品 docx 的 OPC 结构有问题，不要交付：\n' + (v.stdout || '') + (v.stderr || ''));
  process.exit(1);
}

// 6) 结果体检
const body2 = readZip(fs.readFileSync(out)).get('word/document.xml').toString('utf8');
const headings = {};
for (const m of body2.matchAll(/<w:pStyle w:val="([^"]+)"/g)) {
  const k = m[1].match(/^(?:Heading|heading)\s*([1-9])$/i) || m[1].match(/^([1-9])$/);
  if (k) headings['H' + k[1]] = (headings['H' + k[1]] || 0) + 1;
}
const docStat = {
  headings,
  headingTotal: Object.values(headings).reduce((x, y) => x + y, 0),
  tables: (body2.match(/<w:tbl>/g) || []).length,
  media: [...readZip(fs.readFileSync(out)).keys()].filter((k) => k.startsWith('word/media/')).length,
  bodyMedia: [...readZip(fs.readFileSync(out)).keys()].filter((k) => k.startsWith('word/media/') && !/\/hf-/.test(k)).length,
  page: opt.page === 'letter' ? 'Letter' : 'A4',
};
const mdCounts = {
  headings: (bodyForDoc.match(/^#{1,6} /gm) || []).length,
  tables: countTables(bodyForDoc),
  images: (bodyForDoc.match(/!\[[^\]]*\]\(/g) || []).length,
  mermaid: (bodyMd.match(/^[ \t]{0,3}```mermaid/gm) || []).length,
  plantuml: (bodyMd.match(/^[ \t]{0,3}```(?:plantuml|puml)/gim) || []).length,
};
const warn = [];
if (pageBreakMarkers && pbApplied !== pageBreakMarkers) {
  warn.push(`分页符标记 ${pageBreakMarkers} 处，实际只转成 ${pbApplied} 个 Word 分页符（哨兵段落未匹配上）`);
}
const expectHeadings = docStat.headingTotal + (titlePromoted ? 1 : 0); // 被提升为文档标题的那个不算章节
if (mdCounts.headings !== expectHeadings) warn.push(`标题数 md=${mdCounts.headings} docx=${docStat.headingTotal}（已提升为文档标题 ${titlePromoted ? 1 : 0}，预期 ${expectHeadings}）`);
if (mdCounts.tables !== docStat.tables) warn.push(`表格数不一致 md=${mdCounts.tables} docx=${docStat.tables}`);
// 正文图片数：bodyForDoc 已经把 mermaid 块替成了 ![]()，所以直接比即可（不要再加 mermaid 数）
if (mdCounts.images !== docStat.bodyMedia) warn.push(`正文图片数不一致 md=${mdCounts.images}（含 mermaid/PlantUML 替图 ${(mdCounts.mermaid || 0) + (mdCounts.plantuml || 0)} 块）docx=${docStat.bodyMedia}（成品共 ${docStat.media} 张，其中页眉页脚水印 ${docStat.media - docStat.bodyMedia} 张不计入；检查 assets/ 相对路径与 --resource-path）`);
// 图片段落居中：正文每张独立图片段落都应被处理成居中。嵌在文字/表格里的
// 图不计入处理（它们不是独立段落，本就不需要居中）——差异在此属正常，
// 只记录数量供人工核对，不加进 warnings。
const bodyImagesInDocx = (body2.match(/<w:drawing>/g) || []).length;
if (imgParaCentered) console.log(`[md2docx] 图片段落居中处理 ${imgParaCentered} 段（正文 drawing 共 ${bodyImagesInDocx} 处，差异为内联/表格图）`);

if (!flagOn(opt, 'keep-tmp')) fs.rmSync(tmp, { recursive: true, force: true });
console.log(JSON.stringify({
  out, bytes: fs.statSync(out).size, title, markdown: mdCounts, docx: docStat, toc: !!toc, warnings: warn,
  imgParaCentered,
  imgScaled,
  mermaid: mermaid
    ? { blocks: mermaid.blocks, rendered: mermaid.rendered, failed: mermaid.failed, images: (mermaid.images || []).map((i) => i.file) }
    : mmdCount ? 'skipped (--no-mermaid)' : null,
  plantuml: plantuml
    ? { blocks: plantuml.blocks, rendered: plantuml.rendered, failed: plantuml.failed, images: (plantuml.images || []).map((i) => i.file) }
    : pumlCount ? 'skipped (--no-plantuml)' : null,
  style: style || '默认模板',
  pageFurniture: furnitureResult,
  comments: commentsResult,
  captionsStyled: captionResult.styled,
  styleOverride: styleOverride
    ? {
        正文中文: bodyFont || '（沿用）',
        正文西文: latinFont || '（沿用）',
        标题中文: headingFont || '（沿用）',
        正文字号: bodySize === null ? '（沿用）' : `${bodySize}（${bodySize / 2}pt）`,
        标题字号: headingSize === null ? '（沿用）' : `${headingSize}（${headingSize / 2}pt）`,
        改到的样式: styleOverride.changed,
      }
    : null,
  opcx: opx ? { parts: opx.parts, headers: opx.headers, footers: opx.footers, media: opx.media, sectRefs: opx.sectRefs, headerText: opx.headerText, 页码页脚: opx.footerHasPage } : null,
  titleBlock: { 文档标题: title, 元信息标题段删除: metaTitleRemoved, 首个H1提升为Title: titlePromoted, 首页表格居中: coverCentered },
  pageBreaks: pbApplied,
  shadingApplied: shadingApplied || null,
  pageSetup: style && !opt.page && !opt.margins ? '沿用风格档案' : '脚本默认',
  markdownToc: droppedToc ? '已剔除（改用 Word 目录域；要保留加 --keep-md-toc）' : null,
  nextStep: toc
    ? '目录是 Word 目录域（不是从 Markdown 搬过来的），打开时按提示更新域才出页码；不需要目录页就去掉 --toc（Word 导航窗格已能导航）'
    : '未生成目录域：Word 用导航窗格（Ctrl+F 或直接点侧栏）即可跳转章节',
}, null, 1));
