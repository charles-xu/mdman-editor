// scripts/lib/style-override.mjs —— 把用户**显式改过的**字体 / 字号写进导出的成品
//
// 与「设置 → 模板 → 出厂」三层取值的关系：它落在第 1 档（设置覆盖模板）。
//
// 为什么这些字段特别值得说明：档案里的 `body.fontEastAsia` / `body.sizeHalfPt`
// **永远有值** —— extractProfile 抽取时就会兜底填上（没有就写宋体 / pandoc 默认字号）。
// 若把这条链实现成「档案没写才用设置」，这些字段的设置会**永远轮不上**。
// 「设置覆盖模板」对它们而言不只是更符合直觉，也是唯一能生效的做法。
//
// 为什么作用在**成品**而不是档案/模板：档案是「这份文档本来长什么样」的记录，是
// round-trip 的基准。把「我这次想用五号」写进去，下次从 docx 抽档案就会把这次
// 的临时偏好当成原始设计。所以覆盖只改这一份产物。
//
// 为什么改 styles.xml 而不是 document.xml：pandoc 生成的正文不带内联字号
// （实测成品 document.xml 里 <w:sz> 为 0 处），字号与字体全在样式里。但页眉/页脚
// 部件是独立 XML、可能带内联字号（水印文字尤其常见），所以 header*/footer* 也一起扫。
//
// ⚠️ 字号只认**元素** `<w:sz w:val="N"/>`，绝不碰**属性** `w:sz="N"` —— 后者是表格
// 边框粗细（1/8 磅）。改错会把边框一起改粗改细，而 Word 不会报任何错。
import fs from 'node:fs';
import { readZip, writeZip } from './zip.mjs';
import { footnoteSizeOf } from './docx-style.mjs';

/** `<w:sz w:val="24"/>` / `<w:szCs w:val="24"/>`，容忍空元素斜杠前的空格。 */
const SZ_ELEMENT = /<w:(?:sz|szCs)\b[^>]*\/>/g;
const SZ_VAL = /(\bw:val=")(-?\d+)(")/;

/** 正文族样式：改字号/西文字体时这些都要跟着改。 */
const BODY_STYLE_IDS = ['Normal', 'BodyText', 'FirstParagraph', 'Compact', 'BlockText'];
/** 脚注样式：字体跟着正文，字号按 Word 惯例比正文小一档（推导见 footnoteSizeOf）。 */
const FOOTNOTE_STYLE_IDS = ['FootnoteText', 'FootnoteBlockText'];
/** 标题族样式：`Heading1`…`Heading9`（pandoc 只用到 1-6，多写不亏）。 */
const HEADING_STYLE_IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `Heading${n}`);

/** 需要一起扫的部件：正文样式、正文、页眉页脚。 */
function isTargetPart(name) {
  return (
    name === 'word/styles.xml' ||
    name === 'word/document.xml' ||
    /^word\/(header|footer)\d*\.xml$/.test(name)
  );
}

/** 取一个 `<w:style>` 块（含未闭合的情形）。 */
function styleBlock(xml, styleId) {
  const at = xml.indexOf(`w:styleId="${styleId}"`);
  if (at < 0) return null;
  const start = xml.lastIndexOf('<w:style', at);
  const end = xml.indexOf('</w:style>', at);
  if (end < 0) return null;
  return { start, end: end + '</w:style>'.length, text: xml.slice(start, end + '</w:style>'.length) };
}

/**
 * 把中文（eastAsia）字体写进某个样式的 rPr。
 *
 * 只改 `w:eastAsia`：西文字体是另一个属性（`w:ascii` / `w:hAnsi`），两者在 Word 里
 * 是分开生效的 —— 一起改会让用户「只想换中文」的意图变成「连数字和英文也换了」。
 */
function setEastAsia(styleText, font) {
  if (/<w:rFonts[^>]*\/>/.test(styleText)) {
    return styleText.replace(/<w:rFonts[^>]*\/>/, (tag) => {
      const stripped = tag.replace(/\s+w:eastAsia(?:Theme)?="[^"]*"/g, '');
      return stripped.replace(/\/>$/, ` w:eastAsia="${font}"/>`);
    });
  }
  if (/<w:rPr>/.test(styleText)) return styleText.replace(/<w:rPr>/, `<w:rPr><w:rFonts w:eastAsia="${font}"/>`);
  return styleText.replace(/<\/w:style>/, `<w:rPr><w:rFonts w:eastAsia="${font}"/></w:rPr></w:style>`);
}

