/** Source-line / heading reveal helpers with jump flash feedback. */
import type { Editor } from '@tiptap/core';
import { normalizeForAnchor } from './sourceAnchor';
import { linesAboveBody } from './frontmatter';
import { scrollBlockToCenter } from './scrollBlockToCenter';
import { flashTarget } from './revealFeedback';
import { setJumpFlash } from './extensions/searchHighlight';

export interface SourceNavigationOptions {
  getEditor: () => Editor;
  host: HTMLElement;
  getFrontMatter: () => string | null;
  getBodyPrefix: () => string;
  sourceAnchors: () => number[] | null;
}

export interface SourceNavigation {
  revealHeading(text: string, level: number, line?: number): void;
  revealSourceLine(fileLine: number, highlight?: boolean): void;
  flashJumpRange(range: { from: number; to: number } | null): void;
}

export function createSourceNavigation(options: SourceNavigationOptions): SourceNavigation {
  const getEditor = options.getEditor;

  let jumpFlashTimer: number | undefined;
  const flashJumpRange = (range: { from: number; to: number } | null): void => {
    if (jumpFlashTimer !== undefined) {
      window.clearTimeout(jumpFlashTimer);
      jumpFlashTimer = undefined;
    }
    const editor = getEditor();
    setJumpFlash(editor.view, range && range.to > range.from ? [range] : []);
    if (!range || range.to <= range.from) return;
    jumpFlashTimer = window.setTimeout(() => {
      jumpFlashTimer = undefined;
      const current = getEditor();
      if (current) setJumpFlash(current.view, []);
    }, 2000);
  };

  const sourceLineToSpot = (line: number): { pos: number; fraction: number } | null => {
    const editor = getEditor();
    const lines = options.sourceAnchors();
    if (!lines) return null;
    let found = -1;
    for (let index = 0; index < lines.length; index += 1) {
      if (lines[index] <= line) found = index;
      else break;
    }
    if (found < 0) return null;
    const next = lines[found + 1];
    const span = next === undefined ? 0 : next - lines[found];
    const fraction = span > 0 ? Math.min(1, Math.max(0, (line - lines[found]) / span)) : 0;
    let position: number | null = null;
    let index = 0;
    editor.state.doc.forEach((_node, offset) => {
      if (index === found) position = offset;
      index += 1;
    });
    return position === null ? null : { pos: position, fraction };
  };

  const revealSourceLine = (fileLine: number, highlight = false): void => {
    const editor = getEditor();
    const spot = sourceLineToSpot(fileLine - linesAboveBody(options.getFrontMatter(), options.getBodyPrefix()));
    if (!spot) return;
    if (highlight) flashJumpRange(null);
    const dom = editor.view.nodeDOM(spot.pos) as HTMLElement | null;
    if (!dom || dom.nodeType !== Node.ELEMENT_NODE) return;
    if (highlight) {
      scrollBlockToCenter(options.host, dom);
      flashTarget(dom);
      return;
    }
    const hostRect = options.host.getBoundingClientRect();
    const rect = dom.getBoundingClientRect();
    options.host.scrollTop += rect.top - hostRect.top + spot.fraction * rect.height;
  };

  const revealHeading = (text: string, level: number, line?: number): void => {
    const editor = getEditor();
    const wanted = normalizeForAnchor(text);
    const lines = options.sourceAnchors();
    const bodyLine = line === undefined
      ? undefined
      : line + 1 - linesAboveBody(options.getFrontMatter(), options.getBodyPrefix());
    let target = -1;
    let bestDistance = Infinity;
    let index = 0;
    editor.state.doc.forEach((node, offset) => {
      if (
        node.type.name === 'heading' &&
        Number(node.attrs.level) === level &&
        normalizeForAnchor(node.textContent) === wanted
      ) {
        const distance = bodyLine !== undefined && lines ? Math.abs((lines[index] ?? bodyLine) - bodyLine) : 0;
        if (target < 0 || distance < bestDistance) {
          target = offset;
          bestDistance = distance;
        }
      }
      index += 1;
    });
    if (target < 0) {
      if (line !== undefined) revealSourceLine(line + 1, true);
      return;
    }
    editor.chain().focus(null, { scrollIntoView: false }).setTextSelection(target + 1).run();
    flashJumpRange(null);
    const dom = editor.view.nodeDOM(target) as HTMLElement | null;
    scrollBlockToCenter(options.host, dom);
    flashTarget(dom);
  };

  return { revealHeading, revealSourceLine, flashJumpRange };
}
