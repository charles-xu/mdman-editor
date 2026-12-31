/** Shared Markdown/string helpers for the docx pipeline scripts. */

export const NL = '\n';
export const BS = String.fromCharCode(92);

/** `new RegExp` with the escaped backslash readable in call sites. */
export const R = (pattern, flags = '') => new RegExp(pattern, flags);

/** Anchor slug matching the heading ids the document pipeline emits. */
export function slug(text) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
    .trim()
    .replace(/\s/g, '-');
}

/** GFM tables: a run of `|` rows that contains at least one `---` delimiter row. */
export function countTables(text) {
  let n = 0;
  let inRow = false;
  let sep = false;
  let fence = false;
  for (const l of text.split(/\r?\n/)) {
    if (/^```/.test(l)) {
      fence = !fence;
      if (inRow && sep) n++;
      inRow = false;
      sep = false;
      continue;
    }
    if (fence) continue;
    if (/^\s*\|/.test(l)) {
      inRow = true;
      if (/^\s*\|[\s:|-]+\|\s*$/.test(l) && l.includes('-')) sep = true;
    } else {
      if (inRow && sep) n++;
      inRow = false;
      sep = false;
    }
  }
  if (inRow && sep) n++;
  return n;
}

/** Word 有时把图片的临时缓存绝对路径写进 alt/描述；导入时不能把它当作图注或正文。 */
export function isLocalImageAlt(text) {
  const s = String(text ?? '').trim();
  if (!s) return false;
  if (/^(?:[A-Za-z]:[\\/]|\\\\|\/\/|~[\\/]|\.{1,2}[\\/]|\/(?:Users|home|tmp|var|private|mnt|Volumes)\b)/i.test(s)) return true;
  return /\b(?:AppData|INetCache|Content\.MSO|WXWork)\b/i.test(s) && /[\\/]/.test(s);
}