/** 把西文字体写进某个样式（`w:ascii` / `w:hAnsi` / `w:cs` 一起，它们是一组）。 */
function setLatin(styleText, font) {
  const attrs = `w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"`;
  if (/<w:rFonts[^>]*\/>/.test(styleText)) {
    return styleText.replace(/<w:rFonts[^>]*\/>/, (tag) => {
      const stripped = tag.replace(/\s+w:(?:ascii|hAnsi|cs)(?:Theme)?="[^"]*"/g, '');
      return stripped.replace(/\/>$/, ` ${attrs}/>`);
    });
  }
  if (/<w:rPr>/.test(styleText)) return styleText.replace(/<w:rPr>/, `<w:rPr><w:rFonts ${attrs}/>`);
  return styleText.replace(/<\/w:style>/, `<w:rPr><w:rFonts ${attrs}/></w:rPr></w:style>`);
}

/** 把字号（半磅）写进某个样式：没有 sz 元素就补一个。 */
function setSize(styleText, halfPt) {
  if (SZ_ELEMENT.test(styleText)) {
    SZ_ELEMENT.lastIndex = 0;
    return styleText.replace(SZ_ELEMENT, (el) => el.replace(SZ_VAL, `$1${halfPt}$3`));
  }
  SZ_ELEMENT.lastIndex = 0;
  const sz = `<w:sz w:val="${halfPt}"/><w:szCs w:val="${halfPt}"/>`;
  if (/<w:rPr>/.test(styleText)) return styleText.replace(/<w:rPr>/, `<w:rPr>${sz}`);
  return styleText.replace(/<\/w:style>/, `<w:rPr>${sz}</w:rPr></w:style>`);
}

/**
 * 就地把版式覆盖写进一个 docx 文件，返回改到的样式数。
 *
 * 幂等：同一个值写两次结果相同；只写 rPr（字体/字号），不动 pPr（段距/缩进/边框）。
 */
export function styleOverrideDocx(docxPath, options) {
  const { bodyFont, latinFont, headingFont, bodySize, headingSize } = options;
  const parts = readZip(fs.readFileSync(docxPath));
  let changed = 0;

  const stylesBuf = parts.get('word/styles.xml');
  if (stylesBuf) {
    let styles = stylesBuf.toString('utf8');

    // 正文族：docDefaults 是「没被样式覆盖的部分」的兜底，必须一起改 ——
    // 否则有些段落（pandoc 的裸 <w:p>）仍然是旧字体。
    if (bodyFont || latinFont || bodySize) {
      styles = styles.replace(/<w:docDefaults>[\s\S]*?<\/w:docDefaults>/, (whole) => {
        let d = whole;
        if (bodyFont) d = setEastAsia(d, bodyFont);
        if (latinFont) d = setLatin(d, latinFont);
        if (bodySize) d = setSize(d, bodySize);
        changed++;
        return d;
      });
    }

    const applyTo = (ids, { font, latin, size }) => {
      for (const id of ids) {
        const block = styleBlock(styles, id);
        if (!block) continue;
        let next = block.text;
        if (font) next = setEastAsia(next, font);
        if (latin) next = setLatin(next, latin);
        if (size) next = setSize(next, size);
        if (next !== block.text) {
          styles = styles.slice(0, block.start) + next + styles.slice(block.end);
          changed++;
        }
      }
    };
    applyTo(BODY_STYLE_IDS, { font: bodyFont, latin: latinFont, size: bodySize });
    applyTo(FOOTNOTE_STYLE_IDS, { font: bodyFont, latin: latinFont, size: bodySize ? footnoteSizeOf(bodySize) : null });
    applyTo(HEADING_STYLE_IDS, { font: headingFont, size: headingSize });

    if (changed) parts.set('word/styles.xml', Buffer.from(styles, 'utf8'));
  }

  // 页眉/页脚/正文里的**内联**字体字号。pandoc 正文不带内联，但水印与页眉常带；
  // 只改 styles.xml 会让页眉停在旧字号，正文改了页眉没改是很容易漏的一处。
  for (const [name, data] of parts) {
    if (name === 'word/styles.xml') continue;
    if (!/^word\/(header|footer)\d*\.xml$/.test(name)) continue;
    let xml = data.toString('utf8');
    const before = xml;
    if (bodyFont || headingFont) {
      const font = bodyFont || headingFont;
      xml = xml.replace(/<w:rFonts[^>]*\/>/g, (tag) => {
        const stripped = tag.replace(/\s+w:eastAsia(?:Theme)?="[^"]*"/g, '');
        return stripped.replace(/\/>$/, ` w:eastAsia="${font}"/>`);
      });
    }
    if (bodySize || headingSize) {
      const sz = bodySize || headingSize;
      xml = xml.replace(SZ_ELEMENT, (el) => el.replace(SZ_VAL, `$1${sz}$3`));
      SZ_ELEMENT.lastIndex = 0;
    }
    if (xml !== before) {
      parts.set(name, Buffer.from(xml, 'utf8'));
      changed++;
    }
  }

  if (changed) {
    fs.writeFileSync(docxPath, writeZip([...parts].map(([name, data]) => ({ name, data }))));
  }
  return { changed };
}
