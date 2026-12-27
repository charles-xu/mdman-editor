/**
 * Figure/table numbering for Word export.
 *  - Figures: Mermaid images and standalone image lines get `图 N [标题]` below.
 *  - Tables: `表 N [标题]` is placed above the table.
 *  - `[figures]` / `[tables]` markers become 图目录 / 表目录 lists.
 *  - `{{图:标题}}` / `{{表:标题}}` references resolve to `图 N` / `表 N`.
 * Numbering and captions follow the same rules as the editor.
 */
const FENCE = /^ {0,3}(```+|~~~+)/;
const TABLE_DELIM = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const LIST_MARKER = /^\s*\[(figures|tables)\]\s*$/i;
const CAPTION_LINE = /^[ \t]{0,3}(图|表)[ \t]*[:：][ \t]*(.*)$/;
const IMAGE_LINE = /^[ \t]*!\[([^\]]*)\]\(([^)]+)\)[ \t]*$/;
const REF_LINE = /\{\{\s*(图|表)\s*[:：]\s*([^{}]+?)\s*\}\}/g;

function splitCells(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
}

function captionAfter(lines, from, kindChar) {
  let i = from;
  while (i < lines.length && lines[i].trim() === '') i += 1;
  if (i >= lines.length) return null;
  const match = CAPTION_LINE.exec(lines[i]);
  if (!match || match[1] !== kindChar) return null;
  return { caption: match[2].trim(), lineIndex: i };
}

function captionBefore(lines, from, kindChar) {
  let i = from - 1;
  while (i >= 0 && lines[i].trim() === '') i -= 1;
  if (i < 0) return null;
  const match = CAPTION_LINE.exec(lines[i]);
  if (!match || match[1] !== kindChar) return null;
  return { caption: match[2].trim(), lineIndex: i };
}

/** Extract figures/tables in document order, with their captions when present. */
export function extractFigureEntries(markdown) {
  const lines = markdown.split(/\r?\n/);
  const entries = [];
  let figures = 0;
  let tables = 0;
  let i = 0;
  while (i < lines.length) {
    const fence = FENCE.exec(lines[i]);
    if (fence) {
      const marker = fence[1][0];
      const length = fence[1].length;
      const lang = lines[i].slice(fence[0].length).trim().toLowerCase();
      const start = i;
      const body = [];
      i += 1;
      while (i < lines.length) {
        const trimmed = lines[i].trim();
        if (trimmed.startsWith(marker.repeat(length)) && trimmed.replace(new RegExp(`^${marker === '`' ? '`' : '~'}+`), '').trim() === '') break;
        if (lang === 'mermaid' && body.length === 0 && trimmed.length > 0) body.push(trimmed);
        i += 1;
      }
      if (lang === 'mermaid') {
        figures += 1;
        const cap = captionAfter(lines, i + 1, '图');
        entries.push({
          kind: 'figure',
          sourceKind: 'mermaid',
          index: figures,
          line: start,
          detail: (cap?.caption || body[0] || 'mermaid').slice(0, 48),
          ...(cap?.caption ? { caption: cap.caption } : {}),
        });
      }
      i += 1;
      continue;
    }
    const image = IMAGE_LINE.exec(lines[i]);
    if (image) {
      figures += 1;
      const cap = captionAfter(lines, i + 1, '图');
      entries.push({
        kind: 'figure',
        sourceKind: 'image',
        index: figures,
        line: i,
        detail: (cap?.caption || image[1].trim() || '图片').slice(0, 48),
        ...(cap?.caption ? { caption: cap.caption } : {}),
      });
      i += 1;
      continue;
    }
    if (lines[i].includes('|') && i + 1 < lines.length && TABLE_DELIM.test(lines[i + 1])) {
      const header = splitCells(lines[i]).filter(Boolean);
      tables += 1;
      const cap = captionBefore(lines, i, '表');
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim().length > 0) i += 1;
      entries.push({
        kind: 'table',
        index: tables,
        line: i,
        detail: (cap?.caption || header.join(' / ')).slice(0, 48),
        ...(cap?.caption ? { caption: cap.caption } : {}),
      });
      continue;
    }
    i += 1;
  }
  return entries;
}

function inFenceTracker() {
  let fenceChar = '';
  let fenceLen = 0;
  return (line) => {
    const trimmed = line.trim();
    if (!fenceChar) {
      const open = FENCE.exec(line);
      if (open) {
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        return true;
      }
      return false;
    }
    if (trimmed.startsWith(fenceChar.repeat(fenceLen)) && trimmed.replace(new RegExp(`^${fenceChar === '`' ? '`' : '~'}+`), '').trim() === '') {
      fenceChar = '';
      fenceLen = 0;
      return true;
    }
    return true;
  };
}

function listMarkdown(kind, entries) {
  const title = kind === 'figures' ? '图目录' : '表目录';
  const items = entries.filter(entry => entry.kind === (kind === 'figures' ? 'figure' : 'table'));
  const lines = items.length
    ? items.map(entry => `- ${kind === 'figures' ? '图' : '表'} ${entry.index} · ${entry.detail}`)
    : [kind === 'figures' ? '（暂无图）' : '（暂无表）'];
  return `**${title}**\n\n${lines.join('\n')}\n`;
}

export function replaceFigureListMarkers(markdown, entries) {
  const lines = markdown.split(/\r?\n/);
  const out = [];
  const inFence = inFenceTracker();
  for (const line of lines) {
    if (inFence(line)) {
      out.push(line);
      continue;
    }
    const marker = LIST_MARKER.exec(line);
    if (marker) {
      const kind = marker[1].toLowerCase();
      out.push('', ...listMarkdown(kind, entries).split('\n'), '');
    } else {
      out.push(line);
    }
  }
  return out.join('\n');
}

function stripCaptionLines(markdown) {
  const lines = markdown.split(/\r?\n/);
  const out = [];
  const inFence = inFenceTracker();
  for (const line of lines) {
    if (!inFence(line) && CAPTION_LINE.test(line)) continue;
    out.push(line);
  }
  return out.join('\n');
}

function injectCaptions(markdown, entries) {
  const figures = entries.filter(entry => entry.kind === 'figure');
  const tables = entries.filter(entry => entry.kind === 'table');
  const lines = markdown.split(/\r?\n/);
  const out = [];
  const inFence = inFenceTracker();
  let figureIndex = 0;
  let tableIndex = 0;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (inFence(line)) {
      out.push(line);
      i += 1;
      continue;
    }
    if (IMAGE_LINE.test(line)) {
      const entry = figures[figureIndex];
      figureIndex += 1;
      out.push(line, '');
      const label = `图 ${figureIndex}${entry?.caption ? ` ${entry.caption}` : ''}`;
      out.push(label, '');
      i += 1;
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_DELIM.test(lines[i + 1])) {
      const entry = tables[tableIndex];
      tableIndex += 1;
      out.push(`表 ${tableIndex}${entry?.caption ? ` ${entry.caption}` : ''}`, '');
      while (i < lines.length && lines[i].includes('|') && lines[i].trim().length > 0) {
        out.push(lines[i]);
        i += 1;
      }
      continue;
    }
    out.push(line);
    i += 1;
  }
  return out.join('\n');
}

function resolveReferences(markdown, entries) {
  const byKey = new Map();
  for (const entry of entries) {
    if (!entry.caption) continue;
    const kind = entry.kind === 'table' ? '表' : '图';
    byKey.set(`${kind}:${entry.caption}`, `${kind} ${entry.index}`);
  }
  return markdown.replace(REF_LINE, (whole, kindChar, rawTitle) => {
    const title = rawTitle.trim();
    return byKey.get(`${kindChar}:${title}`) ?? whole;
  });
}

export function applyFigureNumbering(markdown, sourceMarkdown, options = {}) {
  let entries = extractFigureEntries(sourceMarkdown);
  if (options.skipMermaidFigures) {
    entries = entries.filter(entry => !(entry.kind === 'figure' && entry.sourceKind === 'mermaid'));
  }
  const stripped = stripCaptionLines(markdown);
  const withLists = replaceFigureListMarkers(stripped, entries);
  const withCaptions = injectCaptions(withLists, entries);
  return resolveReferences(withCaptions, entries);
}
