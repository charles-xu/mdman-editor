/**
 * Math nodes for the live view: inline `$…$` and block `$$…$$`.
 *
 * Why not `@tiptap/extension-mathematics` directly:
 *   1. it imports KaTeX at module scope, which put ~485 KB into the entry
 *      bundle that most documents never use (see `deferredKatex.ts`);
 *   2. its NodeView renders the formula and stops there - there is no way to
 *      edit an existing formula without deleting it and retyping. Editing is
 *      implemented here.
 *
 * Two gestures, split by shape because they are shaped differently on screen:
 *
 *   - **block formula** - double-click expands a source panel UNDER the formula,
 *     exactly like a mermaid diagram: same bar, same Esc, same delete button.
 *     A display formula owns a line of its own, so a panel below it is where the
 *     eye already is;
 *   - **inline formula** - double-click opens the anchored prompt at the
 *     formula. Expanding a panel in the middle of a sentence would reflow the
 *     very line the user is reading, so the inline case keeps the popup (which
 *     carries the same 完成 / 删除 pair).
 *
 * The markdown contract (tokenizers, parse/render) is copied from the upstream
 * extension so files round-trip byte-for-byte identically.
 */
import { InputRule, Node, mergeAttributes } from '@tiptap/core';
import type { Editor, JSONContent, MarkdownToken } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import { Selection } from '@tiptap/pm/state';
import type { Transaction } from '@tiptap/pm/state';
import type { KatexOptions } from 'katex';
import { isKatexReady, listenForKatexReady, renderKatexIfReady } from './deferredKatex';
import { applyPatchToField, indentLines, indentWidthFor, insertTextAt, newlineIndentAt, outdentLines } from '../sourceIndent';
import {
  buildSourceBar,
  createSourcePanel,
  editingSourceCount,
  openSourceEditAt,
  registerSourceEditOpener,
  sourceEditEscapePlugin,
  unregisterSourceEditOpener,
  type SourceEditOpener,
  type SourcePanel,
} from './sourceEdit';

export interface MathCallbacks {
  /** Inline formula: the webview draws the anchored prompt at the formula. */
  onEditRequest?: (kind: 'inline' | 'block', latex: string, pos: number) => void;
  /** Called before a whole-formula delete, so Undo can restore the caret. */
  onBeforeDelete?: () => void;
}

export interface MathOptions {
  katexOptions?: KatexOptions;
  callbacks?: MathCallbacks;
}

/**
 * Everything that differs between the two nodes. The rest of their spec is
 * shared; keeping the difference in one place stops them from drifting (they
 * used to be two near-identical 130-line definitions).
 */
interface Variant {
  name: 'blockMath' | 'inlineMath';
  kind: 'block' | 'inline';
  tag: 'div' | 'span';
  /** `data-type` value, also used by the CSS. */
  dataType: string;
  /** Wrapper class for the KaTeX output; the block variant nests it. */
  innerClass?: string;
  /** Markdown token name. */
  tokenName: string;
  /**
   * Where a possible token begins. MUST differ per variant: both nodes are
   * `$`-delimited, and a block tokenizer that answers every `$` position splits
   * the paragraph around inline math and inserts a stray newline.
   */
  start: (src: string) => number;
  /** Match an already-positioned source chunk into `raw` + `latex`. */
  tokenize: (src: string) => { raw: string; latex: string } | undefined;
  /** Render one node back to Markdown. */
  render: (latex: string) => string;
  /** Input rule: typed source that becomes this node. */
  typed: (text: string) => { index: number; text: string; data: { latex: string } } | null;
}

const INLINE_TOKEN = /^\$([^$]+)\$(?!\$)/;
const BLOCK_TOKEN = /^\$\$([^$]+)\$\$/;

/**
 * The typed forms of `$…$`, rejecting any `$` that belongs to a longer run.
 *
 * A lookbehind (`(?<!\$)`) would crash old WebKit, and a consuming group like
 * `(^|[^$])` would be replaced along with the formula, so the preceding `$` is
 * rejected in code instead - the same reason upstream does it this way.
 *
 * The previous regex (`/\$(?!\$)([^$\n]+?)\$(?!\$)/g`) got this wrong in the one
 * case that matters: typing `$$a=b$$` fires on the fourth keystroke, where the
 * opening `$` is the SECOND character of the `$$`. The user gets an inline
 * formula with a stray `$` on either side - which is also what made block
 * formulas impossible to type, since the inline rule ate the input before the
 * block rule could see it.
 */
