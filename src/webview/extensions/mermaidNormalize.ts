/** Normalize Mermaid fences into the `mermaid` node however they arrive (typing, paste, IME). */
import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import { isPlantumlLanguage } from './plantuml';

/**
 * Fences we treat as Mermaid. `flowchart` is accepted because people write it,
 * and re-serializing keeps the user's own tag. `flow` and `sequence` are NOT
 * included: those are separate engines (flowchart.js / js-sequence-diagrams)
 * with incompatible syntax, so feeding them to mermaid would produce a confusing
 * error instead of a diagram.
 */
export const MERMAID_LANGUAGES = ['mermaid', 'flowchart'];

export function isMermaidLanguage(language: unknown): boolean {
  return MERMAID_LANGUAGES.includes(String(language ?? '').trim().toLowerCase());
}

export const MermaidNormalize = Extension.create({
  name: 'mermaidNormalize',

  addProseMirrorPlugins() {
    const mermaidType = () => this.editor.state.schema.nodes.mermaid;
    const plantumlType = () => this.editor.state.schema.nodes.plantuml;

    return [
      new Plugin({
        appendTransaction: (transactions, _oldState, newState) => {
          if (!transactions.some(transaction => transaction.docChanged)) return null;
          const mermaidNode = mermaidType();
          const plantumlNode = plantumlType();

          let tr = null;
          const replacements: Array<{ from: number; to: number; node: PMNode }> = [];
          newState.doc.forEach((node, pos) => {
            if (node.type.name !== 'codeBlock') return;
            const language = String(node.attrs.language ?? '').trim().toLowerCase();
            const target = isMermaidLanguage(language)
              ? mermaidNode
              : isPlantumlLanguage(language)
                ? plantumlNode
                : undefined;
            if (!target) return;
            replacements.push({
              from: pos,
              to: pos + node.nodeSize,
              node: target.create({ language }, node.content),
            });
          });
          if (replacements.length === 0) return null;

          // Apply from the end so earlier positions stay valid.
          tr = newState.tr;
          for (const replacement of replacements.reverse()) {
            tr.replaceWith(replacement.from, replacement.to, replacement.node);
          }
          return tr;
        },
      }),
    ];
  },
});
