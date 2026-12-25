/**
 * Chapter numbering for DOCX export: `1`, `1.1`, `1.1.1`.
 *
 * Design choice, and why:
 *
 * The bundled docx pipeline's convention is that section numbers live IN THE
 * HEADING TEXT (`## 6.9 数据备份流程`), and its reference template deliberately
 * turns OFF Heading auto-numbering so Word does not add a second set. Writing
 * numbers into the heading text behaves the same way: the numbers are part of
 * the Markdown and therefore appear in exports and in other editors.
 *
 * So numbering is applied to a TEMPORARY copy of the markdown at export time.
 * The user's .md file is never rewritten, and Word shows real numbers.
 * Word-side multilevel numbering (numbering.xml + numPr on Heading styles) was
 * deliberately not chosen: it would double-number against any template that
 * already carries numbering, which is the common case for a corporate spec.
 *
 * The RULES live in `shared/headingNumbers.ts` so the editor decoration and the
 * outline tree show the exact same numbers this export writes. This module only
 * knows how to splice those numbers into heading lines.
 */
import { extractHeadings } from './sync/headings';
import { computeNumbers, hasLeadingNumber, unescapeHeadingText } from '../shared/headingNumbers';

export { computeNumbers, hasLeadingNumber } from '../shared/headingNumbers';

export type NumberingMode = 'off' | 'auto';

export interface NumberingResult {
  /** The markdown to hand to the exporter. */
  markdown: string;
  numbered: number;
  /** Headings left alone because they already carry a number. */
  alreadyNumbered: number;
  /** The document title H1, when one was detected and skipped. */
  titleSkipped: boolean;
  /** id-free preview of what was applied, for the confirmation dialog. */
  preview: Array<{ line: number; before: string; after: string }>;
  changed: boolean;
}

/**
 * Prefix heading lines with numbers, in place, without touching anything else.
 *
 * Heading discovery is `extractHeadings` (fences, front matter, setext), the
 * same parser the outline and `[toc]` use - so a setext heading gets a number
 * here too, and a `#` inside a fenced code block never becomes a chapter.
 */
export function applyNumbering(markdown: string, mode: NumberingMode): NumberingResult {
  const untouched: NumberingResult = {
    markdown,
    numbered: 0,
    alreadyNumbered: 0,
    titleSkipped: false,
    preview: [],
    changed: false,
  };
  if (mode !== 'auto') return untouched;

  const lines = markdown.split('\n');
  const headings = extractHeadings(markdown);
  if (headings.length === 0) return untouched;

  const numbers = computeNumbers(headings);
  let numbered = 0;
  let alreadyNumbered = 0;
  let titleSkipped = false;
  const preview: NumberingResult['preview'] = [];

  headings.forEach((heading, index) => {
    const number = numbers[index];
    const display = unescapeHeadingText(heading.text);
    const blank = display.trim().length === 0;
    const line = lines[heading.line] ?? '';

    if (number === null) {
      if (!blank && !hasLeadingNumber(display)) titleSkipped = true;
      return;
    }
    // 判断「已经带编号」用读者看到的文字：`## 1\. 范围` 显示为 `1. 范围`，
    // 与编辑区、大纲同口径，否则同一个标题会在导出里被加上第二个号。
    if (hasLeadingNumber(display)) {
      alreadyNumbered += 1;
      return;
    }

    const atx = /^( {0,3}#{1,6}\s+)(\S.*?)(\s*#*\s*)$/.exec(line);
    let next: string;
    if (atx) {
      next = `${atx[1]}${number} ${atx[2]}${atx[3]}`;
    } else {
      // setext 标题：文字行是 `heading.line`，下划线在下一行。前缀写在文字行上。
      const text = /^(\s*)(.*?)(\r?)$/.exec(line);
      if (!text || text[2].trim().length === 0) return;
      next = `${text[1]}${number} ${text[2]}${text[3]}`;
    }
    if (next === line) return;
    lines[heading.line] = next;
    preview.push({ line: heading.line, before: line, after: next });
    numbered += 1;
  });

  return {
    markdown: lines.join('\n'),
    numbered,
    alreadyNumbered,
    titleSkipped,
    preview,
    changed: numbered > 0,
  };
}

/**
 * Where to put the numbered copy: the SAME directory as the source, because
 * md2docx resolves image paths relative to the markdown file. Moving it to a
 * temp dir would silently break every `![](assets/…)`.
 */
export function numberedScratchPath(markdownPath: string): string {
  const dir = markdownPath.slice(0, Math.max(markdownPath.lastIndexOf('/'), markdownPath.lastIndexOf('\\')) + 1);
  const stem = markdownPath
    .slice(dir.length)
    .replace(/\.(mdtxt|md)$/i, '');
  return `${dir}.${stem}.numbered.mdtxt`;
}
