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
