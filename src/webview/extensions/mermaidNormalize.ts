/**
 * Normalize Mermaid fences into the `mermaid` node, however they arrive.
 *
 * There were two paths and only one of them worked:
 *
 *   - opening a file: markdown is parsed, `Mermaid.parseMarkdown` claims the
 *     fence, you get a `mermaid` node with a live preview;
 *   - TYPING ```` ```mermaid ```` + Enter: TipTap's CodeBlock input rule fires
 *     first and creates a `codeBlock` with `language: "mermaid"`. That is just a
 *     highlighted code box - no preview logic runs at all. This is exactly the
 *     "转成了输入框但不渲染" report; mermaid itself was never the problem (the
 *     user's own diagram renders to a 43 KB SVG in the real webview).
 *
 * Rather than racing the CodeBlock rule, normalize afterwards: any top-level
 * `codeBlock` whose language is a Mermaid dialect becomes a `mermaid` node with
 * the same content. That covers typing, pasting, IME commits and programmatic
 * inserts with one rule instead of three.
 */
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
