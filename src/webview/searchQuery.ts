/**
 * Query compilation and match arithmetic for the in-editor search panel.
 *
 * Kept pure and DOM-free so `node --test` can pin the parts that are easy to
 * get subtly wrong: whole-word binding, zero-length matches, back-references
 * in the replacement, and the reverse-order pass that keeps offsets valid.
 * The panel itself (`searchPanel.ts`) only draws and dispatches.
 */

export interface SearchFlags {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

export const DEFAULT_FLAGS: SearchFlags = { caseSensitive: false, wholeWord: false, regex: false };

/** Escapes every regex metacharacter so a literal query matches literally. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Compile a query into a global regex, or null when it cannot be compiled. */
export function compileQuery(query: string, flags: SearchFlags): RegExp | null {
  if (query.length === 0) return null;
  const source = flags.regex ? query : escapeRegExp(query);
  const wordy = flags.regex ? true : /^[A-Za-z0-9_]+$/.test(query);
  const wrapped = flags.wholeWord && wordy ? `\\b(?:${source})\\b` : source;
  try {
    return new RegExp(wrapped, flags.caseSensitive ? 'g' : 'gi');
  } catch {
    return null;
  }
}

export interface Match {
  from: number;
  to: number;
  /** The matched text itself, so callers never re-slice to get it. */
  text: string;
  /** Capture groups, empty string for a group that did not participate. */
  groups: string[];
}

/**
 * Every match of `query` in `text`, in order.
 *
 * Zero-length matches are dropped. A query that can match the empty string
 * (`a*`, or `^` in regex mode) would otherwise produce one match per
 * character, and 替换全部 would insert the replacement between every pair of
 * characters - an edit that destroys the document and looks like a crash.
 * Dropping them keeps the counter meaningful and keeps replace-all finite.
 */
export function findMatches(text: string, query: string, flags: SearchFlags): Match[] {
  const pattern = compileQuery(query, flags);
  if (!pattern) return [];
  const out: Match[] = [];
  let match = pattern.exec(text);
  while (match !== null) {
    if (match[0].length > 0) {
      out.push({
        from: match.index,
        to: match.index + match[0].length,
        text: match[0],
        groups: match.slice(1).map(group => group ?? ''),
      });
    }
    // A zero-length match leaves lastIndex where it was, so the loop would
    // never end without advancing by hand.
    pattern.lastIndex = match[0].length === 0 ? match.index + 1 : pattern.lastIndex;
    match = pattern.exec(text);
  }
  return out;
}

/**
 * The replacement text for one match.
 *
 * `$1`…`$9` and `$&` are honoured **only in regex mode**. In literal mode the
 * query is literal, so the replacement is too: a user searching for `a` and
 * replacing it with `$&` means the two characters `$&`, not "the match". Every
 * editor draws this line and every hand-rolled one gets it wrong once.
 */
export function expandReplacement(replacement: string, match: Match, flags: SearchFlags): string {
  if (!flags.regex) return replacement;
  return replacement.replace(/\$(\d{1,2})|\$&/g, (whole, digits?: string) => {
    if (digits === undefined) return match.text;
    const group = match.groups[Number(digits) - 1];
    // A reference past the last group stays literal, which is what a user
    // typing `$9` on a one-group pattern means to see.
    return group === undefined ? whole : group;
  });
}

/** The index of the first match at or after `offset`, or -1. Wraps around. */
export function nextMatchIndex(matches: Match[], offset: number): number {
  if (matches.length === 0) return -1;
  const found = matches.findIndex(match => match.from >= offset);
  return found === -1 ? 0 : found;
}

/** The index of the last match that starts before `offset`, or -1. Wraps around. */
export function previousMatchIndex(matches: Match[], offset: number): number {
  if (matches.length === 0) return -1;
  for (let index = matches.length - 1; index >= 0; index -= 1) {
    if (matches[index].from < offset) return index;
  }
  return matches.length - 1;
}
