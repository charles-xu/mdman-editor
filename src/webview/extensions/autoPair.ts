/**
 * Auto-pair brackets and quotes.
 *
 * Input-level only: the paired characters are real document text, so they go
 * through ordinary ProseMirror transactions and undo like typing. The pair set
 * is deliberately limited to brackets and quotes; pairing Markdown syntax
 * characters (`*`, `` ` ``, `~`) would fight the Markdown input rules that turn
 * `**bold**` / `` `code` `` into marks as you type.
 *
 * Behaviours:
 *   - typing an opener with an empty selection inserts `open + close` and puts
 *     the caret between them;
 *   - typing a pair character with a non-empty selection wraps the selection
 *     and keeps it selected inside the pair (same textblock only);
 *   - typing a closing character when the next character is that same closer
 *     skips over it instead of inserting a second one;
 *   - Backspace between an empty pair deletes both characters;
 *   - a backslash before the character (escaped) suppresses pairing, and `'`
 *     after a word character is treated as an apostrophe (`don't`), not a pair.
 *
 * Full-width Chinese brackets and quotes pair with their full-width closers as
 * well. Chinese IMEs often insert the closer themselves; when the character
 * right after the caret is already that closer, the handler leaves the text
 * alone instead of adding a second one.
 */
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';

export interface AutoPairOptions {
  /** Read on every keystroke so `mdman.autoPair` changes apply live. */
  enabled: () => boolean;
}

const OPEN_TO_CLOSE: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '"': '"',
  "'": "'",
  '（': '）',
  '【': '】',
  '《': '》',
  '「': '」',
  '『': '』',
  '〈': '〉',
  '〔': '〕',
  '［': '］',
  '｛': '｝',
  '“': '”',
  '‘': '’',
};

const CLOSERS = new Set([
  ')', ']', '}', '"', "'",
  '）', '】', '》', '」', '』', '〉', '〕', '］', '｝', '”', '’',
]);

const FULL_WIDTH_OPENERS = new Set([
  '（', '【', '《', '「', '『', '〈', '〔', '［', '｛', '“', '‘',
]);

const FULL_WIDTH_CLOSERS = new Set([
  '）', '】', '》', '」', '』', '〉', '〕', '］', '｝', '”', '’',
]);

export const autoPairKey = new PluginKey('autoPair');

/** Character immediately before `pos` in the same textblock, or ''. */
function charBefore(state: EditorState, pos: number): string {
  const $pos = state.doc.resolve(pos);
  if (pos <= $pos.start()) return '';
  return state.doc.textBetween(pos - 1, pos);
}

/** Character immediately after `pos` in the same textblock, or ''. */
function charAfter(state: EditorState, pos: number): string {
  const $pos = state.doc.resolve(pos);
  if (pos >= $pos.end()) return '';
  return state.doc.textBetween(pos, pos + 1);
}

function handleTextInput(
  view: { state: EditorState; composing: boolean; dispatch: (tr: EditorState['tr']) => void },
  from: number,
  to: number,
  text: string,
  enabled: boolean
): boolean {
  if (!enabled || view.composing || text.length !== 1) return false;
  const state = view.state;
  const before = charBefore(state, from);

  // Typing a closer that already sits right after the caret: step over it.
  // Quotes are both opener and closer, so this also makes `"a"` end up as
  // `"a"` instead of `"a""`.
  if (from === to && CLOSERS.has(text) && charAfter(state, to) === text) {
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, to + 1)));
    return true;
  }

  const close = OPEN_TO_CLOSE[text];
  if (close === undefined) return false;
  // Escaped character: `\(` should stay literal.
  if (before === '\\') return false;
  // The closer is already sitting right after the caret (an IME may have
  // inserted the pair itself): insert only the opener, do not double it.
  if (from === to && charAfter(state, to) === close) return false;
  // `](` starts a Markdown link/image destination; inserting the closing `)`
  // here would leave a stray `)` after the input rule turns `[text](url)` into
  // a link or image node.
  if (text === '(' && before === ']') return false;
  // Contraction apostrophe (`don't`), not a quote pair.
  if (text === "'" && /\w/.test(before)) return false;

  if (from !== to) {
    // Wrap only when the selection stays inside one textblock; a cross-block
    // selection falls back to the default replace behaviour.
    const $from = state.doc.resolve(from);
    const $to = state.doc.resolve(to);
    if (!$from.sameParent($to)) return false;
    const tr = state.tr;
    tr.insertText(text, from, from);
    tr.insertText(close, to + 1, to + 1);
    tr.setSelection(TextSelection.create(tr.doc, from + 1, to + 1));
    view.dispatch(tr);
    return true;
  }

  const tr = state.tr.insertText(text + close, from, to);
  tr.setSelection(TextSelection.create(tr.doc, from + 1));
  view.dispatch(tr);
  return true;
}

