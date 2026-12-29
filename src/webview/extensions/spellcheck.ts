/**
 * Built-in English spelling check. Misspellings are renderer-only decorations
 * (never written to Markdown); only Latin-script words are checked; the
 * dictionary is loaded on demand from a generated per-first-letter JSON.
 */

import { Extension } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

/**
 * 词典按需加载：动态 import 拆成独立 chunk，只有开启拼写检查时才拉取与解析。
 * 默认关（见 DEFAULT_SPELL_STATE），大多数会话不加载。
 */
let wordsByLetter: Record<string, string[]> | null = null;
let dictPromise: Promise<void> | null = null;

/** 词典是否已就位。未就位时一律不标红（宁可漏报，不可满屏误报）。 */
export function dictionaryLoaded(): boolean {
  return wordsByLetter !== null;
}

/** Load the dictionary; returns false on failure instead of throwing. */
export async function loadDictionary(): Promise<boolean> {
  if (wordsByLetter) return true;
  dictPromise ??= import('../../../resources/spell/words.min.json').then(module => {
    wordsByLetter = module.default as unknown as Record<string, string[]>;
  });
  try {
    await dictPromise;
    DICT.clear();
    dictBuilt = false;
    return true;
  } catch {
    dictPromise = null;
    return false;
  }
}

/** Inject a dictionary directly (tests); null simulates the chunk not arriving. */
export function installDictionary(map: Record<string, string[]> | null): void {
  wordsByLetter = map;
  dictPromise = null;
  DICT.clear();
  dictBuilt = false;
}

/**
 * Words the dictionary wrongly contains and must always flag.
 * Only genuine dictionary entries belong here; unknown words are flagged by the
 * normal lookup anyway.
 */
const ALWAYS_BAD = new Set(['wich', 'helo', 'si']);

