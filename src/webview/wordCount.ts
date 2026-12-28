/**
 * Renderer-side word count: words and characters of what the reader sees, plus
 * the same counts for the current selection.
 *
 * Markdown syntax is not counted: the text comes from ProseMirror's document
 * model, where `**bold**` is a bold text node whose text is just `bold`. Nodes
 * that hold source rather than prose (mermaid diagrams, preserved HTML blocks,
 * `[toc]` placeholders, math atoms) are skipped so their markup is not mistaken
 * for words. Line count for the whole file is supplied by the host from the
 * TextDocument; only the selection's line count is derived here.
 */
import type { Node as PMNode } from '@tiptap/pm/model';
import type { EditorState } from '@tiptap/pm/state';
import type { DocumentCounts } from '../shared/textStats';
import { countCharacters, countLines, countWords } from '../shared/textStats';

/** Nodes whose text content is source code / markup, not prose. */
const SKIPPED_NODES = new Set(['mermaid', 'plantuml', 'preservedHtml', 'toc']);

/**
 * Reader-visible text between `from` and `to` (ProseMirror positions).
 *
 * Textblocks are separated by `\n` (the same convention as
 * `doc.textBetween(..., '\n')`), inline hard breaks become `\n`, and skipped
 * source nodes contribute nothing. Without the separators, the last word of
 * one paragraph and the first word of the next would merge into one word.
 */
export function visibleText(
  doc: PMNode,
  from: number = 0,
  to: number = doc.content.size
): string {
  const blocks: string[] = [];

  const inlineText = (block: PMNode, blockStart: number): string => {
    let text = '';
    block.forEach((child, offset) => {
      const start = blockStart + 1 + offset;
      const end = start + child.nodeSize;
      if (end <= from || start >= to) return;
      if (child.isText) {
        const value = child.text ?? '';
        const sliceStart = Math.max(from - start, 0);
        const sliceEnd = Math.min(to - start, value.length);
        if (sliceEnd > sliceStart) text += value.slice(sliceStart, sliceEnd);
      } else if (child.type.name === 'hardBreak') {
        if (start >= from && end <= to) text += '\n';
      } else if (!child.isLeaf) {
        text += inlineText(child, start);
      }
    });
    return text;
  };

  const walk = (node: PMNode, start: number): void => {
    const end = start + node.nodeSize;
    if (end <= from || start >= to) return;
    if (SKIPPED_NODES.has(node.type.name)) return;
    if (node.isTextblock) {
      blocks.push(inlineText(node, start));
      return;
    }
    if (node.isLeaf) return;
    // The doc node has no opening token: its content starts at position 0.
    let offset = start + (node.type.name === 'doc' ? 0 : 1);
    node.forEach(child => {
      walk(child, offset);
      offset += child.nodeSize;
    });
  };

  walk(doc, 0);
  return blocks.join('\n');
}

export function computeStats(state: EditorState): DocumentCounts {
  const { doc, selection } = state;
  const text = visibleText(doc);
  const stats: DocumentCounts = {
    words: countWords(text),
    characters: countCharacters(text),
  };
  if (selection.from !== selection.to) {
    // Any non-empty selection reports a range count - even when it covers only
    // skipped source (a diagram, an image), where the honest answer is zeros.
    const selected = visibleText(doc, selection.from, selection.to);
    stats.selection = {
      words: countWords(selected),
      characters: countCharacters(selected),
      lines: countLines(selected),
    };
  }
  return stats;
}
