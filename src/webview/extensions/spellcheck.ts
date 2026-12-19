/**
 * Built-in English spelling check.
 *
 * The rich webview is a custom editor: VS Code's own spell squiggle (and that
 * of Code Spell Checker etc.) never render inside it, and ProseMirror ships with
 * `spellcheck:false` (see editor.ts). So misspellings must be detected here,
 * in the renderer, and drawn as an inline decoration.
 *
 * Design constraints, and the choices they force:
 *
 * 1. Never write to the Markdown. The wrong word is marked with a ProseMirror
 *    DECORATION (renderer-only, invisible to serialisation), so `typo` never
 *    becomes `**typo**` or anything else on save. This also keeps undos clean.
 * 2. Only Latin-script words are checked. CJK text has no word boundaries and a
 *    "word" dictionary cannot exist; the user asked for English-only. Numbers,
 *    URLs, email addresses, and capitalized runs (names like "OAuth", "ACME",
 *    "PostgreSQL") are skipped so the checker does not nag on a spec.
 * 3. The dictionary is the sindresorhus word-list (MIT) rebuilt by
 *    `scripts/build-spell.mjs` into a compact per-first-letter JSON. It covers
 *    inflections (running, knives, important) so no suffix stripping is needed.
 * 4. "Add to dictionary" is remembered in the webview's own state (`vscode.getState` /
 *    `setState`), which persists per-extension per-workspace without touching the md.
 */

import { Extension } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

/**
 * 词典是**按需加载**的，不在启动路径上。
 *
 * 曾经它是 `import wordsByLetter from '.../words.min.json'` —— 3.3MB 的 JSON
 * 作为对象字面量编进主 bundle。实测（2026-11-29，headless Chrome，真实产物）：
 *   - 词典这一步的解析约占整份 bundle 解析时间的 300ms；
 *   - 同样的内容以**字符串**给出再 JSON.parse，只要 59ms；
 *   - 而 webview 每次切标签都会重建（retainContextWhenHidden:false），这 300ms
 *     用户**每次切回来都付一遍**，即使拼写检查根本没开。
 * 所以现在改成动态 import：esbuild 把它拆成独立 chunk，只有真的开启拼写检查
 * 时才拉取与解析。默认关（见 DEFAULT_SPELL_STATE），绝大多数会话根本不加载它。
 */
let wordsByLetter: Record<string, string[]> | null = null;
let dictPromise: Promise<void> | null = null;

/** 词典是否已就位。未就位时一律不标红（宁可漏报，不可满屏误报）。 */
export function dictionaryLoaded(): boolean {
  return wordsByLetter !== null;
}

/**
 * 拉取并装载词典。返回是否可用。
 *
 * 失败（chunk 拉不到、被 CSP 拦）时返回 false 而不是抛：拼写检查是锦上添花，
 * 它坏掉不该连累编辑器。失败后复位 `dictPromise`，下次开启还能再试。
 */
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

/**
 * 直接注入一份词典（测试用，避免依赖 chunk 加载）。
 *
 * 传 `null` = 模拟「chunk 还没到」：标红必须全部消失，而且**不能**留下一个
 * 建好的空壳词典（那样之后真正加载完成也不会重建）。见 spellcheckPlugin 的守卫。
 */
export function installDictionary(map: Record<string, string[]> | null): void {
  wordsByLetter = map;
  dictPromise = null;
  DICT.clear();
  dictBuilt = false;
}

/**
 * Words the dictionary wrongly contains and must always flag.
 *
 * Kept deliberately short. It used to list 26 entries, but 23 of them
 * (`teh`, `untill`, `seperate`, …) do not exist in the word list at all - once
 * the length cap was removed they are flagged by the normal dictionary lookup,
 * so listing them here was dead code. Only genuine dictionary entries belong.
 */
const ALWAYS_BAD = new Set(['wich', 'helo', 'si']);

