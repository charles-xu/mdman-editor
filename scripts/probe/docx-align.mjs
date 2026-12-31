/**
 * 探针：导出 docx 的段落对齐。
 *
 *   node scripts/probe/docx-align.mjs <档案.style.json> [正文文本...]
 *
 * 不传档案时用一个「正文居中」的合成档案——那正是曾经导致整篇导出居中的配置。
 *
 * 判据：
 *   1. Normal / BodyText / FirstParagraph 不得有 `<w:jc>`（正文左对齐基线）；
 *   2. 档案里给了 align 的标题级别，对应 HeadingN 必须拿到同样的 jc；
 *   3. 正文每个段落都不能是 center（除非它自己显式写了）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, attrOf, finish, paragraphAlign, paragraphs, readDocx, report, requireEnv, styleXml } from './lib.mjs';

const profilePath = process.argv[2] && !process.argv[2].startsWith('--') ? path.resolve(process.argv[2]) : null;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-align-'));

// 文档用 `##` 起头：首个 H1 会被 md2docx 提升成 Title，那样就看不到 Heading1 了。
const markdown = '## 小节一\n\n第一段正文。\n\n第二段正文。\n\n## 小节二\n\n第三段正文。\n';
const mdFile = path.join(tmp, 'doc.md');
fs.writeFileSync(mdFile, markdown);

const syntheticProfile = {
  profileVersion: 1,
  name: 'probe-center-body',
  page: { size: 'a4', w: 11906, h: 16838, margins: { top: 1440, right: 1800, bottom: 1440, left: 1800, header: 851, footer: 992, gutter: 0 } },
  // 关键：正文样本「居中」。这正是用户报的「全都居中」的输入。
  body: { fontEastAsia: '宋体', fontLatin: 'Times New Roman', sizeHalfPt: 24, align: 'center', samples: 5 },
  headings: {
    1: { fontEastAsia: '黑体', sizeHalfPt: 32, bold: true, align: 'center', samples: 1 },
    2: { fontEastAsia: '黑体', sizeHalfPt: 28, bold: true, align: 'center', samples: 1 },
  },
  table: { borderSz: 4, borderColor: 'auto', headerShading: null, cellMargin: 108, samples: 0 },
  list: { samples: 0 },
  code: { fontLatin: 'Consolas', fontEastAsia: '宋体', sizeHalfPt: 18, shading: 'F2F2F2' },
  quote: { samples: 0 },
  toc: { depth: 3, headingText: '目录' },
  title: { fontEastAsia: '黑体', sizeHalfPt: 44, bold: true, align: 'center' },
};

const useProfile = profilePath ?? path.join(tmp, 'synthetic.style.json');
if (!profilePath) fs.writeFileSync(useProfile, JSON.stringify(syntheticProfile, null, 2));
requireEnv(fs.existsSync(useProfile), `档案不存在：${useProfile}`);
console.log(`档案：${useProfile}${profilePath ? '' : '（合成：正文样本居中）'}`);

const out = path.join(tmp, 'out.docx');
execFileSync(
  process.execPath,
  [path.join(ROOT, 'resources/document-pipeline/scripts/md2docx.mjs'), mdFile, '--style', useProfile, '-o', out],
  { encoding: 'utf8', maxBuffer: 1 << 26 }
);

const parts = await readDocx(out);
const styles = parts.get('word/styles.xml').toString('utf8');
requireEnv(styles.length > 0, 'styles.xml 为空');
requireEnv(styleXml(styles, 'Normal') !== null, 'styles.xml 里找不到 Normal 样式（模板与预期不同，探针无效）');

let failures = 0;

for (const id of ['Normal', 'BodyText', 'FirstParagraph']) {
  const xml = styleXml(styles, id);
  requireEnv(xml !== null, `缺少样式 ${id}`);
  const align = paragraphAlign(xml);
  failures += report(`正文样式 ${id} 左对齐`, align === null || align === 'left', `jc=${align ?? '(无)'}`);
}

const profile = JSON.parse(fs.readFileSync(useProfile, 'utf8'));
for (const [level, heading] of Object.entries(profile.headings ?? {})) {
  if (!heading?.align) continue;
  const id = `Heading${level}`;
  const xml = styleXml(styles, id);
  requireEnv(xml !== null, `缺少样式 ${id}（档案指定了 ${level} 级标题，模板里却没有）`);
  const align = paragraphAlign(xml);
  failures += report(`标题 ${id} 跟随档案`, align === heading.align, `档案=${heading.align} 实际=${align ?? '(无)'}`);
}

// 正文段落：pandoc 给它们写 BodyText / FirstParagraph / Compact，而不是留空。
// 空 style 也可能出现（表格单元等），一并算正文。
const BODY_STYLES = new Set([null, 'BodyText', 'FirstParagraph', 'Compact', 'Normal']);
const allParagraphs = paragraphs(parts.get('word/document.xml').toString('utf8'));
const bodyParagraphs = allParagraphs.filter(p => BODY_STYLES.has(p.style));
requireEnv(bodyParagraphs.length > 0, '按样式名找不到正文段落，探针无效（pandoc 的样式命名可能变了）');

// 段落自带的 jc 会覆盖样式。样式已左对齐、段落却又写 center，等于「全都居中」没修好。
const centered = bodyParagraphs.filter(p => p.align === 'center');
failures += report(
  '正文段落没有居中',
  centered.length === 0,
  `${bodyParagraphs.length} 段中 ${centered.length} 段显式居中`
);

console.log(`\n输出：${out}`);
finish(failures);