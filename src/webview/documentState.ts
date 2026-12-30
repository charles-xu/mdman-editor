/** Document text/front-matter state and block -> source-line anchors. */
import type { Editor } from '@tiptap/core';
import { joinFrontMatter, linesAboveBody, splitFrontMatter } from './frontmatter';
import { applyExternalContent } from './externalContent';
import { applyExternalUpdate } from './externalUpdate';
import { mapBlocksToSourceLines, blockSearchText } from './sourceAnchor';

export interface DocumentStateOptions {
  getEditor: () => Editor;
  host: HTMLElement;
  toast: (message: string) => void;
}

export interface DocumentState {
  getFrontMatter(): string | null;
  setFrontMatter(value: string | null): void;
  getBodyPrefix(): string;
  setBodyPrefix(value: string): void;
  invalidateContent(): void;
  setAnchorBasis(content: string): void;
  applyContent(content: string, external?: boolean): void;
  sourceAnchors(): number[] | null;
  topVisibleSourceLine(): number | undefined;
  topVisibleFileLine(): number | undefined;
  serialize(): string;
}

export function createDocumentState(options: DocumentStateOptions): DocumentState {
  let frontMatter: string | null = null;
  let bodyPrefix = '';
  let lastKnownContent: string | null = null;
  let basisBody: string | null = null;
  let anchorCache: { doc: unknown; lines: number[] } | null = null;

  const setAnchorBasis = (content: string): void => {
    const { body } = splitFrontMatter(content);
    if (body === basisBody) return;
    basisBody = body;
    anchorCache = null;
  };

  const sourceAnchors = (): number[] | null => {
    const editor = options.getEditor();
    if (!editor) return null;
    const doc = editor.state.doc;
    if (anchorCache && anchorCache.doc === doc) return anchorCache.lines;
    // Use the file's bytes, not our own serialization: line numbers are file lines.
    let body = basisBody;
    if (body === null) {
      try {
        body = editor.getMarkdown();
      } catch {
        return null;
      }
    }
    const texts: string[] = [];
    const types: string[] = [];
    doc.forEach(node => {
      texts.push(blockSearchText(node));
      types.push(node.type.name);
    });
    const lines = mapBlocksToSourceLines(body, texts, types).map(line => line + 1);
    anchorCache = { doc, lines };
    return lines;
  };

  const topVisibleSourceLine = (): number | undefined => {
    const editor = options.getEditor();
    if (!editor) return undefined;
    const lines = sourceAnchors();
    if (!lines || lines.length === 0) return undefined;
    const hostRect = options.host.getBoundingClientRect();
    if (hostRect.height <= 0) return undefined;
    const contentRect = (editor.view.dom as HTMLElement).getBoundingClientRect();
    const probeTop = Math.max(hostRect.top + 1, contentRect.top + 1);
    const probeLeft = contentRect.width > 0
      ? contentRect.left + contentRect.width / 2
      : hostRect.left + Math.min(hostRect.width, 820) / 2;
    const pos = editor.view.posAtCoords({ left: probeLeft, top: probeTop })?.pos;
    if (pos === undefined) return undefined;
    const { doc } = editor.state;
    const $pos = doc.resolve(pos);
    let blockIndex = $pos.index(0);
    if ($pos.depth === 0 && doc.childCount > 0) {
      blockIndex = Math.min(blockIndex, doc.childCount - 1);
    }
    const line = lines[blockIndex];
    if (!(line > 0)) return undefined;
    const blockPos = $pos.depth >= 1 ? $pos.before(1) : pos;
    const dom = editor.view.nodeDOM(blockPos) as HTMLElement | null;
    if (!dom || dom.nodeType !== Node.ELEMENT_NODE) return line;
    const rect = dom.getBoundingClientRect();
    const next = lines[blockIndex + 1];
    if (next === undefined || next <= line || rect.height <= 0) return line;
    const fraction = Math.min(1, Math.max(0, (probeTop - rect.top) / rect.height));
    return line + fraction * (next - line);
  };

  return {
    getFrontMatter: () => frontMatter,
    setFrontMatter: value => { frontMatter = value; },
    getBodyPrefix: () => bodyPrefix,
    setBodyPrefix: value => { bodyPrefix = value; },
    invalidateContent: () => { lastKnownContent = null; },
    setAnchorBasis,
    applyContent(content, external = false) {
      anchorCache = null;
      const split = splitFrontMatter(content);
      basisBody = split.body;
      if (content === lastKnownContent) return;
      lastKnownContent = content;
      frontMatter = split.frontMatter;
      bodyPrefix = split.bodyPrefix;
      if (external) {
        const update = applyExternalUpdate(options.getEditor(), split.body);
        if (update.changed && update.changedCount > 0) {
          options.toast(`外部更新：已更新 ${update.changedCount} 块`);
        }
      } else {
        applyExternalContent(options.getEditor(), split.body);
      }
    },
    sourceAnchors,
    topVisibleSourceLine,
    topVisibleFileLine() {
      const bodyLine = topVisibleSourceLine();
      return bodyLine === undefined
        ? undefined
        : Math.round(bodyLine + linesAboveBody(frontMatter, bodyPrefix));
    },
    serialize() {
      return joinFrontMatter(frontMatter, options.getEditor().getMarkdown(), bodyPrefix);
    },
  };
}
