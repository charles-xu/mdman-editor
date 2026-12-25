/**
 * Heading numbering rules shared by every surface that shows them.
 *
 * The editor decoration, the outline tree and the DOCX export must agree on
 * WHICH headings get a number and WHAT that number is - an outline that reads
 * `1.2` while the exported Word says `1.1` would be worse than no numbering at
 * all. Kept free of `vscode` and ProseMirror imports so both bundles and
 * `node --test` can use the same implementation.
 */

/** A leading number the reader already put there. */
const LEADING_NUMBER =
  /^(?:\d+(?:[.．]\d+)*[.．]?\s+|(?:第\s*[0-9一二三四五六七八九十百]+\s*[章节篇部])\s*|[（(]\s*\d+\s*[)）]\s*|[0-9一二三四五六七八九十]+[、.．]\s*)/;

/**
 * A heading's text as a READER should see it: CommonMark backslash escapes
 * resolved.
 *
 * `## 1\. 范围` is how you write a heading that starts with a digit and a dot
 * without it becoming an ordered-list item, and `## \# 号` how you write a
 * literal `#`. The rich view shows `1. 范围` and `# 号`; the outline showed
 * `1\. 范围`, so the same heading read two different ways in one window - the
 * user's complaint is exactly that (2026-12-08).
 *
 * Display only. `Heading.text` stays the RAW source line: the `[toc]` anchor
 * slug, the "already numbered" check and the outline's identity comparison are
 * all about the bytes in the file, and unescaping those would change what gets
 * written.
 *
 * Scope: backslash escapes only. CommonMark also resolves character references
 * (`&amp;`), but they are vanishingly rare in headings and decoding them needs
 * the full entity table - half a table would be worse than none. `revealHeading`
 * is unaffected either way: `normalizeForAnchor` strips the backslash and the
 * escaped character alike, so raw and unescaped normalise to the same key.
 */
export function unescapeHeadingText(text: string): string {
  // CommonMark: a backslash escapes ASCII punctuation, and before anything else
  // (a space, a letter, a CJK character) it is a literal backslash. That is why
  // the pattern is an explicit punctuation class rather than `\\(.)` - the
  // latter would turn `C:\Users` into `C:Users`.
  return text.replace(/\\([!-\/:-@\[-`{-~])/g, '$1');
}

/**
 * Strip inline Markdown markup from heading text for display surfaces (outline
 * tree, outline tooltip). Word imports keep revision strikethrough (`~~…~~`)
 * and footnote references (`[^3]`) in heading lines; showing the raw markers in
 * the outline showed those raw markers verbatim. The editor renders them
 * (strikethrough / superscript ref), so the outline must show the same reading.
 * Source text stays untouched; this is display only.
 */
export function cleanHeadingDisplay(text: string): string {
  return String(text)
    .replace(/\[\^[^\]]+\]/g, '')
    .replace(/<\/?(?:u|ins|del|s|mark|sub|sup|span|a)\b[^>]*>/gi, '')
    .replace(/~~/g, '')
    .replace(/\*\*/g, '')
    .replace(/__/g, '')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/`/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    // 去掉标记后可能在开头/结尾留下空白；保留原文字。
    .trim();
}

export function hasLeadingNumber(text: string): boolean {
  return LEADING_NUMBER.test(text.trim());
}

export interface NumberableHeading {
  level: number;
  text: string;
}

/**
 * Compute the number for each heading (`1`, `1.1`, `1.1.1`), or null for
 * entries that must not receive one.
 *
 * Rules mirrored from Typora, and shared with the export:
 *   - levels count from the document's SHALLOWEST numbered heading, so a spec
 *     that starts at `##` still gets `1`, `1.1`;
 *   - a skipped level writes 0 (`1` then `3` -> `1`, `1.0.1`);
 *   - a leading H1 that is the ONLY H1 in the document is the document title
 *     and is not numbered;
 *   - blank headings are skipped and do not consume a number.
 */
export function computeNumbers(headings: NumberableHeading[]): Array<string | null> {
  const out: Array<string | null> = headings.map(() => null);
  const active = headings
    .map((heading, index) => ({ heading, index }))
    .filter(({ heading }) => unescapeHeadingText(heading.text).trim().length > 0);
  if (active.length === 0) return out;

  /**
   * The document title: an H1 that is the ONLY H1 in the document. When H1
   * appears more than once it is a chapter level, not a title - numbering it
   * away would turn `# 1 范围` … `# 2 附录` into `0.1`, `0.2`.
   */
  const h1Count = active.filter(({ heading }) => heading.level === 1).length;
  const titleIndex = active[0].heading.level === 1 && h1Count === 1 ? active[0].index : -1;

  // Chapters count from the shallowest NUMBERED level, so a document whose H1
  // is its title still starts its chapters at `1`.
  const numbered = active.filter(({ index }) => index !== titleIndex);
  if (numbered.length === 0) return out;
  const base = Math.min(...numbered.map(({ heading }) => heading.level));

  const counters: number[] = [];
  for (const { heading, index } of numbered) {
    const depth = heading.level - base;
    if (depth < 0) continue;

    if (depth === 0) {
      // A new top-level chapter resets everything below it.
      counters.length = 1;
      counters[0] = (counters[0] ?? 0) + 1;
    } else {
      // Skipped levels stay 0, so `#` -> `###` reads `1` then `1.0.1`.
      while (counters.length <= depth) counters.push(0);
      counters.length = depth + 1;
      counters[depth] = (counters[depth] ?? 0) + 1;
    }

    out[index] = counters.slice(0, depth + 1).map(value => value ?? 0).join('.');
  }
  return out;
}

/**
 * The label a surface should show for a heading whose visible text is already
 * unescaped (`displayText`): `1.1 术语` when a number applies and the heading
 * does not already carry its own number, otherwise the text untouched.
 */
export function headingNumberLabel(displayText: string, number: string | null): string {
  if (number === null || hasLeadingNumber(displayText)) return displayText;
  return `${number} ${displayText}`;
}

/** GitHub-style anchor slug; CJK is preserved, which matters for Chinese specs. */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}
