/** Footnotes: `[^id]` references and `[^id]: definition` blocks (marked 17 has no native support). */
import { Extension, Node, mergeAttributes } from '@tiptap/core';
import type { NodeViewRendererProps } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';

/** Definition line plus optional indented continuation lines. */
/**
 * Definition line plus optional indented continuation lines.
 *
 * The continuation group is captured as a WHOLE. Writing `(\n...)*` puts the
 * capture *inside* the loop, so only the last repetition survives in `match[3]`
 * and every multi-line note silently loses all but its final line.
 */
const DEF = /^ {0,3}\[\^([^\]\s]+)\]:([^\n]*)((?:\n[ \t]+\S[^\n]*)*)/;
const REF = /\[\^([^\]\s]+)\]/g;

export interface ParsedDefinition {
  id: string;
  body: string;
  raw: string;
}

/**
 * Parse a footnote definition. Returns null for a plain link reference
 * definition `[id]: url`, which must keep working untouched.
 */
export function parseFootnoteDefinition(raw: string): ParsedDefinition | null {
  const match = DEF.exec(raw);
  if (!match) return null;
  const first = (match[2] ?? '').trim();
  const continuation = (match[3] ?? '')
    .split('\n')
    .filter(line => line.trim().length > 0)
    .map(line => line.replace(/^[ \t]+/, ''))
    .join('\n');
  const body = [first, continuation].filter(part => part.length > 0).join('\n');
  return { id: match[1], body, raw: match[0] };
}

/** All `[^id]` occurrences in a string, with offsets. */
export function findFootnoteRefs(text: string): Array<{ id: string; from: number; to: number }> {
  const out: Array<{ id: string; from: number; to: number }> = [];
  REF.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = REF.exec(text)) !== null) {
    out.push({ id: match[1], from: match.index, to: match.index + match[0].length });
  }
  return out;
}

/**
 * id -> displayed number, by first reference order. Definitions that are never
 * referenced still get a number so they stay visible and deletable instead of
 * vanishing from the document.
 */
export function numberFootnotes(doc: PMNode): Map<string, number> {
  const numbers = new Map<string, number>();
  const referenced: string[] = [];
  const defined: string[] = [];

  const walk = (node: PMNode): void => {
    if (node.type.name === 'footnoteRef') {
      const id = String(node.attrs.id ?? '');
      if (id.length > 0 && !referenced.includes(id)) referenced.push(id);
    }
    if (node.type.name === 'footnoteDef') {
      const id = String(node.attrs.id ?? '');
      if (id.length > 0 && !defined.includes(id)) defined.push(id);
    }
    node.forEach(walk);
  };
  walk(doc);

  let next = 1;
  for (const id of referenced) numbers.set(id, next++);
  for (const id of defined) if (!numbers.has(id)) numbers.set(id, next++);
  return numbers;
}

/**
 * Serialize a definition. Continuation lines get four spaces of indent, which
 * is what every CommonMark footnote implementation expects; without it a
 * multi-line note stops being one note.
 */
export function renderDefinition(id: string, body: string): string {
  const lines = body.split('\n');
  const head = `[^${id}]: ${lines[0] ?? ''}`;
  const tail = lines.slice(1).map(line => (line.length > 0 ? `    ${line}` : '')).join('\n');
  return tail.length > 0 ? `${head}\n${tail}` : head;
}

/**
 * Text ranges inside the doc that hold a `[^id]` marker and are NOT inside a
 * code context. Exported so the "don't touch code" rule is directly testable.
 */
/** Text ranges that mean "footnote reference", including mangled forms. */
export function collectRefReplacements(
  doc: PMNode
): Array<{ id: string; from: number; to: number }> {
  const out: Array<{ id: string; from: number; to: number }> = [];
  const linkType = doc.type.schema.marks.link;

  doc.descendants((node, position) => {
    if (!node.isText) return true;
    if (node.marks.some(mark => mark.type.spec.code === true)) return false;
    const text = node.text ?? '';

    const mangled = /^\^([^\]\s]+)$/u.exec(text);
    if (mangled && linkType && node.marks.some(mark => mark.type === linkType)) {
      out.push({ id: mangled[1], from: position, to: position + node.nodeSize });
      return false;
    }

    for (const found of findFootnoteRefs(text)) {
      out.push({ id: found.id, from: position + found.from, to: position + found.to });
    }
    return false;
  });
  return out;
}

function insideCodeContext(doc: PMNode, pos: number): boolean {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.spec.code === true) return true;
  }
  return false;
}

