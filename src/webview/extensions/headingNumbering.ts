/**
 * Heading auto-numbering shown in the rich view.
 *
 * The number is a ProseMirror DECORATION, not text: it must never reach the
 * document, the undo stack or the Markdown written back to disk - the same rule
 * the spelling squiggle and search highlights follow. The decoration puts the
 * number on `data-heading-number`, CSS draws it with `::before`, and the
 * serializer never sees it.
 *
 * Which headings are numbered and what the numbers are comes from
 * `shared/headingNumbers.ts`, the same implementation the outline tree and the
 * DOCX export use. Only top-level headings count, matching the raw-Markdown
 * parser behind the outline and export (a `#` inside a quote/list is not a
 * chapter).
 */
import { Extension } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PmNode } from '@tiptap/pm/model';
import { computeNumbers, hasLeadingNumber } from '../../shared/headingNumbers';

export interface HeadingNumberingOptions {
  /** Read on every rebuild, so changing `mdman.headingNumbering` applies live. */
  enabled: () => boolean;
}

export const headingNumberingKey = new PluginKey<DecorationSet>('mle-heading-numbering');

interface TopHeading {
  level: number;
  text: string;
  from: number;
  to: number;
}

function topLevelHeadings(doc: PmNode): TopHeading[] {
  const headings: TopHeading[] = [];
  doc.forEach((node, offset) => {
    if (node.type.name !== 'heading') return;
    headings.push({
      level: Number(node.attrs.level) || 1,
      // ProseMirror's text content is already what the reader sees (escapes
      // resolved, marks flattened), so the "already numbered" check below uses
      // the visible text - same as the outline and the export.
      text: node.textContent,
      from: offset,
      to: offset + node.nodeSize,
    });
  });
  return headings;
}

/** Build the node decorations for `doc`; exported for tests. */
export function headingNumberDecorations(doc: PmNode, enabled: boolean): DecorationSet {
  if (!enabled) return DecorationSet.empty;
  const headings = topLevelHeadings(doc);
  if (headings.length === 0) return DecorationSet.empty;

  const numbers = computeNumbers(headings);
  const decorations: Decoration[] = [];
  headings.forEach((heading, index) => {
    const number = numbers[index];
    if (!number || hasLeadingNumber(heading.text)) return;
    decorations.push(
      Decoration.node(heading.from, heading.to, { 'data-heading-number': number })
    );
  });
  return decorations.length === 0 ? DecorationSet.empty : DecorationSet.create(doc, decorations);
}

export const HeadingNumbering = Extension.create<HeadingNumberingOptions>({
  name: 'headingNumbering',

  addOptions() {
    return { enabled: () => false };
  },

  addProseMirrorPlugins() {
    const isEnabled = this.options.enabled;
    return [
      new Plugin<DecorationSet>({
        key: headingNumberingKey,
        state: {
          init: (_config, state) => headingNumberDecorations(state.doc, isEnabled()),
          apply(tr, previous, _oldState, newState) {
            // Recompute on document edits AND on the settings-refresh meta
            // transaction, which exists only to rebuild decorations without
            // touching the document or the undo history.
            if (!tr.docChanged && !tr.getMeta(headingNumberingKey)) return previous;
            return headingNumberDecorations(newState.doc, isEnabled());
          },
        },
        props: {
          decorations: state => headingNumberingKey.getState(state) ?? DecorationSet.empty,
        },
      }),
    ];
  },
});

/** Rebuild the numbers after the setting changed (no document change). */
export function refreshHeadingNumbers(editor: Editor): void {
  editor.view.dispatch(editor.state.tr.setMeta(headingNumberingKey, true));
}
