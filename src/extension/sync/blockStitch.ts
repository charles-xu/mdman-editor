/**
 * Block-level stitching: keep the original bytes for every top-level block the
 * renderer did not change, and splice in the serializer's output only for the
 * blocks that changed (plus the blank-line layout around them).
 */
import MarkdownIt from 'markdown-it';
import { isRenderEquivalent } from './astEquivalent';

const md = new MarkdownIt({ html: true, linkify: false });

/** Small LRU of parsed blocks: the previous document is often re-parsed on the next edit. */
const blockCache = new Map<string, Block[]>();
const BLOCK_CACHE_LIMIT = 4;

export interface Block {
  /** Inclusive start line, exclusive end line. */
  start: number;
  end: number;
  text: string;
}

/** Top-level blocks of a Markdown source, in document order. */
export function topLevelBlocks(source: string): Block[] {
  const cached = blockCache.get(source);
  if (cached !== undefined) {
    blockCache.delete(source);
    blockCache.set(source, cached);
    return cached;
  }
  const lines = source.split('\n');
  const tokens = md.parse(source, {});
  const blocks: Block[] = [];
  let depth = 0;
  let current: { start: number; end: number } | null = null;

  const flush = (): void => {
    if (!current) return;
    const { start, end } = current;
    blocks.push({ start, end, text: lines.slice(start, end).join('\n') });
    current = null;
  };

  for (const token of tokens) {
    const openedAt = depth;
    depth += token.nesting;

    if (token.map) {
      if (openedAt === 0 && !current) current = { start: token.map[0], end: token.map[1] };
      if (current) current.end = Math.max(current.end, token.map[1]);
    }
    if (current && depth <= 0) flush();
  }
  flush();

  // Drop degenerate zero-height blocks so pairing stays meaningful.
  const result = blocks.filter(block => block.text.trim().length > 0 || block.end > block.start);
  blockCache.set(source, result);
  if (blockCache.size > BLOCK_CACHE_LIMIT) {
    blockCache.delete(blockCache.keys().next().value as string);
  }
  return result;
}

export interface StitchResult {
  text: string;
  /** Indices of `incoming` blocks whose serialization was accepted. */
  changed: number[];
  /** True when the shapes did not pair up and the caller must write `incoming`. */
  fellBack: boolean;
}

/** How many empty paragraphs a gap of `lines` blank lines represents. */
export function blankLineLevel(lines: number): number {
  return lines <= 1 ? 0 : Math.floor((lines - 1) / 2);
}

/** Same idea for the regions above the first block and below the last one. */
export function edgeBlankLineLevel(lines: number): number {
  return Math.max(0, Math.floor(lines / 2));
}

/**
 * Rebuild `incoming` on top of `original`, keeping the original bytes of
 * unchanged blocks and taking changed blocks from the serializer.
 */
export function stitchPreservingUneditedBlocks(original: string, incoming: string): StitchResult {
  const originalBlocks = topLevelBlocks(original);
  const incomingBlocks = topLevelBlocks(incoming);

  if (originalBlocks.length !== incomingBlocks.length) {
    return { text: incoming, changed: incomingBlocks.map((_, index) => index), fellBack: true };
  }

  // A file of nothing but blank lines has no blocks to anchor a layout to, and
  // its line count cannot be compared the same way (there is no block above the
  // first region to terminate a line). Keep the bytes as they are: the
  // serializer has nothing to say about this document, and inventing a rewrite
  // would put diff noise in a file the user did not edit.
  if (originalBlocks.length === 0) {
    return { text: original, changed: [], fellBack: false };
  }

  const lines = original.split('\n');
  const incomingLines = incoming.split('\n');
  const out: string[] = [];
  const changed: number[] = [];
  // Two cursors, not one: the gap may be taken from either side, so the
  // "already consumed" position has to be tracked per document.
  let cursor = 0;
  let incomingCursor = 0;

  /** Emit the region in front of block `index` from whichever side owns it. */
  const emitGap = (index: number, levelOf: (n: number) => number): void => {
    const before = originalBlocks[index];
    const after = incomingBlocks[index];
    const originalGap = before.start - cursor;
    const incomingGap = after.start - incomingCursor;
    if (levelOf(originalGap) === levelOf(incomingGap)) {
      out.push(...lines.slice(cursor, before.start));
    } else {
      out.push(...incomingLines.slice(incomingCursor, after.start));
    }
    cursor = before.start;
    incomingCursor = after.start;
  };

  for (let index = 0; index < originalBlocks.length; index += 1) {
    const before = originalBlocks[index];
    const after = incomingBlocks[index];

    // The region above the FIRST block has no block on the upper side to
    // terminate a line, so its newlines count differently.
    emitGap(index, index === 0 ? edgeBlankLineLevel : blankLineLevel);
    cursor = before.end;
    incomingCursor = after.end;

    if (before.text === after.text || isRenderEquivalent(after.text, before.text)) {
      out.push(before.text);
      continue;
    }
    changed.push(index);
    out.push(after.text);
  }

  // Trailing region: the last block's terminating newline plus any empty
  // paragraphs after it. Always the file's bytes - and this one is a real
  // limitation, not an oversight.
  //
  // The renderer's document is the only place that knows whether a trailing
  // empty paragraph exists, and the edit message carries text, not nodes. The
  // text cannot tell the two apart: the serializer pads a trailing "\n\n" after
  // a quote or a table just as it does for an empty paragraph the user added.
  // Measured: `"> 说明：这是一个引用块\n"` comes back as `"…引用块\n\n"` with
  // nothing edited, which is byte-identical to what adding an empty paragraph
  // at the end produces. Guessing "user edit" there dirties every document
  // ending in a quote or a table; guessing "padding" only loses a trailing
  // blank line. The second failure is the smaller one, so it wins.
  out.push(...lines.slice(cursor));
  return { text: out.join('\n'), changed, fellBack: false };
}
