/**
 * YAML front matter is kept OUTSIDE the ProseMirror document.
 *
 * A rich-text schema has no place for it, and letting the serializer invent one
 * is exactly how naive editors destroy metadata. So we split it off before
 * parsing and re-attach the original bytes on serialization: untouched front
 * matter stays byte-identical.
 */

export interface SplitDocument {
  /** Original text of the front matter block including both delimiters, or null. */
  frontMatter: string | null;
  body: string;
  /** The blank-line run that followed the closing delimiter, kept verbatim. */
  bodyPrefix: string;
}

const OPEN = /^(---|~~~)[ \t]*\r?\n/;

function leadingBlankRun(body: string): string {
  const match = /^[ \t]*(?:\r?\n[ \t]*)+/.exec(body);
  return match ? match[0] : '';
}

export function splitFrontMatter(markdown: string): SplitDocument {
  const open = OPEN.exec(markdown);
  if (!open) return { frontMatter: null, body: markdown, bodyPrefix: '' };

  const marker = open[1];
  let cursor = open[0].length;
  while (cursor < markdown.length) {
    const lineEnd = markdown.indexOf('\n', cursor);
    const line = lineEnd === -1 ? markdown.slice(cursor) : markdown.slice(cursor, lineEnd);
    const trimmed = line.replace(/\r$/, '');
    if (trimmed === marker || trimmed === '...') {
      const end = lineEnd === -1 ? markdown.length : lineEnd + 1;
      const rest = markdown.slice(end);
      const bodyPrefix = leadingBlankRun(rest);
      return { frontMatter: markdown.slice(0, end), body: rest.slice(bodyPrefix.length), bodyPrefix };
    }
    cursor = lineEnd === -1 ? markdown.length : lineEnd + 1;
  }
  // Unterminated block: treat the whole document as body, never swallow it.
  return { frontMatter: null, body: markdown, bodyPrefix: '' };
}

export function joinFrontMatter(frontMatter: string | null, body: string, bodyPrefix = ''): string {
  if (frontMatter === null) return body;
  // The delimiter block is re-emitted byte-for-byte. The blank-line run that
  // followed it is restored from the source rather than from the serializer,
  // because a rich-text schema has no notion of "how many blank lines came
  // after the front matter" and would otherwise churn it on every save.
  return `${frontMatter}${bodyPrefix}${body}`;
}

/**
 * How many lines sit ABOVE the body: the front matter block plus the blank run
 * that follows it. Zero when there is no front matter.
 *
 * The renderer owns this number because it is the only side that splits the
 * document, and it is the ONLY place the two conventions meet: the block -> line
 * map it builds is body-relative, while the source pane and the outline tree
 * only ever speak FILE lines. Convert once, on the way out and on the way in -
 * getting it wrong shifts the outline by N on exactly the documents that have
 * front matter, which is most specs.
 */
export function linesAboveBody(frontMatter: string | null, bodyPrefix: string): number {
  if (frontMatter === null) return 0;
  return `${frontMatter}${bodyPrefix}`.split('\n').length - 1;
}
