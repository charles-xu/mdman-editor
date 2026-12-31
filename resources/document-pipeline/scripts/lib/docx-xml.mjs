/** Shared OOXML paragraph snippets used by the docx pipeline. */

/** Paragraph style id (`<w:pStyle w:val="…">`), or null. */
export function paragraphStyleId(pXml) {
  return (pXml.match(/<w:pStyle w:val="([^"]+)"/) || [])[1] || null;
}

/** Direct `<w:numPr>` fields of a `<w:pPr>` block (raw strings, undefined when absent). */
export function numPrOfPPr(pPr) {
  const np = pPr.match(/<w:numPr>[\s\S]*?<\/w:numPr>/);
  if (!np) return null;
  return {
    raw: np[0],
    numId: (np[0].match(/<w:numId w:val="(\d+)"/) || [])[1],
    ilvl: (np[0].match(/<w:ilvl w:val="(\d+)"/) || [])[1],
  };
}

/** Direct `<w:numPr>` fields of a paragraph (undefined when absent). */
export function paragraphNumPr(pXml) {
  const pPr = (pXml.match(/<w:pPr>[\s\S]*?<\/w:pPr>/) || [''])[0];
  return numPrOfPPr(pPr);
}

/** Decode XML character and named entities. */
export function decodeXmlEntities(text) {
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

/** Escape text for XML attribute values or text nodes. */
export function xmlEscape(text) {
  return String(text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Concatenate all `<w:t>` text nodes in a WordprocessingML fragment. */
export function wordText(xml) {
  return [...String(xml).matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
    .map(match => decodeXmlEntities(match[1]))
    .join('');
}