function findInlineMathTyped(
  text: string
): { index: number; text: string; data: { latex: string } } | null {
  const pattern = /\$([^$\n]+?)\$/g;
  let match = pattern.exec(text);
  while (match !== null) {
    const before = match.index === 0 ? '' : text[match.index - 1];
    const after = text[match.index + match[0].length] ?? '';
    if (before !== '$' && after !== '$') {
      return { index: match.index, text: match[0], data: { latex: match[1] } };
    }
    pattern.lastIndex = match.index + 1;
    match = pattern.exec(text);
  }
  return null;
}

/**
 * The typed forms of a block formula:
 *
 *   - `$$…$$` completed on one line, anywhere in the paragraph (the mid-line
 *     case splits the paragraph, exactly as re-opening the file would);
 *   - `$$` + Enter on a line of its own - the common block-math gesture.
 *
 * Both used to be unreachable. The block rule demanded FIVE dollar signs
 * (`/^\$\$\$([^$]+)\$\$\$$/`, inherited from upstream) and was anchored to the
 * start of the paragraph, so neither gesture matched; and `$$…$$` was consumed
 * by the inline rule first anyway.
 */
function findBlockMathTyped(
  text: string
): { index: number; text: string; data: { latex: string } } | null {
  // `$$` + Enter. Anchored on both ends: the paragraph must be exactly `$$`, so
  // `abc$$` + Enter stays ordinary text.
  const empty = /^\$\$[\n]$/.exec(text);
  if (empty) return { index: 0, text: empty[0], data: { latex: '' } };

  const pattern = /\$\$([^$]+?)\$\$/g;
  let match = pattern.exec(text);
  while (match !== null) {
    const before = match.index === 0 ? '' : text[match.index - 1];
    const after = match.index + match[0].length >= text.length ? '' : text[match.index + match[0].length];
    if (before !== '$' && after !== '$') {
      return { index: match.index, text: match[0], data: { latex: match[1].trim() } };
    }
    pattern.lastIndex = match.index + 1;
    match = pattern.exec(text);
  }
  return null;
}

const BLOCK: Variant = {
  name: 'blockMath',
  kind: 'block',
  tag: 'div',
  dataType: 'block-math',
  innerClass: 'block-math-inner',
  tokenName: 'blockMath',
  start: src => src.indexOf('$$'),
  tokenize: src => {
    const match = src.match(BLOCK_TOKEN);
    return match ? { raw: match[0], latex: match[1].trim() } : undefined;
  },
  render: latex => `$$\n${latex}\n$$`,
  typed: findBlockMathTyped,
};

const INLINE: Variant = {
  name: 'inlineMath',
  kind: 'inline',
  tag: 'span',
  dataType: 'inline-math',
  tokenName: 'inlineMath',
  start: src => src.indexOf('$'),
  tokenize: src => {
    const match = src.match(INLINE_TOKEN);
    return match ? { raw: match[0], latex: match[1].trim() } : undefined;
  },
  render: latex => `$${latex}$`,
  typed: findInlineMathTyped,
};

/**
 * Replace `from…to` with a block formula and park the caret just after it.
 *
 * `tr.replaceWith` alone leaves a NodeSelection on the new node, and the very
 * next keystroke is then taken as "replace the selected node" - typing
 * `$$a=b$$` and carrying on with `xy` silently deleted the formula and left
 * `xy`. The caret belongs after the formula, which is where the user's
 * attention already is.
 */