/**
 * Word shape: letters, with interior apostrophes for contractions.
 *
 * Two deliberate choices, both from measured false positives:
 *  - NO hyphen in the class. With `-` included, `well-known` was a single token
 *    and every hyphenated compound (read-only, end-to-end, up-to-date…) was
 *    flagged, because the dictionary holds no hyphenated forms. Splitting on the
 *    hyphen checks `well` and `known` separately, which is what the writer means.
 *  - The class holds BOTH apostrophes: ASCII `'` and typographic `’`. Smart
 *    quotes are what you get when pasting from Word, and `don’t` must not be
 *    two fragments `don` + `t`.
 */
const WORD_RE = /[A-Za-z]+(?:['’][A-Za-z]+)*/g;

/**
 * 常见误拼 → 正确词。suggest 先查这里：这些词日常高频出现，编辑距离排序
 * 常常把正确词挤到第二（wrold→woold 排到 world 前、teh 里 the 被挤出前5），
 * 用户按 Ctrl+. 得到的却是错的。命中直接让正确词排第一。
 */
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

/**
 * Per-first-letter Sets, built lazily on first use (matters for tests).
 *
 * `extra` is the user's own word list (setting `mdman.spell.words`). It is
 * merged into the same lookup so a project-specific term (PostgreSQL, OAuth,
 * kubectl) is a first-class dictionary entry: no per-word "ignore" clicking, and
 * suggestions can also propose it.
 */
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
  // 下界是 2，不是 3：词典里有 is / of / it / we / to / in 这类两字母词，曾经
  // 这里的 >= 3 让它们即使被加进词典也永远查不到，于是日常英文里每 6 个词就有
  // 一个标红。两字母词必须能被查中。
  if (lower.length >= 2) {
    const set = DICT.get(lower[0]);
    if (set?.has(lower)) return true;
  }
  return false;
}

/**
 * camelCase / PascalCase / acronym compounds: check each part.
 *
 * `JavaScript` is not a dictionary word, but `java` and `script` both are - and
 * the same holds for GitHub, TypeScript, PowerShell and most library names in a
 * technical document. Splitting is what the writer means; flagging the whole
 * identifier is noise.
 *
 * Three rules, each earned by a measured case:
 *  - An ALL-CAPS run (length ≥ 2) is an acronym and passes untouched: `SQL`,
 *    `OS`, `QL`. A word list has no business judging those.
 *  - A single letter passes: the `i` in `iPhone`, the `O` in `OAuth`.
 *  - Everything else must be a dictionary word.
 *
 * This covers JavaScript, TypeScript, GitHub, GitLab, PowerShell, MySQL, macOS,
 * GraphQL, iPhone. It does NOT cover names whose stem is itself a name -
 * PostgreSQL (`postgre`), WiFi (`wi`/`fi`), Kubernetes, OAuth (`auth`) - and no
 * heuristic can, because there is nothing to look up. Those belong in
 * `mdman.spell.words`, which is what that setting is for.
 *
 * Only runs when an interior capital exists, so ordinary words are unaffected.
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

/**
 * Suggestion candidates limited to the words whose FIRST LETTER matches one of
 * the first three letters of the query. `knownCorrect` is exempt (it is already
 * known good and must not be filtered out).
 */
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
   * 总开关。**默认关**：2026-11-29 用户要求「把拼写默认关了」。关着时词典
   * chunk 根本不会被拉取，启动路径少 3.3MB。
   *
   * 老版本没有这个字段（那时拼写恒开）。读旧状态时 `undefined` 会被
   * `readSpellState` 归一成 `false`，见那里的注释 —— 升级后默认关是**用户的
   * 新要求**，不是「旧状态丢失」。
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
/**
 * Find the spell-check plugin's decoration set. TipTap renames plugin keys by
 * appending `$` (e.g. `mle-spellcheck` becomes `mle-spellcheck$`), so match by
 * prefix rather than exact equality.
 */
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

/**
 * Mark a word as ignored. The caller owns `apply` (mutate the shared ignored map
 * and persist), so this helper only needs the mutation itself; then it forces a
 * *doc-unchanged* transaction with the refresh meta so the plugin recomputes its
 * decoration set without touching the Markdown.
 */
export function dispatchSpellRefresh(editor: Editor): void {
  const tr = editor.state.tr.setMeta('mleSpellRefresh', true);
  editor.view.dispatch(tr);
}