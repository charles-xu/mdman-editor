/**
 * Rich view -> Markdown source line mapping, used by source mode to keep the
 * raw pane on the block the user is looking at.
 *
 * The search runs over the file's own body bytes (the same bytes the source pane
 * shows), never over `editor.getMarkdown()`: the serializer's blank-line and
 * table-cell rewrites drift by lines. Unmatched blocks are interpolated between
 * matched neighbours so a miss stays local.
 */
import type { Node as PMNode } from '@tiptap/pm/model';

/** Searchable text of a top-level block; image-only blocks fall back to alt/src.
 * Tables use only the header row so the needle lands on the table's first source line
 * (whole-table text concatenates cells without the pipes/delimiter row). */
export function blockSearchText(node: PMNode): string {
  if (node.type.name === 'table') {
    const header = node.firstChild?.textContent ?? '';
    if (header.trim().length > 0) return header;
  }
  const text = node.textContent;
  if (text.trim().length > 0) return text;
  let extra = '';
  node.descendants(child => {
    if (child.type.name === 'image') extra += ` ${child.attrs.alt ?? ''} ${child.attrs.src ?? ''}`;
    return true;
  });
  return extra;
}

/**
 * Strip Markdown decoration so the rich view's text meets the source's words:
 * emphasis/code delimiters, list and quote markers, brackets, pipes - and all
 * whitespace, which the rich view collapses and the source wraps (including the
 * non-breaking spaces the parser substitutes for blank lines).
 *
 * Exported because more than one comparison on the RENDERER side needs the same
 * key: the outline hands over a RAW markdown heading ("## **粗体**与代码") while
 * the document holds the parsed text ("粗体与代码"), and `revealHeading` compares
 * the two through this. The host does its own heading matching by line number
 * (`headingNodeAtLine`), so nothing outside `webview/` imports this.
 */