/** Word shape: letters with interior apostrophes for contractions. */
const WORD_RE = /[A-Za-z]+(?:['’][A-Za-z]+)*/g;

/** 常见误拼 → 正确词；suggest 先查这里。 */
const COMMON_CORRECTIONS: Record<string, string> = {
  teh: 'the', adn: 'and', nad: 'and', hte: 'the', recieve: 'receive',
  recived: 'received', seperate: 'separate', separet: 'separate', beleive: 'believe',
  thier: 'their', tehre: 'there', freind: 'friend', frinds: 'friends',
  wich: 'which', hwich: 'which', untill: 'until', occured: 'occurred',
  becuase: 'because', becouse: 'because', definately: 'definitely',
  comming: 'coming', beginnig: 'beginning', goverment: 'government',
  wrold: 'world', worl: 'world', helo: 'hello', hllo: 'hello',
  wnat: 'want', waht: 'what', fot: 'for', fro: 'for', jsut: 'just',
  langauge: 'language', lenght: 'length', wierd: 'weird',
  belive: 'believe', belivev: 'believe',
  comign: 'coming', writting: 'writing',
  similiar: 'similar', befor: 'before', freindly: 'friendly',
};

/** Match a token that is clearly NOT prose: bare numbers, urls, mixed, all-caps runs. */
function isCodeLike(token: string): boolean {
  if (/^[0-9]/.test(token)) return true;
  if (/[@#_$^%&*+=<>:;,./\\|()[\]{}]/.test(token)) return true;
  if (/^[A-Z]{2,}$/.test(token) && token.length > 1) return true; // ALL-CAPS run/abbrev
  return false;
}

/** Per-first-letter Sets built lazily; `extra` is the user's own word list. */
const DICT: Map<string, Set<string>> = new Map();
let dictBuilt = false;
let extraWords: Set<string> = new Set();

/** Replace the user word list and rebuild the lookup. */
export function setUserWords(words: Iterable<string>): void {
  extraWords = new Set([...words].map(w => w.trim().toLowerCase()).filter(Boolean));
  DICT.clear();
  dictBuilt = false;
}

function ensureDict(): void {
  if (dictBuilt) return;
  // 词典未加载（默认关闭、还没人点开）时只装用户词表：查不到任何内置词，
  // 于是 `misspelled()` 一律返回 false —— 宁可不标，也不把整篇英文标成红。
  for (const [letter, list] of Object.entries(wordsByLetter ?? {})) {
    DICT.set(letter, new Set<string>(list));
  }
  for (const word of extraWords) {
    const key = word[0];
    if (!key) continue;
    (DICT.get(key) ?? DICT.set(key, new Set()).get(key)!).add(word);
  }
  dictBuilt = true;
}

function inDict(word: string): boolean {
  ensureDict();
  const lower = word.toLowerCase();
  /** 下界是 2：词典里有 is / of / it / we / to / in 这类两字母词，必须能被查中。 */
  if (lower.length >= 2) {
    const set = DICT.get(lower[0]);
    if (set?.has(lower)) return true;
  }
  return false;
}

/**
 * camelCase / PascalCase / acronym compounds: check each part (JavaScript is
 * not a dictionary word, but java and script are).
 */
function inDictAsCamelCase(word: string): boolean {
  if (!/[a-z][A-Z]/.test(word)) return false;
  const parts = word.split(/(?=[A-Z])/).filter(Boolean);
  if (parts.length < 2) return false;
  return parts.every(part => {
    if (part.length < 2) return true; // single-letter prefix (iPhone)
    if (/^[A-Z]+$/.test(part)) return true; // acronym run (SQL, OS, QL)
    return inDict(part);
  });
}

/**
 * A possessive/contraction check: `don't`, `o'clock`, `children's`. Strip the
 * trailing `'s` / `'` and look the stem up.
 */
function inDictWithContraction(word: string): boolean {
  const m = word.match(/^([a-z]+)['’]([a-z]*)$/i);
  if (!m) return false;
  const stem = m[1].toLowerCase();
  if (inDict(stem)) return true;
  // o'clock — the stem "o" is a single letter; allow the classic pair.
  if (stem === 'o' && m[2].toLowerCase() === 'clock') return true;
  return false;
}

export function misspelled(word: string): boolean {
  if (word.length < 2) return false;
  if (ALWAYS_BAD.has(word.toLowerCase())) return true;
  if (isCodeLike(word)) return false;
  if (inDict(word) || inDictWithContraction(word) || inDictAsCamelCase(word)) return false;
  return true;
}

/** Suggestion candidates limited to words whose first letter matches. */
function editDistanceCandidates(lower: string, knownCorrect?: string): string[] {
  const heads = new Set<string>([lower[0], lower[1], lower[2]].filter(Boolean));

  const edits: string[] = [];
  const seen = new Set<string>();
  const push = (e: string): void => {
    if (e === lower) return;
    if (seen.has(e)) return;
    seen.add(e);
    edits.push(e);
  };

  // deletion + transposition：从后往前，先保词首
  for (let i = lower.length - 1; i >= 0; i--) push(lower.slice(0, i) + lower.slice(i + 1));
  for (let i = 0; i < lower.length - 1; i++) {
    push(lower.slice(0, i) + lower[i + 1] + lower[i] + lower.slice(i + 2));
  }
  // insertion：从后往前插（保词首）
  for (let i = lower.length; i >= 0; i--) {
    for (const ch of 'abcdefghijklmnopqrstuvwxyz') push(lower.slice(0, i) + ch + lower.slice(i));
  }
  // substitution：从后往前换（保词首）
  for (let i = lower.length - 1; i >= 0; i--) {
    const before = lower.slice(0, i);
    const after = lower.slice(i + 1);
    for (const ch of 'abcdefghijklmnopqrstuvwxyz') push(before + ch + after);
  }

  // knownCorrect 提到最前（常见词表命中的正确词）
  const out: string[] = [];
  const seenOut = new Set<string>();
  const emit = (w: string): void => {
    if (seenOut.has(w)) return;
    seenOut.add(w);
    out.push(w);
  };
  if (knownCorrect) emit(knownCorrect);
  for (const e of edits) {
    // 用首字母集合收敛搜索；knownCorrect 已经在最前，不必重复
    if (heads.has(e[0])) emit(e);
  }
  return out;
}

/** Generate suggestions for a misspelled word, closest first. */
export function suggest(word: string, max = 5): string[] {
  ensureDict();
  const lower = word.toLowerCase();

  // 常见误拼直接给正确词（排第一），日常高频词靠编辑距离常常排不对。
  const direct = COMMON_CORRECTIONS[lower];
  if (direct && inDict(direct)) {
    const rest = editDistanceCandidates(lower, direct);
    return [direct, ...rest.filter(w => w !== direct && inDict(w))].slice(0, max);
  }

  return editDistanceCandidates(lower).filter(w => inDict(w)).slice(0, max);
}

export interface SpellState {
  /** Words the user explicitly asked to ignore. Persisted in the webview. */
  ignored: Record<string, true>;
  /**
   * Words the user forced to be flagged even though the dictionary knows them
   * (setting `mdman.spell.flag`). For jargon that must never ship.
   */
  flagged?: Record<string, true>;
  /**
   * 总开关，默认关；关着时词典 chunk 不会被拉取。
   * 旧状态没有这个字段时 `undefined` 归一成 `false`。
   */
  enabled?: boolean;
}

export const DEFAULT_SPELL_STATE: SpellState = { ignored: {}, enabled: false };

/** 总开关是否开着。未设置视为关——与默认关一致。 */
export function spellEnabled(state: SpellState): boolean {
  return state.enabled === true;
}

const spellKey = new PluginKey<DecorationSet>('mle-spellcheck');

/**
 * The check plugin: recompute decorations whenever the doc changes.
 * Runs only on textblocks, skips headings? No - headings carry prose too.
 */
export function spellcheckPlugin(getState: () => SpellState): Plugin {
  return new Plugin({
    key: spellKey,
    state: {
      init() {
        return DecorationSet.empty;
      },
      apply(tr, old) {
        if (!tr.docChanged && !tr.getMeta('mleSpellRefresh')) return old.map(tr.mapping, tr.doc);
        const decorations: ReturnType<typeof Decoration.inline>[] = [];
        const spell = getState();
        // 总开关关掉时直接返回空集：标红、右键建议、Ctrl+. 一律没有。留着旧的
        // decoration 会让「关了还标红」——用户会以为按钮坏了。
        if (!spellEnabled(spell)) return DecorationSet.empty;
        // 词典还没加载（chunk 在路上，或加载失败）：什么都不标，等 refresh 重算。
        // 这一条必须挡在 ensureDict 之前 —— 否则会先建一个「只有用户词表」的空壳
        // 词典并缓存下来，之后真正加载完成也不会重建。见 ensureDict 的注释。
        if (!wordsByLetter) return DecorationSet.empty;
        ensureDict();
        const ignored = spell.ignored;
        const flagged = spell.flagged ?? {};

        tr.doc.descendants((node, pos) => {
          if (!node.isTextblock) return true;
          if (node.type.name === 'codeBlock') return true;

          // 逐子节点取文本而不是 textContent 一次性拼：内联原子节点（图、数学、
          // hard break）占一个文档位置却占零字符，拼接后位置会整体错位。
          // 每个文本节点内部位置单调，`from + m.index` 才是正确的绝对位置。
          const segments: Array<{ text: string; from: number }> = [];
          node.forEach((child, offset) => {
            if (child.isText) segments.push({ text: child.text ?? '', from: pos + 1 + offset });
          });

          for (const { text, from } of segments) {
            if (!text) continue;
            WORD_RE.lastIndex = 0;
            let m: RegExpExecArray | null;
            while ((m = WORD_RE.exec(text)) !== null) {
              const token = m[0];
              const lower = token.toLowerCase();
              if (token.length === 1) continue;
              if (ignored[lower]) continue;
              // 用户强制标记的词优先于词典判断——那是「我们要它必错」的意思。
              if (!flagged[lower] && !misspelled(token)) continue;
              const fromPos = from + m.index;
              const toPos = fromPos + token.length;
              decorations.push(Decoration.inline(fromPos, toPos, { class: 'mle-spell' }));
            }
          }
          return true;
        });
        return DecorationSet.create(tr.doc, decorations);
      },
    },
    props: {
      decorations(state) {
        return this.getState(state);
      },
    },
  });
}

/** TipTap extension wrapper so it composes with buildExtensions(). */
export const Spellcheck = Extension.create<{ getState: () => SpellState }>({
  name: 'spellcheck',
  addOptions() {
    return { getState: () => DEFAULT_SPELL_STATE };
  },
  addProseMirrorPlugins() {
    return [spellcheckPlugin(this.options.getState)];
  },
});

/** Look up the misspelled word (and its suggestions) at a document position. */
/** Find the spell-check plugin's decoration set. */
function spellDecorations(editor: Editor): DecorationSet | null {
  const state = editor.state;
  for (const plugin of state.plugins) {
    // TipTap renames plugin keys with a `$` suffix; PM's own typing calls the
    // field `key` but plugins registered through TipTap carry a string here.
    const key = (plugin as unknown as { key?: unknown }).key;
    if (typeof key === 'string' && key.startsWith('mle-spellcheck')) {
      const ds = plugin.getState(state);
      // ESM can load this module twice (bundled into roundtripHarness AND imported
      // directly), so `instanceof DecorationSet` fails across realms. Duck-type.
      if (ds && typeof ds.find === 'function') return ds as DecorationSet;
    }
  }
  return null;
}

export function misspellingAt(editor: Editor, pos: number): { word: string; from: number; to: number; suggestions: string[] } | null {
  const decorations = spellDecorations(editor);
  if (!decorations) return null;

  for (const dec of decorations.find(pos, pos)) {
    // PM 把 Decoration.inline 的第三参（attrs）存在 dec.type.attrs，而非 dec.attrs。
    const type = (dec as unknown as { type?: { attrs?: { class?: string } } }).type;
    if (!type?.attrs?.class || type.attrs.class !== 'mle-spell') continue;
    const from = dec.from;
    const to = dec.to;
    const word = editor.state.doc.textBetween(from, to, '', '');
    if (word) return { word, from, to, suggestions: suggest(word) };
  }
  return null;
}

/** Replace the word at [from, to) with `replacement`, as a normal editing step. */
export function replaceMisspelling(editor: Editor, from: number, to: number, replacement: string): void {
  const tr = editor.state.tr.insertText(replacement, from, to);
  editor.view.dispatch(tr);
  editor.commands.focus();
}

/** Mark a word as ignored; caller owns applying the shared map. */
export function dispatchSpellRefresh(editor: Editor): void {
  const tr = editor.state.tr.setMeta('mleSpellRefresh', true);
  editor.view.dispatch(tr);
}