/**
 * Pair full-width punctuation that arrived through IME composition.
 *
 * `handleTextInput` is skipped while `view.composing` is true, and Chinese
 * IMEs commit full-width brackets/quotes as composition text, so the normal
 * input path never sees them. After composition ends, look at the character
 * just committed before the caret and add the matching closer (or step over a
 * closer that is already there). ASCII pairs stay on the input path.
 */
function pairCommittedText(
  view: { state: EditorState; dispatch: (tr: EditorState['tr']) => void },
  enabled: boolean
): void {
  if (!enabled) return;
  const { state } = view;
  const { selection } = state;
  if (!selection.empty) return;
  const pos = selection.from;
  const before = charBefore(state, pos);
  const after = charAfter(state, pos);

  if (FULL_WIDTH_CLOSERS.has(before) && after === before) {
    const tr = state.tr.delete(pos - 1, pos);
    tr.setSelection(TextSelection.create(tr.doc, pos));
    view.dispatch(tr);
    return;
  }
  if (!FULL_WIDTH_OPENERS.has(before)) return;
  const close = OPEN_TO_CLOSE[before];
  if (close === undefined || after === close) return;
  if (charBefore(state, pos - 1) === '\\') return;
  const tr = state.tr.insertText(close, pos);
  tr.setSelection(TextSelection.create(tr.doc, pos));
  view.dispatch(tr);
}

function handleKeyDown(
  view: { state: EditorState; dispatch: (tr: EditorState['tr']) => void },
  event: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
  enabled: boolean
): boolean {
  if (!enabled) return false;
  if (event.key !== 'Backspace') return false;
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  const { state } = view;
  if (!state.selection.empty) return false;
  const { from } = state.selection;
  const before = charBefore(state, from);
  const after = charAfter(state, from);
  if (!before || !after) return false;
  if (OPEN_TO_CLOSE[before] !== after) return false;
  view.dispatch(state.tr.delete(from - 1, from + 1));
  return true;
}

export const AutoPair = Extension.create<AutoPairOptions>({
  name: 'autoPair',

  addOptions() {
    return { enabled: () => true };
  },

  addProseMirrorPlugins() {
    const isEnabled = this.options.enabled;
    let compositionDoc: EditorState['doc'] | null = null;
    return [
      new Plugin({
        key: autoPairKey,
        props: {
          handleTextInput: (view, from, to, text) =>
            handleTextInput(view, from, to, text, isEnabled()),
          handleKeyDown: (view, event) => handleKeyDown(view, event, isEnabled()),
          handleDOMEvents: {
            compositionstart: view => {
              compositionDoc = view.state.doc;
              return false;
            },
            compositionend: view => {
              const startDoc = compositionDoc;
              compositionDoc = null;
              setTimeout(() => {
                try {
                  if (startDoc && view.state.doc === startDoc) return;
                  pairCommittedText(view, isEnabled());
                } catch {
                  // view was destroyed before the composition text settled
                }
              }, 0);
              return false;
            },
          },
        },
      }),
    ];
  },
});
