/** Pull a 1-based source line number out of Mermaid / PlantUML error messages. */
export function errorLineFromMessage(message: string): number | null {
  const patterns = [
    /(?:parse error on|error on|error at|syntax error on)\s+line\s+(\d+)/i,
    /(?:error|syntax error)\s+line\s+(\d+)/i,
    /\bline\s+(\d+)\b/i,
    /第\s*(\d+)\s*行/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(message);
    if (!match) continue;
    const line = Number(match[1]);
    if (Number.isInteger(line) && line >= 1) return line;
  }
  return null;
}

/**
 * PlantUML reports syntax errors as an SVG error diagram rather than rejecting.
 * Extract the 1-based source line from `[From textarea (line N) ]`.
 */
export function plantumlErrorFromSvg(svg: string): { line: number | null } | null {
  const text = svg.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  if (!/(?:Syntax Error\?|cannot include|Missing expression|Empty description|Assumed diagram type)/i.test(text)) {
    return null;
  }
  const match = /\(\s*line\s+(\d+)\s*\)/i.exec(text) ?? /\bline\s+(\d+)\b/i.exec(text);
  const line = match ? Number(match[1]) : null;
  return { line: line !== null && Number.isInteger(line) && line >= 1 ? line : null };
}