function replaceWithCaretAfter(tr: Transaction, from: number, to: number, node: PmNode): void {
  tr.replaceWith(from, to, node);
  // `to` mapped with assoc=1 is the position immediately after what was just
  // inserted, for both shapes the replacement can take (the whole paragraph, or
  // a span that split one in two).
  const after = tr.mapping.map(to, 1);
  // A block formula cannot hold the caret, so it needs a textblock after it. At
  // the end of the document there is none yet: the trailing-node plugin appends
  // one a moment later, but the selection has to be legal NOW, or we fall back
  // to the NodeSelection this function exists to avoid.
  if (after >= tr.doc.content.size) {
    tr.insert(tr.doc.content.size, tr.doc.type.schema.nodes.paragraph.create());
  }
  tr.setSelection(Selection.near(tr.doc.resolve(after), 1));
}

/** Test seam: how many formulas are showing their source panel right now. */
export function editingMathCount(): number {
  return editingSourceCount('math');
}

/** 工具栏「公式」按钮插入的示例公式。 */
export const EXAMPLE_BLOCK_MATH = 'y = \\sin(x)';

/**
 * 插入一个块公式；`openEdit` 为 true 时立刻展开它的源码面板。
 *
 * 工具栏按钮走这里：插入示例公式后直接进入编辑态，不用再双击一次。
 */
export function insertBlockMath(editor: Editor, latex: string, openEdit = false): boolean {
  const inserted = editor
    .chain()
    .focus()
    .insertContent({ type: 'blockMath', attrs: { latex } })
    .run();
  if (!inserted) return false;
  if (!openEdit) return true;

  // 插入块节点后选区通常是新节点上的 NodeSelection；找不到时再按范围兜底。
  const { selection, doc } = editor.state;
  let pos: number | null = null;
  const selected = doc.nodeAt(selection.from);
  if (selected?.type.name === 'blockMath') {
    pos = selection.from;
  } else {
    doc.forEach((node, offset) => {
      if (pos !== null || node.type.name !== 'blockMath') return;
      if (offset < selection.from && selection.from < offset + node.nodeSize) pos = offset;
    });
  }
  if (pos !== null) openSourceEditAt(editor.view, 'math', pos);
  return true;
}

/**
 * Delete a whole formula node.
 *
 * `tr.delete` on the node's own range removes the node and its delimiters in
 * one step, so Markdown never keeps an empty `$$ $$` behind.
 */
function deleteNodeAt(view: EditorView, getPos: () => number | undefined, name: string): void {
  const pos = getPos();
  if (typeof pos !== 'number') return;
  const node = view.state.doc.nodeAt(pos);
  if (!node || node.type.name !== name) return;
  view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize));
}

