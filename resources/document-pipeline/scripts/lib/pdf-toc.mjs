/** Detect PDF table-of-contents pages and replace their dotted leaders with [toc]. */
const LEADER = /(?:\.{3,}|…{2,}|·{3,})\s*\d+\s*$/;

export function isTocLine(text) {
  return LEADER.test(String(text ?? '').trim());
}

export function isTocPage(lines, previousToc = false) {
  const leaderCount = lines.filter(line => isTocLine(line.text)).length;
  const heading = lines.some(line => /^(目录|目\s*录|contents)$/i.test(line.text.trim()));
  if (leaderCount >= 3) return true;
  if (heading && leaderCount >= 1) return true;
  if (previousToc && leaderCount >= 1 && leaderCount >= lines.length * 0.25) return true;
  return false;
}
