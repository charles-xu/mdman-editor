/** Restore Word Caption style and SEQ fields on imported figure/table captions. */
import { decodeXmlEntities, wordText, xmlEscape } from './docx-xml.mjs';
const CAPTION_MARKER = /^[ \t]*(图|表|figure|fig\.?|table|tab\.?)(?=[ \t]|[:：、.\-—]|[0-9０-９]|[A-Za-z]|[一二三四五六七八九十百千零〇]|$)/i;
const CAPTION_NUMBER = /^(?:[A-Za-z]{1,3}(?:[.\-－—]?[0-9０-９]+)+|[0-9０-９]+(?:[.\-－—][0-9０-９]+)*|[一二三四五六七八九十百千零〇]+)/;
const CAPTION_SEPARATOR = /^[:：、.\-—]+[ \t]*/;

function parseCaption(text) {
  const marker = CAPTION_MARKER.exec(text);
  if (!marker) return null;
  const token = marker[1].toLowerCase();
  const kind = token === '图' || token === 'figure' || token === 'fig' || token === 'fig.' ? 'figure' : 'table';
  const afterMarker = text.slice(marker[0].length);
  const lead = (/^[ \t]*/.exec(afterMarker) || [''])[0];
  let rest = afterMarker.slice(lead.length);
  const num = CAPTION_NUMBER.exec(rest);
  if (!num) {
    if (!CAPTION_SEPARATOR.test(rest)) return null;
    rest = rest.replace(CAPTION_SEPARATOR, '').trim();
    if (!rest || /[。！？.!?]$/.test(rest)) return null;
    return { kind, fieldable: false };
  }
  const number = num[0];
  const suffix = rest.slice(number.length);
  const title = suffix.replace(CAPTION_SEPARATOR, '').trim();
  if (!title || /[。！？.!?]$/.test(title)) return null;
  const fieldName = token === '图' || token === 'fig' || token === 'fig.' ? '图' : token === '表' ? '表' : kind === 'figure' ? 'Figure' : 'Table';
  return {
    kind,
    fieldable: /^\d+$/.test(number),
    prefix: marker[0] + lead,
    number,
    suffix,
    fieldName,
  };
}

function setCaptionStyle(pXml) {
  const pPr = pXml.match(/<w:pPr>[\s\S]*?<\/w:pPr>/);
  if (pPr) {
    let next = pPr[0];
    if (/<w:pStyle\b[^>]*\/>/.test(next)) next = next.replace(/<w:pStyle\b[^>]*\/>/, '<w:pStyle w:val="Caption"/>');
    else next = next.replace('<w:pPr>', '<w:pPr><w:pStyle w:val="Caption"/>');
    return { pXml: pXml.replace(pPr[0], next), pPr: next };
  }
  const pPrXml = '<w:pPr><w:pStyle w:val="Caption"/></w:pPr>';
  return { pXml: pXml.replace(/(<w:p\b[^>]*>)/, '$1' + pPrXml), pPr: pPrXml };
}

function captionWithSeqField(pXml, parts, pPr) {
  const open = (/^<w:p\b[^>]*>/.exec(pXml) || ['<w:p>'])[0];
  const field = [
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>',
    `<w:r><w:instrText xml:space="preserve"> SEQ ${xmlEscape(parts.fieldName)} \\* ARABIC </w:instrText></w:r>`,
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>',
    `<w:r><w:t>${xmlEscape(parts.number)}</w:t></w:r>`,
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
  ].join('');
  return `${open}${pPr}<w:r><w:t xml:space="preserve">${xmlEscape(parts.prefix)}</w:t></w:r>${field}<w:r><w:t xml:space="preserve">${xmlEscape(parts.suffix)}</w:t></w:r></w:p>`;
}

/** Apply Caption style and numeric SEQ fields to paragraphs adjacent to images/tables. */
export function styleCaptionParagraphs(docXml) {
  const blocks = [...String(docXml).matchAll(/<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)]
    .map(m => ({ start: m.index, end: m.index + m[0].length, xml: m[0], kind: m[0].startsWith('<w:tbl') ? 'table' : 'paragraph' }));
  const replacements = [];
  let fields = 0;
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (block.kind !== 'paragraph') continue;
    const parts = parseCaption(wordText(block.xml).trim());
    if (!parts) continue;
    const prev = blocks[i - 1];
    const next = blocks[i + 1];
    const adjacentImage = (b) => b && b.kind === 'paragraph' && /<w:(?:drawing|pict)\b/.test(b.xml);
    const adjacentTable = (b) => b && b.kind === 'table';
    const isCaption = parts.kind === 'figure'
      ? adjacentImage(prev) || adjacentImage(next)
      : adjacentTable(prev) || adjacentTable(next);
    if (!isCaption) continue;
    const styled = setCaptionStyle(block.xml);
    let nextXml = styled.pXml;
    if (parts.fieldable) {
      nextXml = captionWithSeqField(styled.pXml, parts, styled.pPr);
      fields += 1;
    }
    if (nextXml !== block.xml) replacements.push({ start: block.start, end: block.end, xml: nextXml });
  }
  let out = String(docXml);
  for (const r of replacements.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, r.start) + r.xml + out.slice(r.end);
  }
  return { xml: out, styled: replacements.length, fields };
}
