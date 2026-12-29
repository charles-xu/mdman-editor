/**
 * Tab / Shift+Tab 与 Enter 的源码面板键位处理（mermaid 源码区与块公式 textarea 共用）。
 *
 * 源码面板里 Tab 默认会把焦点移走（到「完成」按钮或离开 textarea），所以自行处理：
 * 缩进用空格（宽度取源码其他行已有的最小缩进，测不出时用 2），Enter 换行并继承
 * 当前行缩进。缩进宽度的计算集中在 `indentWidthFor`，Tab 与 Shift+Tab 共用。
 */

/** Width to indent with when the source cannot say. The width mermaid's own examples use. */
export const DEFAULT_INDENT_SIZE = 2;

/** The widest indent we will believe the source is using. */
const MAX_INDENT_SIZE = 8;

/**
 * How many spaces one indent level is HERE: the width this source already uses,
 * else DEFAULT_INDENT_SIZE. The smallest run of leading spaces on lines other
 * than the one being edited is the unit (a diagram's first line is flush left).
 */
export function indentWidthFor(text: string, from: number, to: number): number {
  return detectIndentWidth(text, lineStartAt(text, from), lineEndAt(text, to, from)) ?? DEFAULT_INDENT_SIZE;
}

/** The smallest indent the other lines show, or null when they do not show one. */
function detectIndentWidth(text: string, skipStart: number, skipEnd: number): number | null {
  let smallest = Number.POSITIVE_INFINITY;
  let cursor = 0;
  for (const line of text.split('\n')) {
    const start = cursor;
    cursor += line.length + 1;
    if (start >= skipStart && start <= skipEnd) continue;
    const leading = /^[ \t]+/.exec(line);
    if (!leading) continue;
    if (leading[0].includes('\t')) return null;
    if (leading[0].length === line.length) continue;
    if (leading[0].length < smallest) smallest = leading[0].length;
  }
  // Every run counted has at least one space, so a finite `smallest` is >= 1.
  if (!Number.isFinite(smallest) || smallest > MAX_INDENT_SIZE) return null;
  return smallest;
}

/**
 * What one Enter at `offset` should insert: a newline plus the indentation of
 * the line the caret is on.
 */
export function newlineIndentAt(text: string, offset: number): string {
  const clamped = Math.max(0, Math.min(text.length, offset));
  const lineStart = lineStartAt(text, clamped);
  const indent = /^[ \t]*/.exec(text.slice(lineStart))?.[0] ?? '';
  return `\n${indent}`;
}

/** A patch replacing `[from, to)` with `insert`, caret placed after it. */
export function insertTextAt(text: string, from: number, to: number, insert: string): LinePatch {
  return {
    text: text.slice(0, from) + insert + text.slice(to),
    replacement: insert,
    sliceFrom: from,
    sliceTo: to,
    from: from + insert.length,
    to: from + insert.length,
  };
}

/** The indent string for one level from indentWidthFor's width. */
function indentUnit(size: number): string {
  if (!Number.isFinite(size) || size < 1) return ' '.repeat(DEFAULT_INDENT_SIZE);
  return ' '.repeat(Math.min(MAX_INDENT_SIZE, Math.floor(size)));
}

export interface LinePatch {
  /** The whole text after patching. */
  text: string;
  /** The text that replaces `sliceFrom…sliceTo`. */
  replacement: string;
  /** Start of the patched span, as an offset into the ORIGINAL text. */
  sliceFrom: number;
  /** End of the patched span, as an offset into the ORIGINAL text. */
  sliceTo: number;
  /** Where the selection start moves to (offset into `text`). */
  from: number;
  /** Where the selection end moves to (offset into `text`). */
  to: number;
}

/** Offset of the first character of the line containing `offset`. */
function lineStartAt(text: string, offset: number): number {
  return text.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
}

/** Offset just past the last character of the line containing `offset`. */
function lineEndAt(text: string, offset: number, from: number): number {
  if (offset > from && text[offset - 1] === '\n') return offset - 1;
  const index = text.indexOf('\n', offset);
  return index === -1 ? text.length : index;
}

/** Indent every non-empty line the range touches by one level (width spaces). */
export function indentLines(
  text: string,
  from: number,
  to: number,
  width: number
): LinePatch {
  const unit = indentUnit(width);
  const start = lineStartAt(text, from);
  const end = lineEndAt(text, to, from);
  const slice = text.slice(start, end);
  const caretOnly = from === to;
  const patched = slice
    .split('\n')
    .map(line => (line.length === 0 && !caretOnly ? line : unit + line))
    .join('\n');
  return {
    text: text.slice(0, start) + patched + text.slice(end),
    replacement: patched,
    sliceFrom: start,
    sliceTo: end,
    // The line holding the selection start always gained exactly one unit, so
    // the start shifts by that much; the end shifts by however many lines
    // gained one - which is `patched.length - slice.length`.
    from: from + unit.length,
    to: to + (patched.length - slice.length),
  };
}

/** Remove one level (a tab or up to width leading spaces) from non-empty lines in range. */
export function outdentLines(
  text: string,
  from: number,
  to: number,
  width: number
): LinePatch {
  // Through `indentUnit` so the width is clamped exactly the way `indentLines`
  // clamps it: a NaN or a 0 must not reach the regex below, where it would eat
  // the whole line (or nothing) instead of one level.
  const unit = indentUnit(width);
  const start = lineStartAt(text, from);
  const end = lineEndAt(text, to, from);
  const slice = text.slice(start, end);

  let removedInFirstLine = 0;
  let removedTotal = 0;
  const patched = slice
    .split('\n')
    .map((line, index) => {
      const stripped = stripOneLevel(line, unit.length);
      if (index === 0) removedInFirstLine = stripped.removed;
      removedTotal += stripped.removed;
      return stripped.line;
    })
    .join('\n');

  return {
    text: text.slice(0, start) + patched + text.slice(end),
    replacement: patched,
    sliceFrom: start,
    sliceTo: end,
    from: Math.max(start, from - removedInFirstLine),
    // The end can only move back as far as the slice's own start; a selection
    // that sat entirely inside the removed indentation collapses there rather
    // than going negative.
    to: Math.max(start, to - removedTotal),
  };
}

/** Drop one indent level from a line. */
function stripOneLevel(line: string, width: number): { line: string; removed: number } {
  if (line.length === 0) return { line, removed: 0 };
  if (line.startsWith('\t')) return { line: line.slice(1), removed: 1 };
  const spaces = new RegExp(`^ {1,${width}}`).exec(line);
  if (spaces) return { line: line.slice(spaces[0].length), removed: spaces[0].length };
  return { line, removed: 0 };
}

/** Apply a patch to a textarea/input while keeping the browser's undo stack. */
export function applyPatchToField(
  field: HTMLTextAreaElement | HTMLInputElement,
  patch: LinePatch
): boolean {
  field.setSelectionRange(patch.sliceFrom, patch.sliceTo);
  let inserted = false;
  try {
    inserted = document.execCommand('insertText', false, patch.replacement);
  } catch {
    inserted = false;
  }
  if (inserted && field.value === patch.text) {
    field.setSelectionRange(patch.from, patch.to);
    return true;
  }
  field.value = patch.text;
  field.setSelectionRange(patch.from, patch.to);
  return false;
}