export const FootnoteRef = Node.create({
  name: 'footnoteRef',
  group: 'inline',
  inline: true,
  atom: true,
  marks: '',

  addAttributes() {
    return {
      id: {
        default: '',
        parseHTML: element => element.getAttribute('data-fn-id') ?? '',
        renderHTML: attributes => ({ 'data-fn-id': attributes.id }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'sup[data-footnote-ref]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'sup',
      mergeAttributes(HTMLAttributes, { 'data-footnote-ref': '', class: 'mle-fn-ref' }),
      `[^${String(node?.attrs?.id ?? '')}]`,
    ];
  },

  renderMarkdown: node => `[^${String(node?.attrs?.id ?? '')}]`,

  addNodeView() {
    return (props: NodeViewRendererProps) => {
      const dom = document.createElement('sup');
      dom.className = 'mle-fn-ref';
      const number = document.createElement('span');
      dom.appendChild(number);

      const refresh = (): void => {
        const numbers = numberFootnotes(props.editor.state.doc);
        const id = String(props.node.attrs.id ?? '');
        number.textContent = numbers.has(id) ? String(numbers.get(id)) : '?';
        dom.setAttribute('title', `脚注 ${id}`);
      };
      refresh();

      return {
        dom,
        ignoreMutation: () => true,
        update: updated => {
          if (updated.type.name !== 'footnoteRef') return false;
          props.node = updated;
          refresh();
          return true;
        },
      };
    };
  },
});

export const FootnoteDef = Node.create({
  name: 'footnoteDef',
  group: 'block',
  content: 'inline*',
  marks: '',
  defining: true,

  addAttributes() {
    return {
      id: {
        default: '',
        parseHTML: element => element.getAttribute('data-fn-id') ?? '',
        renderHTML: attributes => ({ 'data-fn-id': attributes.id }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-footnote-def]', preserveWhitespace: 'full' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-footnote-def': '', class: 'mle-fn-def' }),
      ['sup', { class: 'mle-fn-number' }, 0],
    ];
  },

  // marked's link reference definition token. Claiming it is the only hook that
  // reliably sees `[^id]: …`, including when it is the document's first block.
  markdownTokenName: 'def',

  parseMarkdown: (token, helpers) => {
    if (token.type !== 'def') return [];
    const parsed = parseFootnoteDefinition(String(token.raw ?? ''));
    if (!parsed) return [];
    // marked already swallowed the body, so re-lex it to keep **bold** and `code`.
    const inlineTokens = helpers.tokenizeInline?.(parsed.body) ?? [];
    const content = inlineTokens.length > 0 ? helpers.parseInline(inlineTokens) : [];
    return helpers.createNode('footnoteDef', { id: parsed.id }, content);
  },

  renderMarkdown: (node, helpers) =>
    renderDefinition(String(node?.attrs?.id ?? ''), helpers.renderChildren(node.content || [], '')),

  addNodeView() {
    return (props: NodeViewRendererProps) => {
      const dom = document.createElement('div');
      dom.className = 'mle-fn-def';
      const number = document.createElement('sup');
      number.className = 'mle-fn-number';
      const body = document.createElement('span');
      body.className = 'mle-fn-body';
      const content = document.createElement('span');
      body.appendChild(content);
      dom.append(number, body);

      let currentNode = props.node;

      const refresh = (): void => {
        const numbers = numberFootnotes(props.editor.state.doc);
        const id = String(currentNode.attrs.id ?? '');
        number.textContent = numbers.has(id) ? String(numbers.get(id)) : '?';
        dom.setAttribute('data-fn-id', id);
      };
      refresh();

      return {
        dom,
        contentDOM: content,
        ignoreMutation: () => true,
        update: updated => {
          if (updated.type.name !== 'footnoteDef') return false;
          currentNode = updated;
          refresh();
          return true;
        },
      };
    };
  },
});

/**
 * Turns literal `[^id]` text into footnote references after the fact.
 *
 * Covers all three ways the marker can arrive: parsed from disk, typed by hand,
 * pasted. Code blocks and inline code are excluded - documenting the syntax must
 * not become syntax.
 */
export const FootnoteSyntax = Extension.create({
  name: 'footnoteSyntax',

  addProseMirrorPlugins() {
    const key = new PluginKey('mle-footnote-syntax');
    return [
      new Plugin({
        key,
        appendTransaction: (transactions, _oldState, newState) => {
          if (!transactions.some(transaction => transaction.docChanged)) return null;
          const targets = collectRefReplacements(newState.doc).filter(
            candidate => !insideCodeContext(newState.doc, candidate.from)
          );
          if (targets.length === 0) return null;

          const type = newState.schema.nodes.footnoteRef;
          if (!type) return null;

          const tr = newState.tr;
          for (const target of targets.reverse()) {
            tr.replaceRangeWith(target.from, target.to, type.create({ id: target.id }));
          }
          if (!tr.docChanged) return null;
          // Normalizing a marker the user just completed must stay undoable as
          // one step with the keystroke, and must not move the caret backwards.
          tr.setMeta('addToHistory', false);
          return tr;
        },
      }),
    ];
  },
});