function createMathNode(variant: Variant, options: MathOptions): Node<any, any> {
  return Node.create({
    name: variant.name,
    group: variant.kind === 'block' ? 'block' : 'inline',
    inline: variant.kind === 'inline',
    atom: true,
    addOptions() {
      return options;
    },
    addAttributes() {
      return {
        latex: {
          default: '',
          parseHTML: element => element.getAttribute('data-latex'),
          renderHTML: attributes => ({ 'data-latex': attributes.latex }),
        },
      };
    },
    parseHTML() {
      return [{ tag: `${variant.tag}[data-type="${variant.dataType}"]` }];
    },
    renderHTML({ HTMLAttributes }) {
      return [variant.tag, mergeAttributes(HTMLAttributes, { 'data-type': variant.dataType })];
    },
    parseMarkdown: (token: MarkdownToken) => ({
      type: variant.name,
      attrs: { latex: (token as { latex?: string }).latex },
    }),
    renderMarkdown: (node: JSONContent) => variant.render(node.attrs?.latex ?? ''),
    markdownTokenizer: {
      name: variant.tokenName,
      level: variant.kind,
      start: variant.start,
      tokenize: (src: string) => {
        const match = variant.tokenize(src);
        return match
          ? { type: variant.tokenName, raw: match.raw, latex: match.latex }
          : undefined;
      },
    },
    addInputRules() {
      return [
        new InputRule({
          find: variant.typed,
          handler: ({ state, range, match }) => {
            const latex = (match.data as { latex?: string } | undefined)?.latex;
            if (typeof latex !== 'string') return null;
            const node = this.type.create({ latex });

            const $from = state.doc.resolve(range.from);
            const parent = $from.parent;
            if (!parent.isTextblock) return null;

            // Inline formulas always replace the matched span and stay inline,
            // wherever they were typed.
            if (variant.kind === 'inline') {
              state.tr.replaceWith(range.from, range.to, node);
              return;
            }

            // A block node cannot live inside a textblock, so there are two
            // shapes to handle:
            //   - the match IS the whole paragraph (`$$a=b$$` typed on a line of
            //     its own, or `$$` + Enter) - replace the paragraph itself, which
            //     is what the Markdown parser builds for the same text;
            //   - the match sits inside a longer paragraph - replace just the
            //     span and let ProseMirror split the paragraph around it, which
            //     is again what re-opening the file does with a mid-line
            //     `$$…$$`.
            // "The whole paragraph" is measured by what sits on either side of
            // the matched range rather than by comparing text: for `$$` + Enter
            // the rule's transaction has already split the block, so the match
            // still carries the newline the doc no longer has.
            const offsetFrom = range.from - $from.start();
            const offsetTo = range.to - $from.start();
            const before = parent.textBetween(0, offsetFrom, '\n', '\n');
            const after = parent.textBetween(offsetTo, parent.content.size, '\n', '\n');
            const coversParagraph = before === '' && after === '';

            if (coversParagraph) {
              // Only a real paragraph is exchanged: inside `## $$` the formula
              // cannot stand, and dropping the heading level to make room for it
              // would be a surprise, so the text is left alone.
              if (parent.type.name !== 'paragraph') return null;
              const from = $from.before();
              const to = $from.after();
              const $outer = state.doc.resolve(from);
              if (!$outer.parent.canReplaceWith($outer.index(), $outer.index() + 1, this.type)) return null;
              replaceWithCaretAfter(state.tr, from, to, node);
              return;
            }

            replaceWithCaretAfter(state.tr, range.from, range.to, node);
          },
        }),
      ];
    },
    addNodeView() {
      const katexOptions: KatexOptions = {
        throwOnError: false,
        output: 'htmlAndMathml',
        ...this.options.katexOptions,
      };
      const callbacks = this.options.callbacks;
      return ({ node, getPos, editor }) => {
        let current = node;
        const wrapper = document.createElement(variant.tag);
        wrapper.className = 'tiptap-mathematics-render';
        if (editor.isEditable) wrapper.classList.add('tiptap-mathematics-render--editable');
        wrapper.dataset.type = variant.dataType;
        const target = variant.innerClass ? document.createElement('div') : wrapper;
        if (variant.innerClass) {
          target.className = variant.innerClass;
          wrapper.appendChild(target);
        }

        const paint = (latex: string): void => {
          wrapper.setAttribute('data-latex', latex);
          target.replaceChildren();
          try {
            renderKatexIfReady(latex, target, katexOptions);
            if (!isKatexReady()) return; // placeholder shown; repaint on ready
            wrapper.classList.remove('is-math-error');
          } catch {
            // `throwOnError: false` makes this rare, but malformed input can
            // still fail; show the source rather than an empty box.
            target.textContent = latex;
            wrapper.classList.add('is-math-error');
          }
        };
        const render = (): void => paint(current.attrs.latex);
        render();
        // KaTeX's chunk may still be loading: `renderKatexIfReady` shows the
        // source meanwhile, and this repaints the formula when it lands.
        listenForKatexReady(render);

        // ---------------------------------------------------- block: panel
        //
        // Only a display formula gets the in-place panel. An inline formula sits
        // inside a sentence, and expanding a panel there would reflow the line
        // the user is reading - so inline keeps the anchored prompt (main.ts).
        let input: HTMLTextAreaElement | null = null;
        let enterEdit: (() => void) | null = null;
        /** Hoisted out of the block-only branch: `destroy` has to unregister it. */
        let self: SourcePanel | null = null;
        let opener: SourceEditOpener | null = null;
        let sourceEl: HTMLElement | null = null;

        if (variant.kind === 'block') {
          wrapper.classList.add('is-preview');
          sourceEl = document.createElement('div');
          sourceEl.className = 'mle-math-source';

          /**
           * Live preview from the TEXTAREA's value, not from the node: the node
           * is only updated when editing ends, so a keystroke does not become an
           * undo step per character (mermaid can edit its content directly
           * because the source IS the node's content).
           */
          const preview = (): void => paint(input?.value ?? current.attrs.latex);
          const commit = (): void => {
            if (!input) return;
            const next = input.value.trim();
            if (next === current.attrs.latex) return;
            const pos = getPos();
            if (typeof pos !== 'number' || !editor.view.state.doc.nodeAt(pos)) return;
            editor.view.dispatch(
              editor.view.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, latex: next })
            );
          };
          const panel = createSourcePanel({
            root: wrapper,
            kind: 'math',
            view: editor.view,
            getPos: () => getPos() as number | undefined,
            nodeSize: () => current.nodeSize,
            onEnter: wasEditing => {
              // Only on a REAL open. Re-seeding on a repeat would overwrite
              // whatever the user has already typed into the textarea with the
              // node's (still old) LaTeX.
              if (wasEditing) return;
              if (input) input.value = current.attrs.latex;
              input?.focus();
              input?.select();
            },
            onLeave: wasEditing => {
              // `wasEditing` is the state from before the flip, so the commit
              // still runs on the way out - see `createSourcePanel`. Reading the
              // current state here would skip it and silently drop the edit.
              if (wasEditing) commit();
              render();
            },
          });
          self = panel;
          const setMode = (next: boolean): void => {
            if (next) panel.open();
            else panel.close();
          };
          enterEdit = () => setMode(true);
          opener = {
            kind: 'math',
            view: editor.view,
            getPos: () => getPos() as number | undefined,
            nodeSize: () => current.nodeSize,
            open: () => setMode(true),
          };
          registerSourceEditOpener(opener);

          input = document.createElement('textarea');
          input.className = 'mle-math-input';
          input.spellcheck = false;
          input.rows = 1;
          input.setAttribute('aria-label', '公式 LaTeX 源码');
          // Grow with the content: a one-line box for a `\frac` chain is the
          // same "you cannot see what you are editing" problem the panel exists
          // to solve.
          const autosize = (): void => {
            if (!input) return;
            input.style.height = 'auto';
            input.style.height = `${input.scrollHeight}px`;
          };
          input.addEventListener('input', () => {
            preview();
            autosize();
          });
          input.addEventListener('keydown', event => {
            // An IME is mid-composition: Enter / Tab / Esc there belong to the
            // input method (Enter confirms a Chinese candidate), so the panel
            // must keep its hands off. Without this, confirming a candidate
            // would insert a newline into the LaTeX *and* close the panel on the
            // same keystroke. Here `event.isComposing` is the whole test: this is
            // a real `textarea`, so the browser sets the flag on its own key
            // events (the mermaid panel also reads ProseMirror's flag, because
            // there the events land on a contenteditable PM is driving).
            if (event.isComposing) return;
            // Esc is handled HERE, not left to the ProseMirror plugin: focus is
            // in the textarea, so this is the element the event targets, and the
            // `stopPropagation` below (which keeps every other key out of the
            // editor) would otherwise swallow Esc before the plugin could see
            // it - the user would be left with a panel that only the button
            // closes. Mermaid does not need this because its focus is on the
            // contenteditable root, where the plugin is listening.
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setMode(false);
              return;
            }
            // Tab indents / Shift+Tab outdents, like the mermaid panel. Without
            // this the textarea's own Tab moved the focus to the next control
            // (measured: activeElement became BODY and the LaTeX was unchanged),
            // so a tab could not be typed at all. See sourceIndent.ts.
            if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
              event.preventDefault();
              event.stopPropagation();
              const field = input;
              if (!field) return;
              // Width from the formula's own OTHER lines, so a two-space formula
              // and a four-space one each keep their own width; computed once so
              // Tab and Shift+Tab cannot disagree.
              const width = indentWidthFor(field.value, field.selectionStart ?? 0, field.selectionEnd ?? 0);
              const patch = event.shiftKey
                ? outdentLines(field.value, field.selectionStart ?? 0, field.selectionEnd ?? 0, width)
                : indentLines(field.value, field.selectionStart ?? 0, field.selectionEnd ?? 0, width);
              // Consumed even when nothing changed: falling through would move
              // the focus out of the panel, which is the bug being fixed.
              if (patch.text !== field.value) {
                applyPatchToField(field, patch);
                preview();
                autosize();
              }
              return;
            }
            // Enter inserts a newline (LaTeX is multi-line), and the newline
            // carries the caret's line indentation with it (`newlineIndentAt`) -
            // 「回车换行时，继承上一行的缩进」. Handled here rather than left to
            // the field's own Enter so that the two source panels agree: mermaid
            // has to insert its newline itself (PM would split the block), and a
            // formula where Enter behaves differently would be the same gesture
            // meaning two things.
            if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
              event.preventDefault();
              event.stopPropagation();
              const field = input;
              if (!field) return;
              const start = field.selectionStart ?? 0;
              const end = field.selectionEnd ?? 0;
              const patch = insertTextAt(field.value, start, end, newlineIndentAt(field.value, start));
              applyPatchToField(field, patch);
              preview();
              autosize();
              return;
            }
            // Everything else must not reach the editor, or typing LaTeX would
            // edit the document.
            event.stopPropagation();
          });

          const { bar } = buildSourceBar({
            className: 'mle-math-bar',
            hint: '公式源码 · Esc 完成',
            onDone: () => setMode(false),
            onDelete: () => {
              callbacks?.onBeforeDelete?.();
              setMode(false);
              deleteNodeAt(editor.view, getPos, variant.name);
            },
            deleteLabel: '删除公式',
          });

          sourceEl!.append(bar, input);
          wrapper.append(sourceEl);
        }

        // ---------------------------------------------------- gestures
        //
        // Double click edits. There is deliberately NO single-click selection:
        // with 删除 available in the panel there is nothing a click-selected
        // state buys, and force-selecting on every click made the formula flash
        // its selected outline while the user was only reading.
        const onDoubleClick = (event: Event): void => {
          event.preventDefault();
          event.stopPropagation();
          const pos = getPos();
          if (typeof pos !== 'number') return;
          if (variant.kind === 'block' && enterEdit) enterEdit();
          else callbacks?.onEditRequest?.(variant.kind, current.attrs.latex, pos);
        };
        wrapper.addEventListener('dblclick', onDoubleClick);
        wrapper.title =
          variant.kind === 'block' ? '双击编辑公式' : '双击编辑行内公式';

        return {
          dom: wrapper,
          /**
           * The panel is filled by us (a textarea the user types into), and the
           * KaTeX output is repainted on every keystroke. ProseMirror's DOM
           * observer would read all of that as document edits and "repair" the
           * node by re-creating the NodeView - which would blow away the caret
           * on the first character typed.
           */
          ignoreMutation: () => true,
          // A click inside the panel is not editor input; without this the
          // selection moves out of the formula when a button is pressed.
          stopEvent: event => {
            const dom = event.target as globalThis.Node | null;
            return !!dom && !!input && (dom === input || input.parentElement?.contains(dom) === true);
          },
          update(updated: PmNode) {
            if (updated.type !== current.type) return false;
            current = updated;
            // While the panel is open the textarea is the source of truth; the
            // document still changes underneath (the commit itself, or an
            // external write), and repainting from the node would fight it.
            if (!self?.isEditing()) render();
            return true;
          },
          destroy: () => {
            wrapper.removeEventListener('dblclick', onDoubleClick);
            // A destroyed NodeView must not stay registered: Esc would then try
            // to close a panel whose `getPos()` is undefined, which reads to the
            // user as "Esc does nothing".
            self?.destroy();
            if (opener) unregisterSourceEditOpener(opener);
          },
        };
      };
    },

    /**
     * Esc = finish editing. The same plugin the mermaid node registers, so both
     * kinds of source panel share one registry and one Esc closes exactly one of
     * them. See `sourceEdit.ts` for why the listener cannot live on the NodeView.
     */
    addProseMirrorPlugins() {
      return [sourceEditEscapePlugin()];
    },
  });
}

export function createMathExtensions(options: MathOptions = {}): [Node<any, any>, Node<any, any>] {
  return [createMathNode(BLOCK, options), createMathNode(INLINE, options)];
}
