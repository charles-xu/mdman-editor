/**
 * Word / character / line counting rules shared by the renderer and the host.
 *
 * The renderer owns the live document text (what the reader sees) and counts
 * words and characters there; the host owns the TextDocument and supplies the
 * file's source line count. Formatting lives here too so the status bar text,
 * tooltip and detail popup can never disagree about what a number means.
 *
 * Counting rules (also stated in the tooltip/README):
 *   - 字数 (words): every CJK ideograph / kana / hangul syllable counts as one
 *     word; a run of Latin letters / digits counts as one word, with internal
 *     apostrophes and hyphens kept inside it (`don't`, `well-known` = 1).
 *     Punctuation, whitespace and symbols count as nothing.
 *   - 字符 (characters): every code point except line breaks (spaces count).
 *   - 行 (lines): lines of text, a trailing newline does not open an extra
 *     empty line; empty text is 0 lines.
 */
export interface TextCount {
  words: number;
  characters: number;
  lines: number;
}

/** What the renderer reports: whole-doc lines are added by the host. */
export interface DocumentCounts {
  words: number;
  characters: number;
  /** Present only while a range is selected. */
  selection?: TextCount;
}

/** Whole-document counts plus, when a range is selected, the range's counts. */
export interface CountSnapshot extends DocumentCounts {
  lines: number;
}

const CJK_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x2e80, 0x2eff], // CJK radicals, Kangxi radicals
  [0x3040, 0x30ff], // Hiragana, Katakana
  [0x3400, 0x4dbf], // CJK Unified Ideographs Extension A
  [0x4e00, 0x9fff], // CJK Unified Ideographs
  [0xac00, 0xd7af], // Hangul syllables
  [0xf900, 0xfaff], // CJK Compatibility Ideographs
  [0x20000, 0x2fa1f], // CJK Extensions B-F, Compatibility Supplement
];

function isCjk(codePoint: number): boolean {
  for (const [start, end] of CJK_RANGES) {
    if (codePoint >= start && codePoint <= end) return true;
  }
  return false;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

function isWordChar(char: string): boolean {
  return WORD_CHAR.test(char);
}

function isWordJoiner(char: string): boolean {
  return char === "'" || char === '’' || char === '-';
}

export function countWords(text: string): number {
  let words = 0;
  let inWord = false;
  for (let index = 0; index < text.length; ) {
    const codePoint = text.codePointAt(index)!;
    const char = String.fromCodePoint(codePoint);
    index += char.length;
    if (isCjk(codePoint)) {
      words += 1;
      inWord = false;
      continue;
    }
    if (isWordChar(char)) {
      if (!inWord) {
        words += 1;
        inWord = true;
      }
      continue;
    }
    if (inWord && isWordJoiner(char)) {
      // Keep the run open only when another word character follows:
      // `don't` / `well-known` stay one word, a trailing dash does not.
      const next = index < text.length ? text.codePointAt(index)! : undefined;
      if (next === undefined || isCjk(next) || !isWordChar(String.fromCodePoint(next))) {
        inWord = false;
      }
      continue;
    }
    inWord = false;
  }
  return words;
}

export function countCharacters(text: string): number {
  let count = 0;
  for (let index = 0; index < text.length; ) {
    const codePoint = text.codePointAt(index)!;
    const char = String.fromCodePoint(codePoint);
    index += char.length;
    if (char !== '\n' && char !== '\r') count += 1;
  }
  return count;
}

export function countLines(text: string): number {
  if (text.length === 0) return 0;
  const lines = text.split(/\r\n|\r|\n/);
  // A trailing newline terminates the last line instead of opening an empty
  // one: "a\n" is 1 line, "a\nb\n" is 2.
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

export function countText(text: string): TextCount {
  return {
    words: countWords(text),
    characters: countCharacters(text),
    lines: countLines(text),
  };
}

export function formatStatusBarText(snapshot: CountSnapshot): string {
  const { words, characters, lines, selection } = snapshot;
  if (selection) {
    return `选中 ${selection.words} 字 · ${selection.characters} 字符 · ${selection.lines} 行（全文 ${words} 字 · ${characters} 字符 · ${lines} 行）`;
  }
  return `字数 ${words} · 字符 ${characters} · 行 ${lines}`;
}

export function formatCountDetail(snapshot: CountSnapshot): string {
  const rows = [
    `全文：字数 ${snapshot.words} · 字符 ${snapshot.characters} · 行 ${snapshot.lines}`,
  ];
  if (snapshot.selection) {
    const selected = snapshot.selection;
    rows.push(`选中：字数 ${selected.words} · 字符 ${selected.characters} · 行 ${selected.lines}`);
  }
  rows.push('计数规则：字数按中文逐字、英文/数字按词计；字符不计换行（含空格）；行数为 Markdown 源文件行数。');
  return rows.join('\n');
}

export function formatCountTooltip(snapshot: CountSnapshot): string {
  return `${formatCountDetail(snapshot)}\n点击查看详细统计`;
}