export function normalizeForAnchor(text: string): string {
  return text
    .toLowerCase()
    .replace(/<[^>]*>/g, '')
    .replace(/[*_`~#>![\]()|\\]/g, '')
    // A list bullet or ordered marker left at the start would make the source
    // line fail to match the list node's plain text ("- 粗体与代码" vs
    // "粗体与代码"). Whitespace is not collapsed yet on purpose: with `\s+`
    // intact, `^[-+*]\s` is exactly a bullet marker.
    .replace(/^[-+*]\s+/, '')
    .replace(/\s+/g, '');
}

/**
 * Shortest needle worth searching for. Two characters, not six: a Chinese
 * heading can be two characters long ("正文"), and the monotone cursor already
 * stops a short needle from matching an earlier block - which is the failure a
 * higher floor would guard against. Single characters are still skipped.
 */
const MIN_NEEDLE = 2;
/**
 * Length of the prefix used to find a block's first line. Short enough that a
 * soft-wrapped paragraph still fits on one source line, long enough that a
 * generic opener ("这个", "the ") cannot match the wrong block.
 */
const CORE_NEEDLE = 24;
/**
 * How far past the previous match to search. Generous on purpose: one long
 * code fence or table must not starve every block that follows it.
 */
const SEARCH_WINDOW = 400;

/**
 * 1-based source line of each block's text, in document order. Unmatched blocks
 * get an interpolated line (never null): the caller always has a target.
 *
 * `texts` MUST be exactly one entry per top-level node the caller will index
 * into (empty paragraphs included). A skipped node would shift every later
 * index by one, which is the one failure mode this mapping must not have; the
 * caller decides what a blank node searches for, and an empty string is skipped
 * with interpolation.
 */
export function mapBlocksToSourceLines(body: string, texts: string[], blockTypes?: string[]): number[] {
  const rawLines = body.split('\n');
  const lines = rawLines.map(normalizeForAnchor);
  // First line: the block's opening words. Second line onward: the whole block,
  // which pins the START when the opening words also occur inside a neighbour
  // (a table cell repeating a paragraph's first phrase, say).
  const needles = texts.map(text => normalizeForAnchor(text));
  const matched: Array<number | null> = new Array(texts.length).fill(null);
  let cursor = 0;

  for (let index = 0; index < texts.length; index += 1) {
    const fully = needles[index];
    if (fully.length < MIN_NEEDLE) continue;
    const opening = fully.slice(0, CORE_NEEDLE);
    const limit = Math.min(lines.length, cursor + SEARCH_WINDOW);

    // Pass 1: one source line - or a few consecutive ones, for a paragraph the
    // source wraps - holds the block's opening words.
    let hit = -1;
    let prefix = -1;
    for (let line = cursor; line < limit; line += 1) {
      const candidate = lines[line];
      if (candidate.length === 0) continue;
      if (candidate.includes(opening)) {
        hit = line;
        break;
      }
      if (candidate.length >= 3 && opening.startsWith(candidate)) {
        if (prefix === -1) prefix = line;
        const joined = candidate + (lines[line + 1] ?? '') + (lines[line + 2] ?? '');
        if (joined.includes(opening.slice(0, 12))) {
          hit = line;
          break;
        }
      }
    }
    if (hit === -1) hit = prefix;

    // Pass 2: the opening words also appear inside a neighbouring block's source
    // (a table cell repeating a paragraph's first phrase, say). The block is the
    // one whose source spans the WHOLE text, so look for that run. At least
    // five characters: a 2-char needle could match a delimiter line ("---",
    // "```") and claim the wrong block.
    if (hit === -1 && fully.length >= MIN_NEEDLE * 2 + 1) {
      hit = findSpanStart(lines, rawLines, fully, cursor, limit);
    }

    // Pass 3: the block's text contains the line verbatim. This is how an HTML
    // block whose tags dominate its opening words gets found.
    if (hit === -1 && fully.length >= MIN_NEEDLE * 2) {
      for (let line = cursor; line < limit; line += 1) {
        const raw = rawLines[line].trim();
        if (raw.length >= MIN_NEEDLE && texts[index].includes(raw)) {
          hit = line;
          break;
        }
      }
    }

    if (hit !== -1) {
      // Two nodes can share one source line: an inline code span that contains
      // `<th>` can be parsed as two blocks, and both legitimately map to that
      // line. Keeping `cursor` at the match (rather than past it) is what lets
      // the second one find it too; otherwise it would be told to search the
      // rest of the document and claim some later block's line.
      matched[index] = hit;
      cursor = hit;
    }
  }

  const result = interpolate(matched, lines.length);
  if (blockTypes) {
    for (let index = 0; index < result.length; index += 1) {
      if (blockTypes[index] !== 'mermaid' && blockTypes[index] !== 'plantuml') continue;
      // 图块文本是围栏内代码，搜索会落到首行代码；图块锚点应在围栏起始行。
      for (let probe = result[index]; probe >= Math.max(0, result[index] - 8); probe -= 1) {
        if (/^\s*(?:>\s*)*(```|~~~)/.test(rawLines[probe] ?? '')) {
          result[index] = probe;
          break;
        }
      }
    }
  }
  return result;
}

/**
 * Start line of the window in which `fully` appears as a contiguous run of
 * source text. Returns -1 when the text cannot be found that way.
 */
function findSpanStart(
  lines: string[],
  rawLines: string[],
  fully: string,
  from: number,
  limit: number
): number {
  for (let line = from; line < limit; line += 1) {
    if (rawLines[line].trim().length === 0) continue;
    let joined = '';
    let end = line;
    while (end < Math.min(lines.length, limit) && joined.length < fully.length + 40) {
      joined += lines[end];
      if (joined.includes(fully)) {
        // Walk back to the first line that still belongs to the block: the
        // match may have started mid-run for a wrapped paragraph.
        return line;
      }
      end += 1;
    }
  }
  return -1;
}

/** 0-based here; the caller adds 1 when handing a line to VS Code. */
function interpolate(matched: Array<number | null>, lineCount: number): number[] {
  const result = matched.slice() as number[];
  if (lineCount === 0) return result.map(() => 0);
  const first = matched.findIndex(line => line !== null);
  if (first === -1) return result.map(() => 0);

  for (let index = 0; index < first; index += 1) {
    result[index] = Math.max(0, (matched[first] as number) - (first - index));
  }

  let previousIndex = first;
  let previousLine = matched[first] as number;
  for (let index = first + 1; index < matched.length; index += 1) {
    if (matched[index] === null) continue;
    const line = matched[index] as number;
    const span = index - previousIndex;
    for (let gap = 1; gap < span; gap += 1) {
      result[previousIndex + gap] = previousLine + Math.round(((line - previousLine) * gap) / span);
    }
    previousIndex = index;
    previousLine = line;
  }

  for (let index = previousIndex + 1; index < matched.length; index += 1) {
    result[index] = Math.min(lineCount - 1, previousLine + (index - previousIndex));
  }
  return result;
}