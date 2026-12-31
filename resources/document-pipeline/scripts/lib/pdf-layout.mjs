/** Turn positioned PDF text items into maintainable Markdown. */

import { cleanText, normalizeCjkCompatibility, isCodeLikeText } from './pdf-text.mjs';

const CJK = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const SUPERSCRIPT = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
  '+': '⁺', '-': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', 'n': 'ⁿ', 'i': 'ⁱ',
};

function toSuperscript(text) {
  let out = '';
  for (const ch of text) {
    if (!Object.prototype.hasOwnProperty.call(SUPERSCRIPT, ch)) return null;
    out += SUPERSCRIPT[ch];
  }
  return out;
}
const clean = cleanText;
const PART_HEADING_RE = /^第[一二三四五六七八九十百零〇\d]+(?:部分|编|章|节)(?:\s|$|[：:])/;
const NOTE_LABEL_SOURCE = '技术说明|特别说明|补充说明|说明|注意事项|注意|备注|附注|注释|编者注|示例|例如|例外|例|提示|警告|警示|注|Note|Notes|Remark|Remarks|Warning|Caution|Example|Notice|Attention';
const NOTE_START_RE = new RegExp(`^(?:${NOTE_LABEL_SOURCE})(?=\\s*[：:]|\\s|$)`, 'i');
const NOTE_ONLY_RE = new RegExp(`^(?:${NOTE_LABEL_SOURCE})\\s*[：:]$`, 'i');


export function isPartHeading(text) {
  return PART_HEADING_RE.test(clean(text).trim());
}

function titleKey(text) {
  return clean(text).replace(/[《》〈〉“”"'（）()\s]/g, '');
}

function normalizeNoteLabelBold(formatted, text) {
  const match = NOTE_START_RE.exec(clean(text));
  if (!match) return formatted;
  const label = match[0];
  const leading = formatted.match(/^\s*/)[0];
  const rest = formatted.slice(leading.length);
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^\\*\\*${escaped}([：:])?\\*\\*`);
  return `${leading}${rest.replace(re, (_whole, colon) => `**${label}**${colon || ''}`)}`;
}

function addRun(runs, text, bold, superscript = false) {
  if (!text) return;
  const last = runs[runs.length - 1];
  if (last && last.bold === bold && Boolean(last.superscript) === superscript) last.text += text;
  else runs.push({ text, bold, superscript });
}

function spaceAfterBold(text) {
  let out = '';
  let bold = false;
  for (let i = 0; i < text.length;) {
    if (text.startsWith('**', i)) {
      bold = !bold;
      out += '**';
      i += 2;
      if (!bold && i < text.length && /[A-Za-z0-9\u3400-\u9fff]/.test(text[i])) out += ' ';
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

function formatRuns(runs) {
  let out = '';
  let boldOpen = false;
  for (const run of runs || []) {
    const text = String(run.text ?? '');
    if (!text) continue;
    const lead = text.match(/^\s*/)[0];
    const trail = text.match(/\s*$/)[0];
    const core = text.slice(lead.length, text.length - trail.length);
    if (!core) {
      if (boldOpen) {
        out += '**';
        boldOpen = false;
      }
      out += text;
      continue;
    }
    if (lead) {
      if (boldOpen) {
        out += '**';
        boldOpen = false;
      }
      out += lead;
    }
    const bold = Boolean(run.bold);
    if (bold !== boldOpen) {
      out += '**';
      boldOpen = bold;
    }
    if (run.superscript && /^\[\d+\]$/.test(core)) out += core.replace(/^\[(\d+)\]$/, '[^$1]');
    else if (run.superscript) {
      const sup = /^[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ]+$/.test(core) ? core : toSuperscript(core);
      out += sup !== null ? sup : core;
    } else out += core;
    if (trail) {
      if (boldOpen) {
        out += '**';
        boldOpen = false;
      }
      out += trail;
    }
  }
  if (boldOpen) out += '**';
  return spaceAfterBold(out
    .replace(/[ \t]+/g, ' ')
    .replace(/(?<=[\u3400-\u9fff\u3000-\u303f])\s+(?=[\u3400-\u9fff\u3000-\u303f])/g, ''))
    .trim();
}

/** Group PDF text items into visual lines, preserving a coarse cell split for tables. */
export function buildLines(items) {
  const usable = (items ?? [])
    .filter(item => item && typeof item.str === 'string' && item.str.length > 0)
    .map(item => {
      const t = Array.isArray(item.transform) ? item.transform : [12, 0, 0, 12, 0, 0];
      const fontSize = Math.max(1, Number(item.height) || Math.hypot(Number(t[2]) || 0, Number(t[3]) || 0) || 12);
      return {
        str: normalizeCjkCompatibility(item.str),
        x: Number(t[4]) || 0,
        y: Number(t[5]) || 0,
        width: Math.max(0, Number(item.width) || 0),
        fontSize,
        bold: Boolean(item.bold),
        monospace: Boolean(item.monospace),
        isSpace: item.str.trim().length === 0,
      };
    });
  if (usable.length === 0) return [];

  usable.sort((a, b) => b.y - a.y || a.x - b.x);
  const groups = [];
  for (const item of usable) {
    const last = groups[groups.length - 1];
    const tolerance = last ? Math.max(2, Math.max(last.fontSize, item.fontSize) * 0.45) : 0;
    if (last && Math.abs(item.y - last.y) <= tolerance) {
      last.items.push(item);
      if (!item.isSpace && item.fontSize > last.fontSize) {
        last.y = item.y;
        last.fontSize = item.fontSize;
      }
    } else {
      groups.push({ y: item.y, fontSize: item.fontSize, items: [item] });
    }
  }

  return groups
    .map(group => {
      group.items.sort((a, b) => a.x - b.x);
      const parts = [];
      let current = '';
      let currentRuns = [];
      let currentX = 0;
      let last = null;
      let pendingGap = 0;
      let firstGapEndX = null;
      let firstToken = null;
      for (const item of group.items) {
        if (item.isSpace) {
          pendingGap = Math.max(pendingGap, item.width);
          continue;
        }
        if (firstToken === null) firstToken = item.str;
        const geometricGap = last ? Math.max(0, item.x - (last.x + last.width)) : 0;
        const gap = last ? geometricGap : pendingGap;
        const spaceGap = pendingGap > 0 ? pendingGap : geometricGap;
        if (last && firstGapEndX === null && spaceGap > group.fontSize * 0.25) firstGapEndX = item.x;
        const breakCell = last && gap > Math.max(group.fontSize * 1.5, 12);
        if (breakCell) {
          parts.push({ text: clean(current), x: currentX, runs: currentRuns });
          current = '';
          currentRuns = [];
          currentX = 0;
        } else if (last && spaceGap > group.fontSize * 0.25 && current && !/\s$/.test(current) && !/^\s/.test(item.str)) {
          current += ' ';
          addRun(currentRuns, ' ', false, false);
        }
        if (!current) currentX = item.x;
        current += item.str;
        const superscript = item.fontSize < group.fontSize * 0.8;
        addRun(currentRuns, item.str, item.bold, superscript);
        last = item;
        pendingGap = 0;
      }
      parts.push({ text: clean(current), x: currentX, runs: currentRuns });
      const cells = parts.filter(part => part.text.length > 0);
      const text = clean(cells.map(part => part.text).join(' '));
      const formatted = normalizeNoteLabelBold(cells.map(part => formatRuns(part.runs)).filter(Boolean).join(' '), text)
        .replace(/^(\*\*\d+(?:\.\d+)*\*\*)(?=[A-Za-z])/, '$1 ')
        .replace(/\s+([,.;:!?])/g, '$1');
      const nonSpace = group.items.filter(item => !item.isSpace);
      const x = Math.min(...nonSpace.map(item => item.x));
      const xEnd = Math.max(...nonSpace.map(item => item.x + item.width));
      return {
        text,
        formatted,
        cells: cells.map(part => part.text),
        cellX: cells.map(part => part.x),
        firstToken,
        firstGapEndX,
        x,
        xEnd,
        y: group.y,
        fontSize: group.fontSize,
        monospace: Boolean(nonSpace[0]?.monospace),
      };
    })
    .filter(line => line.text.length > 0);
}

function chineseNumber(text) {
  const digits = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (text === '十') return 10;
  if (text.includes('十')) {
    const [left, right] = text.split('十');
    return (left ? digits[left] || 1 : 1) * 10 + (right ? digits[right] || 0 : 0);
  }
  return digits[text] || 0;
}

export function bodyFontSize(lines) {
  if (lines.length === 0) return 12;
  const stats = new Map();
  let total = 0;
  for (const line of lines) {
    const size = roundHalf(line.fontSize);
    const chars = Math.max(1, line.text.length);
    total += chars;
    const entry = stats.get(size) || { chars: 0, lines: 0 };
    entry.chars += chars;
    entry.lines += 1;
    stats.set(size, entry);
  }
  let best = null;
  for (const [size, entry] of stats) {
    if (entry.lines >= 2 && entry.chars >= total * 0.15 && (best === null || size > best)) best = size;
  }
  if (best !== null) return best;
  return weightedMedian(lines.map(line => ({ value: roundHalf(line.fontSize), weight: Math.max(1, line.text.length) })));
}

function weightedMedian(entries) {
  if (entries.length === 0) return 12;
  const sorted = [...entries].sort((a, b) => a.value - b.value);
  const total = sorted.reduce((sum, entry) => sum + entry.weight, 0);
  let acc = 0;
  for (const entry of sorted) {
    acc += entry.weight;
    if (acc >= total / 2) return entry.value;
  }
  return sorted[sorted.length - 1].value;
}

function roundHalf(value) {
  return Math.round(value * 2) / 2;
}

function joinLines(previous, next) {
  if (!previous) return next;
  if (/[\u2010-\u2015-]$/.test(previous) && /^[a-z]/.test(next)) return previous + next;
  if (CJK.test(previous.slice(-1)) || CJK.test(next.slice(0, 1))) return previous + next;
  return `${previous} ${next}`;
}

function escapeParagraphStart(text) {
  return text.replace(/^(\s*)(#{1,6}\s|>)/, '$1\\$2');
}


function isSchematicLine(text) {
  return /^[A-Z](?:\s+[A-Z]){2,}/.test(String(text ?? '').trim());
}

const LIST_FAMILIES = {
  bullet: { kind: 'ul' },
  decimal: { kind: 'ol' },
  roman: { kind: 'ol' },
  letter: { kind: 'ol' },
  paren: { kind: 'ol' },
  'cn-paren': { kind: 'ol' },
  circled: { kind: 'ol' },
};

function makeListMarker(family, number, text, ambiguousLetter = null) {
  if (!text || !/[\p{L}\p{N}]/u.test(text)) return null;
  const config = LIST_FAMILIES[family];
  if (config.kind === 'ul') return { kind: 'ul', family, number: null, text };
  return { kind: 'ol', family, number, marker: `${number}.`, text, ambiguousLetter };
}

function romanToNumber(text) {
  const values = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
  const chars = text.toLowerCase();
  if (!/^[ivxlcdm]+$/.test(chars)) return null;
  let total = 0;
  for (let i = 0; i < chars.length; i += 1) {
    const value = values[chars[i]];
    const next = i + 1 < chars.length ? values[chars[i + 1]] : 0;
    total += value < next ? -value : value;
  }
  return total > 0 ? total : null;
}

function enclosedMarker(char) {
  const code = char.codePointAt(0);
  if (code === 0x24ea) return { family: 'circled', number: 0 };
  if (code >= 0x2460 && code <= 0x2473) return { family: 'circled', number: code - 0x2460 + 1 };
  if (code >= 0x24eb && code <= 0x24f4) return { family: 'circled', number: code - 0x24eb + 11 };
  if (code >= 0x2474 && code <= 0x2487) return { family: 'paren', number: code - 0x2474 + 1 };
  if (code >= 0x2488 && code <= 0x249b) return { family: 'decimal', number: code - 0x2488 + 1 };
  if (code >= 0x3220 && code <= 0x3229) return { family: 'cn-paren', number: code - 0x3220 + 1 };
  if (code >= 0x3280 && code <= 0x3289) return { family: 'circled', number: code - 0x3280 + 1 };
  if (code >= 0x2776 && code <= 0x2793) return { family: 'circled', number: ((code - 0x2776) % 10) + 1 };
  return null;
}

function listMarker(text, allowNoSpace = false) {
  const bullet = /^((?:——|—|–|--|[-*+]|[•·▪◦●○■□◆◇※]))\s*(.+)$/.exec(text);
  if (bullet) return makeListMarker('bullet', null, bullet[2]);
  const enclosed = /^([\u2460-\u24ff\u2776-\u2793\u3220-\u3229\u3280-\u3289])\s*(.+)$/.exec(text);
  if (enclosed) {
    const marker = enclosedMarker(enclosed[1]);
    if (marker) return makeListMarker(marker.family, marker.number, enclosed[2]);
  }
  const ordered = (allowNoSpace ? /^(\d+)\s*(?:[.)、）](?!\d)|．)\s*(.+)$/ : /^(\d+)\s*[.)、．）]\s+(.+)$/).exec(text);
  if (ordered) return makeListMarker('decimal', Number.parseInt(ordered[1], 10), ordered[2]);
  const romanParen = /^[（(]([ivxlcdm]+)[)）]\s*(.+)$/i.exec(text);
  if (romanParen) {
    const number = romanToNumber(romanParen[1]);
    if (number !== null) {
      const ambiguousLetter = romanParen[1].length === 1 ? romanParen[1] : null;
      return makeListMarker('roman', number, romanParen[2], ambiguousLetter);
    }
  }
  const roman = /^([ivxlcdm]+)(?:[.)、．）])(?:\s+|(?=[\u3400-\u9fff]))(.+)$/i.exec(text);
  if (roman) {
    const number = romanToNumber(roman[1]);
    if (number !== null) {
      const ambiguousLetter = roman[1].length === 1 ? roman[1] : null;
      return makeListMarker('roman', number, roman[2], ambiguousLetter);
    }
  }
  const letter = (allowNoSpace ? /^([A-Za-z])[.)、．）]\s*(.+)$/ : /^([A-Za-z])[.)、．）]\s+(.+)$/).exec(text);
  if (letter) return makeListMarker('letter', letter[1].toLowerCase().charCodeAt(0) - 96, letter[2]);
  const chinese = /^（([一二三四五六七八九十]+)）\s*(.+)$/.exec(text);
  if (chinese) return makeListMarker('cn-paren', chineseNumber(chinese[1]), chinese[2]);
  const paren = /^[（(]([A-Za-z]|\d+)[)）]\s*(.+)$/.exec(text);
  if (paren) {
    const raw = paren[1];
    const number = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : raw.toLowerCase().charCodeAt(0) - 96;
    return makeListMarker('paren', number, paren[2]);
  }
  return null;
}

function resolveListMarker(marker, context) {
  if (!marker?.ambiguousLetter) return marker;
  const stack = context?.stack || [];
  const hasLetter = stack.some(entry => entry.family === 'letter');
  const hasRoman = stack.some(entry => entry.family === 'roman');
  const toLetter = () => makeListMarker('letter', marker.ambiguousLetter.toLowerCase().charCodeAt(0) - 96, marker.text);
  if (hasLetter && !hasRoman) return toLetter();
  if (hasRoman && !hasLetter) return { ...marker, ambiguousLetter: null };
  if (/^[iI]$/.test(marker.ambiguousLetter)) return { ...marker, ambiguousLetter: null };
  return toLetter();
}

function inferListDepth(baseDepth, marker, currentList, resumeList) {
  const family = marker.family || (marker.kind === 'ul' ? 'bullet' : 'decimal');
  const number = marker.number ?? null;
  const context = currentList || resumeList;
  const stack = context?.stack ? [...context.stack] : [];
  let depth = context ? baseDepth : 0;
  if (currentList?.family === family) {
    const ancestor = baseDepth < (currentList.baseDepth ?? currentList.depth ?? 0)
      ? stack.findIndex(entry => entry.family === family && entry.depth <= baseDepth)
      : -1;
    if (ancestor >= 0) {
      depth = stack[ancestor].depth;
      stack.length = ancestor + 1;
      stack[ancestor].number = number;
    } else if (family === 'bullet' && baseDepth > (currentList.baseDepth ?? currentList.depth ?? 0)) {
      depth = Math.min(3, (currentList.depth ?? 0) + 1);
      while (stack.length && stack[stack.length - 1].depth >= depth) stack.pop();
      stack.push({ family, depth, number });
    } else {
      depth = currentList.fromContext ? Math.max(baseDepth, currentList.depth ?? 0) : (currentList.depth ?? 0);
      const top = stack[stack.length - 1];
      if (top?.family === family) top.number = number;
      else stack.push({ family, depth, number });
    }
  } else if (context?.family) {
    let sameFamily = -1;
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      if (stack[index].family === family) {
        sameFamily = index;
        break;
      }
    }
    const restartsNested = number === 1 && currentList && currentList.family !== family;
    const contextBaseDepth = context.baseDepth ?? context.depth ?? 0;
    if (sameFamily >= 0 && baseDepth <= contextBaseDepth && !restartsNested) {
      depth = stack[sameFamily].depth;
      stack.length = sameFamily + 1;
      stack[sameFamily].number = number;
    } else {
      if (number === 1 || baseDepth > contextBaseDepth) depth = Math.min(3, (context.depth ?? 0) + 1);
      while (stack.length && stack[stack.length - 1].depth >= depth) stack.pop();
      stack.push({ family, depth, number });
    }
  } else {
    stack.push({ family, depth, number });
  }
  return { depth, stack, family };
}

function tableCell(text) {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim() || ' ';
}

function clusterColumns(rows) {
  const positions = rows.flatMap(row => row.cellX || []).sort((a, b) => a - b);
  const centers = [];
  for (const position of positions) {
    const last = centers[centers.length - 1];
    if (last && Math.abs(position - last.center) <= 12) {
      last.sum += position;
      last.count += 1;
      last.center = last.sum / last.count;
    } else {
      centers.push({ center: position, sum: position, count: 1 });
    }
  }
  return centers.map(item => item.center);
}

export function normalizeTable(rows) {
  if (rows.length < 2) return null;
  if (rows.some(row => row.cells.length < 2)) return null;
  const cellCount = rows[0].cells.length;
  if (rows.every(row => row.cells.length === cellCount)) {
    const direct = rows.map(row => row.cells.map(cell => String(cell ?? '').trim()));
    if (direct.every(row => row.some(Boolean))) return direct;
  }
  const centers = clusterColumns(rows);
  if (centers.length < 2 || centers.length > 12) return null;
  const matrix = rows.map(row => {
    const cells = centers.map(() => '');
    for (let i = 0; i < row.cells.length; i += 1) {
      const x = row.cellX && row.cellX[i] !== undefined ? row.cellX[i] : centers[i] ?? centers[centers.length - 1];
      let best = 0;
      let bestDistance = Infinity;
      for (let c = 0; c < centers.length; c += 1) {
        const distance = Math.abs(x - centers[c]);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = c;
        }
      }
      if (bestDistance > 24) return null;
      cells[best] = cells[best] ? `${cells[best]} ${row.cells[i]}` : row.cells[i];
    }
    return cells;
  });
  if (matrix.some(row => row.filter(Boolean).length < 2)) return null;
  const filled = matrix.flat().filter(Boolean);
  const average = filled.reduce((sum, cell) => sum + cell.length, 0) / filled.length;
  return average <= 48 ? matrix : null;
}


export function alignedPlaceholderTable(upper, lower) {
  if (!upper || !lower) return null;
  const gap = upper.y - lower.y;
  if (gap <= 0 || gap > Math.max(upper.fontSize, lower.fontSize) * 2.5) return null;
  if (Math.abs(upper.fontSize - lower.fontSize) > Math.max(upper.fontSize, lower.fontSize) * 0.25) return null;
  const labels = lower.cells || [];
  const labelX = lower.cellX || [];
  const tokens = upper.cells || [];
  const tokenX = upper.cellX || [];
  if (labels.length < 2 || tokens.length < labels.length) return null;
  if (labels.some(label => label.length > 16) || tokens.some(token => token.length > 4)) return null;
  if (!tokens.some(token => token.length <= 1)) return null;
  const grouped = labels.map(() => []);
  for (let i = 0; i < tokens.length; i += 1) {
    const x = tokenX[i] ?? 0;
    let col = 0;
    for (let c = 0; c < labelX.length; c += 1) {
      if (x >= labelX[c] - 2) col = c;
    }
    grouped[col].push(tokens[i]);
  }
  if (grouped.some(group => group.length === 0)) return null;
  return [grouped.map(group => group.join(' ')), labels];
}

function tableMarkdown(matrix) {
  const head = matrix[0];
  const lines = [
    `| ${head.map(tableCell).join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...matrix.slice(1).map(row => `| ${row.map(tableCell).join(' | ')} |`),
  ];
  return lines.join('\n');
}

function isPipeRow(line) {
  return /^\|.*\|$/.test(line);
}

function isPipeSeparator(line) {
  return /^\|(?:\s*---\s*\|)+$/.test(line);
}

function mergeAdjacentTables(lines) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    if (!isPipeRow(lines[i]) || !isPipeSeparator(lines[i + 1] || '')) {
      out.push(lines[i]);
      i += 1;
      continue;
    }
    const header = lines[i];
    const block = [lines[i], lines[i + 1]];
    i += 2;
    while (i < lines.length && isPipeRow(lines[i])) {
      block.push(lines[i]);
      i += 1;
    }
    for (;;) {
      let j = i;
      const between = [];
      while (j < lines.length) {
        if (lines[j] === '') {
          j += 1;
          continue;
        }
        if (isPipeRow(lines[j]) && isPipeSeparator(lines[j + 1] || '')) break;
        between.push(lines[j]);
        j += 1;
      }
      if (j >= lines.length) break;
      const nextHeader = lines[j];
      const headerCells = header.split('|').slice(1, -1);
      const nextCells = nextHeader.split('|').slice(1, -1);
      const sameHeader = nextHeader === header;
      if (sameHeader && between.length === 0) {
        j += 2;
        while (j < lines.length && isPipeRow(lines[j])) {
          block.push(lines[j]);
          j += 1;
        }
        i = j;
        continue;
      }
      const firstCell = (nextCells[0] || '').trim();
      const continuation = headerCells.length === nextCells.length &&
        (between.length === 0 || /^\d+$/.test(firstCell) || firstCell === '' || firstCell === '↑' || firstCell === '←');
      if (!continuation) break;
      if (between.some(line => line.trim() !== '' && !/^\d+$/.test(line.trim()))) break;
      block.push(nextHeader);
      j += 2;
      while (j < lines.length && isPipeRow(lines[j])) {
        block.push(lines[j]);
        j += 1;
      }
      i = j;
    }
    out.push(...block);
  }
  return out;
}

/** Render extracted pages as Markdown, with a front matter block matching DOCX import. */
export function buildMarkdown(pages, options = {}) {
  const sourceName = options.sourceName || '';
  const documentTitle = clean(options.title);
  const lines = [];
  let paragraph = '';
  let paragraphFormatted = '';
  let paragraphIndent = '';
  let previous = null;
  let currentList = null;
  let implicitStack = [];
  let resumeList = null;
  let currentSection = '';
  let nestedContent = false;
  let nestedParentX = null;
  let pendingAppendix = null;
  let appendixActive = false;
  const contentPages = pages.filter(page => !page.toc);
  const globalBodySize = bodyFontSize(contentPages.flatMap(page => page.lines ?? []));
  const hasPartHeading = contentPages.some(page =>
    (page.lines ?? []).some(line => isPartHeading(line.text))
  );
  const titleLines = new Set();
  const titleSkip = new Set();
  let displayTitle = documentTitle;
  const firstContentPage = contentPages.find(page => (page.lines ?? []).length > 0);
  const targetTitle = titleKey(documentTitle);
  if (firstContentPage) {
    const pageLines = firstContentPage.lines ?? [];
    const bodyLike = pageLines.some(line =>
      line.fontSize >= globalBodySize * 0.95 && line.fontSize < globalBodySize * 1.2
    );
    if (targetTitle && !bodyLike) {
      const maxSize = Math.max(...pageLines.map(line => line.fontSize));
      for (let i = 0; i < pageLines.length; i += 1) {
        if (Math.abs(pageLines[i].fontSize - maxSize) > 1) continue;
        let joined = '';
        for (let j = i; j < pageLines.length && j < i + 4; j += 1) {
          const next = pageLines[j];
          if (Math.abs(next.fontSize - maxSize) > 1) break;
          joined += clean(next.text);
          const key = titleKey(joined);
          if (key === targetTitle) {
            titleLines.add(pageLines[i]);
            displayTitle = clean(joined);
            for (let k = i + 1; k <= j; k += 1) titleSkip.add(pageLines[k]);
            break;
          }
          if (!targetTitle.startsWith(key)) break;
        }
        if (titleLines.has(pageLines[i])) break;
      }
    }
    if (titleLines.size === 0) {
      const maxSize = Math.max(...pageLines.map(line => line.fontSize));
      const hasBodySize = pageLines.some(line =>
        line.fontSize >= globalBodySize * 0.9 && line.fontSize <= globalBodySize * 1.1
      );
      if (maxSize >= globalBodySize * 1.8 && !hasBodySize) {
        const titleCandidates = pageLines.filter(line => Math.abs(line.fontSize - maxSize) <= 0.5);
        if (titleCandidates.length > 0) {
          titleLines.add(titleCandidates[0]);
          displayTitle = titleCandidates.map(line => clean(line.text)).join(' ').trim();
          for (const line of titleCandidates.slice(1)) titleSkip.add(line);
        }
      }
    }
  }

  const flushParagraph = () => {
    if (!paragraph) return;
    const formatted = paragraphFormatted || paragraph;
    const parent = /^\*\*(\d+)\.([^*]+)\*\*$/.exec(formatted);
    if (parent) {
      lines.push(`${parent[1]}. **${parent[2]}**`);
      lines.push('');
      nestedContent = true;
    } else {
      const indent = paragraphIndent || (nestedContent ? '    ' : '');
      lines.push(`${indent}${escapeParagraphStart(formatted)}`);
      lines.push('');
    }
    paragraph = '';
    paragraphFormatted = '';
    paragraphIndent = resumeList ? (resumeList.paragraphIndent ?? '    '.repeat((resumeList.depth ?? 0) + 1)) : '';
  };

  const appendFormatted = (base, piece, separator) => {
    if (base.endsWith('**') && piece.startsWith('**')) {
      const last = base[base.length - 3] || '';
      const first = piece[2] || '';
      if (!separator || (CJK.test(last) && CJK.test(first))) {
        return base.slice(0, -2) + piece.slice(2);
      }
    }
    return base + (separator || '') + piece;
  };

  const appendParagraph = line => {
    if (!paragraph) {
      paragraph = line.text;
      paragraphFormatted = line.formatted || line.text;
      return;
    }
    const joined = joinLines(paragraph, line.text);
    const added = joined.startsWith(paragraph) ? joined.slice(paragraph.length) : '';
    const separator = added.endsWith(line.text) ? added.slice(0, added.length - line.text.length) : ' ';
    paragraph = joined;
    paragraphFormatted = appendFormatted(paragraphFormatted || '', line.formatted || line.text, separator);
  };

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
    const page = pages[pageIndex];
    if (page.skipAsColumnTable) {
      if (page.columnTableMarkdown) {
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
        }
        lines.push(page.columnTableMarkdown);
        lines.push('');
        nestedContent = false;
        nestedParentX = null;
        previous = null;
      }
      continue;
    }
    if (page.toc && (page.lines?.length ?? 0) === 0) {
      flushParagraph();
      if (currentList) {
        lines.push('');
        currentList = null;
        resumeList = null;
      }
      previous = null;
      continue;
    }
    const rawPageLines = page.lines ?? [];
    const pageImages = page.images ?? [];
    const rawTables = page.tables ?? [];
    const rawRules = page.rules ?? [];
    if (rawPageLines.length === 0 && pageImages.length === 0 && rawTables.length === 0 && rawRules.length === 0) continue;
    const bodySize = bodyFontSize(rawPageLines);
    const coverPage = page === firstContentPage && titleLines.size > 0;
    const pageLines = rawPageLines.filter(line => line.fontSize >= bodySize * (coverPage ? 0.6 : 0.7));
    const tables = rawTables;
    const rules = rawRules;
    const headingSizes = [...new Set(
      pageLines
        .map(line => roundHalf(line.fontSize))
        .filter(size => size >= globalBodySize * 1.15)
    )].sort((a, b) => b - a);
    const levelOf = size => Math.min(6, headingSizes.indexOf(roundHalf(size)) + (titleLines.size > 0 ? 2 : 1));
    const minX = pageLines.length > 0 ? Math.min(...pageLines.map(line => line.x)) : 0;
    const content = [
      ...pageLines.map(line => ({ type: 'line', y: line.y, line })),
      ...pageImages.map(image => ({ type: 'image', y: image.y, image })),
      ...tables.map(table => ({ type: 'table', y: table.top, table })),
      ...rules.map(rule => ({ type: 'rule', y: rule.y })),
    ].sort((a, b) => b.y - a.y || (a.type === 'image' ? -1 : 1));
    const nextListMarker = (startIndex, context) => {
      for (let k = startIndex; k < content.length && k < startIndex + 8; k += 1) {
        const nextEntry = content[k];
        if (nextEntry.type !== 'line') return null;
        const nextLine = nextEntry.line;
        const rawList = nextLine.list
          ? makeListMarker('bullet', null, nextLine.text)
          : listMarker(nextLine.text, true);
        const nextList = resolveListMarker(rawList, context);
        if (nextList) {
          const baseDepth = nextLine.list
            ? Math.min(3, Math.max(0, nextLine.listLevel ?? 0))
            : Math.min(3, Math.max(0, Math.round((nextLine.x - minX) / Math.max(bodySize * 1.5, 8)) - 1));
          return {
            family: nextList.family || (nextLine.list ? 'bullet' : 'decimal'),
            number: nextList.number ?? null,
            baseDepth,
          };
        }
        const nextText = clean(nextLine.text).trim();
        if (nextLine.x <= minX + 3 && !NOTE_START_RE.test(nextText) && !NOTE_ONLY_RE.test(nextText)) return null;
        if (nextLine.fontSize >= globalBodySize * 1.15) return null;
      }
      return null;
    };
    const willResumeList = (context, startIndex) => {
      if (!context?.stack) return false;
      const next = nextListMarker(startIndex, context);
      if (!next) return false;
      return context.stack.some(item => item.family === next.family) || next.number === 1;
    };
    const futureEntries = [];
    for (let p = pageIndex + 1; p < pages.length; p += 1) {
      if (pages[p].toc) continue;
      for (const line of pages[p].lines ?? []) futureEntries.push({ type: 'line', line });
    }
    const willContinueOuterList = (context, noteFamily, startIndex) => {
      const outerFamily = context?.stack?.[0]?.family;
      const outerDepth = context?.stack?.[0]?.depth ?? 0;
      if (!outerFamily || outerFamily === noteFamily) return false;
      const entries = content.slice(startIndex).concat(futureEntries);
      for (let k = 0; k < entries.length && k < 40; k += 1) {
        const nextEntry = entries[k];
        if (nextEntry.type !== 'line') return false;
        const nextLine = nextEntry.line;
        if (nextLine.fontSize >= globalBodySize * 1.15) return false;
        const nextFormatted = String(nextLine.formatted || '').trim();
        const raw = nextLine.list
          ? makeListMarker('bullet', null, nextLine.text)
          : listMarker(nextLine.text, true);
        const marker = resolveListMarker(raw, context);
        const baseDepth = nextLine.list
          ? Math.min(3, Math.max(0, nextLine.listLevel ?? 0))
          : Math.min(3, Math.max(0, Math.round((nextLine.x - minX) / Math.max(bodySize * 1.5, 8)) - 1));
        if (marker?.family === outerFamily && baseDepth <= outerDepth) return true;
        if (nextFormatted.startsWith('**') && !NOTE_START_RE.test(clean(nextLine.text).trim())) return false;
      }
      return false;
    };

    let pageStart = true;
    for (let i = 0; i < content.length; i += 1) {
      const entry = content[i];
      if (pageStart) {
        pageStart = false;
        if (paragraph && entry.type === 'line') {
          const prevText = String(paragraphFormatted || paragraph).trim();
          const currentText = clean(entry.line.text);
          const currentFormatted = String(entry.line.formatted || entry.line.text).trim();
          const currentSpecial = currentFormatted.startsWith('**') ||
            entry.line.list ||
            isPartHeading(entry.line.text) ||
            Boolean(listMarker(entry.line.text, !currentFormatted.startsWith('**'))) ||
            /^[一二三四五六七八九十]+、/.test(currentText);
          if (/[。！？；：.!?;:]$/.test(prevText) || currentSpecial) flushParagraph();
        }
      }
      if (entry.type === 'image') {
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
          resumeList = null;
        }
        const image = entry.image;
        const destination = /\s/.test(image.link) ? `<${image.link}>` : image.link;
        lines.push(`![${clean(image.alt || '图')}](${destination})`);
        lines.push('');
        nestedContent = false;
        previous = null;
        continue;
      }
      if (entry.type === 'table') {
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
          resumeList = null;
        }
        lines.push(tableMarkdown(entry.table.matrix));
        lines.push('');
        nestedContent = false;
        previous = null;
        continue;
      }
      if (entry.type === 'rule') {
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
          resumeList = null;
        }
        lines.push('---');
        lines.push('');
        nestedContent = false;
        previous = null;
        continue;
      }
      const line = entry.line;
      if (line.fontSize >= globalBodySize * 1.15) implicitStack = [];
      if (titleSkip.has(line)) {
        previous = line;
        continue;
      }
      if (titleLines.has(line)) {
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
          resumeList = null;
        }
        lines.push(`# ${displayTitle}`);
        lines.push('');
        nestedContent = false;
        previous = line;
        continue;
      }
      if (page === firstContentPage && titleLines.size > 0) {
        flushParagraph();
        lines.push(clean(line.text));
        lines.push('');
        previous = line;
        continue;
      }
      if (pendingAppendix) {
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
        }
        let title = clean(line.text);
        let consumed = i;
        while (content[consumed + 1]?.type === 'line') {
          const next = content[consumed + 1].line;
          if (Math.abs(next.fontSize - line.fontSize) > 1) break;
          if (listMarker(next.text)) break;
          const nextText = clean(next.text);
          if (/^表\s*[A-Z]\.\d+/.test(nextText) || nextText.length > 30) break;
          if (!/^[a-z]/.test(nextText) && !/^[\u3400-\u9fff（(]/.test(nextText)) break;
          title = joinLines(title, nextText);
          consumed += 1;
        }
        lines.push(`## ${pendingAppendix} ${title}`);
        lines.push('');
        nestedContent = false;
        nestedParentX = null;
        pendingAppendix = null;
        currentSection = '';
        appendixActive = true;
        previous = content[consumed].line;
        i = consumed;
        continue;
      }
      if (line.monospace) {
        const codeLines = [line];
        let j = i + 1;
        while (j < content.length && content[j].type === 'line' && content[j].line.monospace) {
          const prev = codeLines[codeLines.length - 1];
          const next = content[j].line;
          if (Math.abs(next.fontSize - prev.fontSize) > 1) break;
          if (prev.y - next.y > Math.max(prev.fontSize, next.fontSize) * 2.5) break;
          codeLines.push(next);
          j += 1;
        }
        const codeLikeCount = codeLines.filter(item => isCodeLikeText(item.text)).length;
        if (codeLines.length >= 2 && codeLikeCount >= Math.max(2, Math.ceil(codeLines.length * 0.5))) {
          flushParagraph();
          const codeIndent = currentList
            ? '    '.repeat((currentList.depth ?? 0) + 1)
            : (resumeList ? '    '.repeat((resumeList.depth ?? 0) + 1) : '');
          if (currentList) {
            resumeList = currentList;
            currentList = null;
          }
          const baseX = Math.min(...codeLines.map(item => item.x));
          lines.push(`${codeIndent}\`\`\``);
          for (const codeLine of codeLines) {
            const indent = Math.max(0, Math.round((codeLine.x - baseX) / Math.max(1, codeLine.fontSize * 0.6)));
            lines.push(`${codeIndent}${' '.repeat(indent)}${codeLine.text.trim()}`);
          }
          lines.push(`${codeIndent}\`\`\``, '');
          nestedContent = false;
          nestedParentX = null;
          previous = codeLines[codeLines.length - 1];
          i = j - 1;
          continue;
        }
      }
      const appendixLabel = /^(?:附件\s*\d+|Appendix\s+\d+|附录\s*[A-Z])$/i.exec(clean(line.text));
      if (appendixLabel) {
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
        }
        pendingAppendix = clean(line.text);
        nestedContent = false;
        nestedParentX = null;
        previous = line;
        continue;
      }
      const calloutHeading = /^(?:专栏[一二三四五六七八九十\d]+|Panel\s+\d+)\s*[：:]/i.test(clean(line.text));
      if (calloutHeading) {
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
        }
        lines.push(line.formatted || clean(line.text));
        lines.push('');
        nestedContent = false;
        nestedParentX = null;
        previous = line;
        continue;
      }
      if (/^[一二三四五六七八九十]+、/.test(clean(line.text))) {
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
          resumeList = null;
        }
        currentSection = clean(line.text);
        lines.push(`${hasPartHeading || titleLines.size > 0 ? '###' : '##'} ${currentSection}`);
        lines.push('');
        nestedContent = false;
        previous = line;
        continue;
      }
      const clauseNumber = /^\d{1,2}(?:\.\d{1,2})+$/.exec(clean(line.text));
      if (clauseNumber) {
        let title = clauseNumber[0];
        let consumed = i;
        const nextEntry = content[i + 1];
        if (nextEntry && nextEntry.type === 'line') {
          const nextLine = nextEntry.line;
          const gap = line.y - nextLine.y;
          if (gap >= 0 && gap <= bodySize * 2.5 && nextLine.fontSize < bodySize * 1.15) {
            title += ` ${clean(nextLine.text)}`;
            consumed = i + 1;
          }
        }
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
          resumeList = null;
        }
        const clauseDepth = Math.min(6, 1 + clauseNumber[0].split('.').length);
        lines.push(`${'#'.repeat(clauseDepth)} ${title}`);
        lines.push('');
        nestedContent = false;
        previous = consumed === i ? line : content[consumed].line;
        i = consumed;
        continue;
      }

      const chapterHeading = /^(\d{1,2})\s*([\u4e00-\u9fff][^。；;：:]{0,15})$/.exec(clean(line.text));
      if (chapterHeading) {
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
          resumeList = null;
        }
        lines.push(`## ${chapterHeading[1]} ${chapterHeading[2]}`);
        lines.push('');
        nestedContent = false;
        nestedParentX = null;
        resumeList = null;
        paragraphIndent = '';
        previous = line;
        continue;
      }
      const subChapter = /^(\d{1,2}\.\d{1,2})\s*([\u4e00-\u9fff][^。；;：:]{0,15})$/.exec(clean(line.text));
      if (subChapter) {
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
          resumeList = null;
        }
        lines.push(`### ${subChapter[1]} ${subChapter[2]}`);
        lines.push('');
        nestedContent = false;
        nestedParentX = null;
        resumeList = null;
        paragraphIndent = '';
        previous = line;
        continue;
      }

      let numericHeading = /^(\d+(?:\.\d+)*)(?:\.(?!\d)\s*|\s+)(.+)$/.exec(clean(line.text));
      let englishHeading = /^(\d+(?:\.\d+)*)\.?\s+([A-Z][^.!?。]{0,90})$/.exec(clean(line.text));
      if (englishHeading && /[\u3400-\u9fff]/.test(clean(line.text))) englishHeading = null;
      if (numericHeading) {
        const title = numericHeading[2];
        if (/[。；;：:，,]/.test(title)) {
          numericHeading = null;
        } else if (line.fontSize < globalBodySize * 1.15 && !appendixActive && !numericHeading[1].includes('.')) {
          numericHeading = null;
        } else if (line.fontSize < globalBodySize * 1.15) {
          const hasBold = /\*\*/.test(String(line.formatted || ''));
          const nextLine = content[i + 1]?.type === 'line' ? content[i + 1].line : null;
          const continuation = Boolean(nextLine && nextLine.x <= line.x - 2 && !listMarker(nextLine.text, true));
          if (title.length > 18 && (!hasBold || continuation)) numericHeading = null;
        }
      }
      const headingMatch = numericHeading || englishHeading;
      if (numericHeading || englishHeading) {
        const match = numericHeading || englishHeading;
        if (!match[1].includes('.') && line.fontSize >= globalBodySize * 1.15) {
          currentSection = '';
          appendixActive = false;
        }
        const inAppendixSection = /^[一二三四五六七八九十]+、/.test(currentSection) || /^[IVX]+\.\s/.test(currentSection);
        const sectionLevel = hasPartHeading || titleLines.size > 0 ? 3 : 2;
        const appendixOffset = inAppendixSection
          ? (appendixActive ? 2 : sectionLevel - 1)
          : (appendixActive ? 1 : 0);
        const depth = Math.min(6, 1 + match[1].split('.').length + appendixOffset);
        let mergedHeading = clean(line.text);
        let consumed = i;
        if (englishHeading) {
          while (content[consumed + 1]?.type === 'line') {
            const next = content[consumed + 1].line;
            if (Math.abs(next.fontSize - line.fontSize) > 1) break;
            if (listMarker(next.text)) break;
            const nextText = clean(next.text);
            if (!/^[a-z]/.test(nextText)) break;
            if (/[.!?。]$/.test(mergedHeading)) break;
            mergedHeading = joinLines(mergedHeading, nextText);
            consumed += 1;
          }
        }
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
        }
        lines.push(`${'#'.repeat(depth)} ${mergedHeading}`);
        lines.push('');
        nestedContent = false;
        nestedParentX = null;
        previous = content[consumed].line;
        i = consumed;
        continue;
      }
      const clauseHeading = /^(\d+(?:\.\d+)*)\s+(.+)$/.exec(clean(line.text));
      const clauseText = clauseHeading ? clauseHeading[2].trim() : '';
      if (clauseHeading && clauseText.length <= 60 && !/[。；;：:，,、]/.test(clauseText) && !/^[.．]/.test(clauseText)) {
        const depth = Math.min(6, 1 + clauseHeading[1].split('.').length);
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
        }
        lines.push(`${'#'.repeat(depth)} ${clean(line.text)}`);
        lines.push('');
        nestedContent = false;
        nestedParentX = null;
        previous = line;
        continue;
      }
      const romanHeading = /^([IVX]+)\.\s+([A-Z][^.!?。]{0,90})$/.exec(clean(line.text));
      const unicodeRoman = /^([ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+)\s*\.?\s+(.+)$/.exec(clean(line.text));
      if (romanHeading || unicodeRoman) {
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
        }
        const romanMap = { 'Ⅰ': 'I', 'Ⅱ': 'II', 'Ⅲ': 'III', 'Ⅳ': 'IV', 'Ⅴ': 'V', 'Ⅵ': 'VI', 'Ⅶ': 'VII', 'Ⅷ': 'VIII', 'Ⅸ': 'IX', 'Ⅹ': 'X' };
        const romanValue = romanHeading ? romanHeading[1] : [...unicodeRoman[1]].map(ch => romanMap[ch] || ch).join('');
        const romanRest = romanHeading ? romanHeading[2] : unicodeRoman[2];
        const romanText = `${romanValue}. ${romanRest}`;
        currentSection = romanText;
        appendixActive = true;
        lines.push(`### ${romanText}`);
        lines.push('');
        nestedContent = false;
        nestedParentX = null;
        resumeList = null;
        paragraphIndent = '';
        previous = line;
        continue;
      }
      const nextEntryLine = content[i + 1]?.type === 'line' ? content[i + 1].line : null;
      const nextBoldContinuation = Boolean(
        nextEntryLine &&
        /^\*\*/.test(String(nextEntryLine.formatted || '').trim()) &&
        !listMarker(nextEntryLine.text, true) &&
        nextEntryLine.x <= minX + 3 &&
        Math.abs(nextEntryLine.fontSize - line.fontSize) <= 1
      );
      const boldParent = nextBoldContinuation ? null : /^\*\*(\d+)\.(?!\d)([^*]+)\*\*$/.exec(String(line.formatted || '').trim());
      if (boldParent && (line.fontSize >= globalBodySize * 1.15 || /[：:]$/.test(clean(line.text)))) {
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
        }
        lines.push(`${boldParent[1]}. **${boldParent[2]}**`);
        lines.push('');
        nestedContent = true;
        previous = line;
        continue;
      }

      if (isPartHeading(line.text)) {
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
          resumeList = null;
        }
        lines.push(`## ${clean(line.text)}`);
        lines.push('');
        nestedContent = false;
        nestedParentX = null;
        resumeList = null;
        paragraphIndent = '';
        previous = line;
        continue;
      }
      if (line.fontSize >= Math.max(globalBodySize, bodySize) * 1.15) {
        const headingText = clean(line.text);
        if (documentTitle && /^\d{4}$/.test(headingText) && documentTitle.includes(headingText)) {
          previous = line;
          continue;
        }
        if (headingText === documentTitle) {
          previous = line;
          continue;
        }
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
          resumeList = null;
        }
        let mergedHeading = clean(line.text);
        let consumed = i;
        while (content[consumed + 1]?.type === 'line') {
          const next = content[consumed + 1].line;
          if (Math.abs(next.fontSize - line.fontSize) > 1) break;
          if (listMarker(next.text)) break;
          const nextText = clean(next.text);
          if (!/^(?:[a-z]|\()/.test(nextText)) break;
          if (/[.!?。]$/.test(mergedHeading)) break;
          mergedHeading = joinLines(mergedHeading, nextText);
          consumed += 1;
        }
        currentSection = '';
        appendixActive = false;
        const hashes = '#'.repeat(levelOf(line.fontSize));
        lines.push(`${hashes} ${mergedHeading}`);
        lines.push('');
        nestedContent = false;
        nestedParentX = null;
        resumeList = null;
        paragraphIndent = '';
        previous = content[consumed].line;
        i = consumed;
        continue;
      }

      const chineseHeading = /^（[一二三四五六七八九十]+）\s*(.+)$/.exec(clean(line.text));
      const chineseLabel = chineseHeading ? chineseHeading[1] : '';
      const chineseListLike = chineseHeading && (
        /流程|步骤/.test(currentSection) ||
        chineseLabel.length > 24 ||
        (/[。]$/.test(chineseLabel) ? false : chineseLabel.length > 12) ||
        /[；;，,]$/.test(chineseLabel)
      );
      if (chineseHeading && !chineseListLike) {
        flushParagraph();
        resumeList = null;
        paragraphIndent = '';
        if (currentList) {
          lines.push('');
          currentList = null;
          resumeList = null;
        }
        const headingText = clean(chineseHeading[1]).replace(/[。：:；;]+$/, '');
        lines.push(`${hasPartHeading ? '####' : '###'} ${headingText}`);
        lines.push('');
        nestedContent = false;
        nestedParentX = null;
        resumeList = null;
        paragraphIndent = '';
        previous = line;
        continue;
      }

      const formattedLine = String(line.formatted || clean(line.text)).trim();
      const lineTextTrim = clean(line.text).trim();
      const boldLabelLine = formattedLine.startsWith('**') && /[：:]/.test(formattedLine) && !NOTE_START_RE.test(lineTextTrim);
      const endsSentence = /[。；;！？!?：:]$/.test(String(previous?.text || '').trim());
      if (boldLabelLine) {
        while (implicitStack.length && implicitStack[implicitStack.length - 1].x > line.x + 4) implicitStack.pop();
      }
      const topImplicit = implicitStack[implicitStack.length - 1];
      let implicitBullet = false;
      if (boldLabelLine) {
        if (topImplicit) {
          if (line.x > topImplicit.x + 4) implicitBullet = true;
          else if (topImplicit.implicit && Math.abs(line.x - topImplicit.x) <= 4 && endsSentence) implicitBullet = true;
        } else if (line.x > minX + 8) {
          implicitBullet = true;
        }
      } else if (currentList?.implicitBullet && currentList.implicitLabelOnly && line.x > currentList.x + 8) {
        implicitBullet = true;
      } else if (currentList?.implicitBullet && currentList.implicitSibling && Math.abs(line.x - currentList.x) <= 3 && endsSentence) {
        implicitBullet = true;
      }
      if (implicitBullet) {
        while (implicitStack.length && implicitStack[implicitStack.length - 1].x > line.x + 4) implicitStack.pop();
        const top = implicitStack[implicitStack.length - 1];
        const depth = top ? (line.x > top.x + 4 ? Math.min(3, top.depth + 1) : top.depth) : 0;
        line.list = true;
        line.listLevel = depth;
        line.implicitBullet = true;
        line.implicitLabelOnly = /[：:]$/.test(lineTextTrim);
        line.implicitSibling = Boolean(currentList?.implicitLabelOnly || currentList?.implicitSibling);
      }
      const openParen = paragraph && (paragraph.match(/[（(]/g) || []).length > (paragraph.match(/[）)]/g) || []).length;
      const continuesParenthetical = openParen && /^\d+[）)]/.test(clean(line.text));
      const rawList = continuesParenthetical
        ? null
        : line.list
          ? makeListMarker('bullet', null, line.text)
          : listMarker(line.text, true);
      const list = resolveListMarker(rawList, currentList || resumeList);
      if (list) {
        if (nestedContent && nestedParentX !== null && line.x <= nestedParentX + 3) {
          nestedContent = false;
          nestedParentX = null;
        }
        flushParagraph();
        const baseDepth = line.list
          ? Math.min(3, Math.max(0, line.listLevel ?? 0))
          : Math.min(3, Math.max(0, Math.round((line.x - minX) / Math.max(bodySize * 1.5, 8)) - 1));
        const hadContext = currentList ? Boolean(currentList.fromContext) : Boolean(resumeList);
        const resolved = inferListDepth(baseDepth, list, currentList, resumeList);
        const depth = resolved.depth;
        const stack = resolved.stack;
        const listFamily = resolved.family;
        resumeList = null;
        const marker = list.kind === 'ol' ? list.marker : '-';
        let itemContent;
        if (line.list) {
          itemContent = line.formatted || clean(line.text);
        } else {
          const formatted = line.formatted || clean(line.text);
          const prefix = line.text.slice(0, line.text.length - list.text.length);
          const prefixCore = prefix.trim();
          if (prefixCore && formatted.startsWith(`**${prefixCore}**`)) {
            const content = formatted.slice(`**${prefixCore}**`.length).trim();
            itemContent = content.startsWith('**') ? content : `**${content}**`;
          } else if (/^\d+\.$/.test(prefixCore) && formatted.startsWith(`**${prefixCore}`) && formatted.endsWith('**')) {
            const content = formatted.slice(2, -2).slice(prefixCore.length).trim();
            itemContent = `**${content}**`;
          } else {
            itemContent = prefix && formatted.startsWith(prefix)
              ? formatted.slice(prefix.length).trim()
              : clean(list.text);
          }
        }
        const indent = nestedContent ? '    '.repeat(depth + 1) : '    '.repeat(depth);
        lines.push(`${indent}${marker} ${itemContent}`);
        const markerToken = /^(?:[A-Za-z]|\d+)[.)、）]$|^[（(](?:[A-Za-z]|\d+)[)）]$|^[-*+•·▪◦●○■□◆◇※]$/.test(String(line.firstToken ?? '').trim());
        const continuationX = !line.list && markerToken
          ? line.firstGapEndX ?? (line.cellX && line.cellX.length > 1 ? line.cellX[1] : null)
          : null;
        while (implicitStack.length && implicitStack[implicitStack.length - 1].x > line.x + 4) implicitStack.pop();
        const implicitTop = implicitStack[implicitStack.length - 1];
        if (!implicitTop || line.x > implicitTop.x + 4) implicitStack.push({ x: line.x, depth, implicit: Boolean(line.implicitBullet) });
        else { implicitTop.depth = depth; implicitTop.x = line.x; implicitTop.implicit = Boolean(line.implicitBullet); }
        currentList = {
          index: lines.length - 1,
          x: line.x,
          y: line.y,
          implicitBullet: Boolean(line.implicitBullet),
          implicitLabelOnly: Boolean(line.implicitLabelOnly),
          implicitSibling: Boolean(line.implicitSibling),
          fontSize: line.fontSize,
          continuationX,
          marked: Boolean(line.list),
          noContinue: !list && /^\*\*[^*]+\*\*$/.test(String(line.formatted || '').trim()),
          plain: line.text,
          depth,
          baseDepth,
          family: listFamily,
          stack,
          fromContext: hadContext,
        };
        previous = line;
        continue;
      }

      if (line.cells.length >= 2 && i + 1 < content.length && content[i + 1].type === 'line') {
        const aligned = alignedPlaceholderTable(line, content[i + 1].line);
        if (aligned) {
          flushParagraph();
          if (currentList) {
            lines.push('');
            currentList = null;
            resumeList = null;
          }
          const indent = nestedContent ? '    ' : '';
          lines.push(tableMarkdown(aligned).split('\n').map(row => `${indent}${row}`).join('\n'));
          lines.push('');
          previous = content[i + 1].line;
          i += 1;
          continue;
        }
      }

      if (line.cells.length >= 2) {
        const rows = [line];
        let j = i + 1;
        while (j < content.length) {
          const nextEntry = content[j];
          if (nextEntry.type !== 'line') break;
          const next = nextEntry.line;
          if (next.fontSize >= bodySize * 1.15 || next.cells.length < 2 || listMarker(next.text)) break;
          const gap = rows[rows.length - 1].y - next.y;
          if (gap > Math.max(next.fontSize, bodySize) * 2.5) break;
          rows.push(next);
          j += 1;
        }
        const schematic = rows.some(row =>
          row.cells.length >= 3 &&
          row.cells.filter(cell => cell.length <= 1).length >= row.cells.length * 0.6
        ) && rows.some(row => row.cells.length !== rows[0].cells.length);
        const matrix = schematic ? null : normalizeTable(rows);
        if (matrix) {
          flushParagraph();
          if (currentList) {
            lines.push('');
            currentList = null;
            resumeList = null;
          }
          lines.push(tableMarkdown(matrix));
          lines.push('');
          i = j - 1;
          previous = rows[rows.length - 1];
          continue;
        }
      }

      const clauseStartAtMargin = /^\d+\.\d+(?:\.\d+)*\s/.test(clean(line.text)) && line.x <= minX + 3 && !/[；;。]$/.test(clean(line.text));
      if (currentList && clauseStartAtMargin) {
        flushParagraph();
        lines.push('');
        currentList = null;
        resumeList = null;
        paragraphIndent = '';
      }
      const listSentenceEnd = currentList ? /[。；;！？!?]$/.test(currentList.plain.trim()) : false;
      const shortCnHeading = Boolean(currentList && currentList.family === 'cn-paren' && currentList.plain.trim().length <= 18);
      const leftHanging = Boolean(currentList && line.x <= currentList.x - 2);
      const leftHangingContinuation = Boolean(leftHanging && line.x <= minX + 3);
      const noteLine = /^(?:注|Note)\s*\d*\s*[：:]/i.test(clean(line.text));
      const noteHeading = NOTE_ONLY_RE.test(clean(line.text).trim());
      const noteStart = NOTE_START_RE.test(clean(line.text).trim());
      const boldLine = String(line.formatted || '').trim().startsWith('**');
      const previousListItem = currentList ? String(lines[currentList.index] ?? '').trim() : '';
      const colonBreak = Boolean(currentList && Math.abs(line.x - currentList.x) <= 3 && /[：:]$/.test(previousListItem));
      if (
        currentList &&
        !noteLine &&
        !noteStart &&
        (!boldLine || (leftHangingContinuation && !listSentenceEnd)) &&
        !shortCnHeading &&
        !colonBreak &&
        !isSchematicLine(clean(line.text)) &&
        !currentList.noContinue &&
        (!listSentenceEnd || leftHangingContinuation) &&
        previous &&
        previous.y - line.y <= Math.max(previous.fontSize, line.fontSize) * 2.5 &&
        (currentList.marked
          ? (Math.abs(line.x - currentList.x) <= 3 || leftHangingContinuation)
          : currentList.continuationX !== null
            ? Math.abs(line.x - currentList.continuationX) <= 4 ||
              line.x <= currentList.x - 2 ||
              (line.x > currentList.x && line.x <= currentList.x + line.fontSize * 2.5)
            : line.x <= currentList.x - 2 ||
              (line.x > currentList.x && line.x <= currentList.x + line.fontSize * 2.5) ||
              (Math.abs(line.x - currentList.x) <= 3 && !listSentenceEnd && currentList.plain.length >= 12))
      ) {
        const nextFormatted = line.formatted || line.text;
        const joined = joinLines(lines[currentList.index], nextFormatted);
        lines[currentList.index] = joined.replace(/\*\*\*\*/g, '');
        currentList.plain = joinLines(currentList.plain, line.text);
        currentList.y = line.y;
        previous = line;
        continue;
      }
      if (!currentList && resumeList) {
        const boldHeadingOnly = /^(?:\*\*[^*]+\*\*\s*)+$/.test(String(line.formatted || '').trim());
        if (boldLine && !noteHeading && boldHeadingOnly) {
          resumeList = null;
          paragraphIndent = '';
        } else {
          paragraphIndent = resumeList.paragraphIndent ?? '    '.repeat((resumeList.depth ?? 0) + 1);
        }
      }
      if (currentList) {
        if (noteHeading) {
          const next = nextListMarker(i + 1, currentList);
                              const continuesSub = Boolean(
            next &&
            next.family === currentList.family &&
            next.number > 1 &&
            (currentList.depth ?? 0) > 0
          );
          if (continuesSub) {
            paragraphIndent = '    '.repeat((currentList.depth ?? 0) + 1);
            resumeList = currentList;
          } else {
            const keepCurrent = !next && (currentList.depth ?? 0) > 0;
            const stack = currentList.stack ? [...currentList.stack] : [];
            const parentDepth = keepCurrent
              ? (currentList.depth ?? 0)
              : (stack.length >= 2 ? stack[stack.length - 2].depth : (currentList.depth ?? 0));
            const parentStack = keepCurrent
              ? stack
              : (stack.length >= 2 ? stack.slice(0, -1) : stack);
            const parentEntry = parentStack[parentStack.length - 1] || { family: currentList.family, depth: parentDepth };
            paragraphIndent = '    '.repeat(parentDepth + 1);
            resumeList = { ...currentList, depth: parentDepth, family: parentEntry.family, stack: parentStack };
          }
          if (next) {
            const predicted = inferListDepth(
              next.baseDepth ?? 0,
              { kind: 'ol', family: next.family, number: next.number },
              null,
              resumeList
            );
            paragraphIndent = '    '.repeat(predicted.depth);
            if (resumeList) resumeList = { ...resumeList, paragraphIndent };
          }
        } else {
          const boldHeading = /^(?:\*\*[^*]+\*\*\s*)+$/.test(String(line.formatted || '').trim()) && !noteStart;
          if (boldHeading) {
            nestedContent = false;
            nestedParentX = null;
          }
          const outdented = line.x < currentList.x - 2;
          const sameLevel = !outdented && line.x <= currentList.x + 3;
          const listEnded = sameLevel && !noteLine && !noteStart && !boldLine &&
            /[。；;！？!?]$/.test(currentList.plain.trim());
          const staysInside = !boldHeading && !outdented && !sameLevel && line.x >= currentList.x - 1 && line.x <= currentList.x + line.fontSize * 4 && (currentList.depth ?? 0) > 0;
          const targetDepth = outdented
            ? (currentList.depth ?? 0)
            : (currentList.depth ?? 0) + 1;
          const resume = !boldHeading && !listEnded && (willResumeList(currentList, i + 1) || staysInside || sameLevel || outdented);
          const indent = '    '.repeat(targetDepth);
          resumeList = resume ? { ...currentList, paragraphIndent: indent } : null;
          paragraphIndent = resume ? indent : '';
        }
        lines.push('');
        currentList = null;
      }

      if (!currentList && String(line.formatted || '').trim().startsWith('**')) {
        nestedContent = false;
        nestedParentX = null;
      }
      if (previous) {
        const gap = previous.y - line.y;
        const previousText = String(previous.text ?? '').trim();
        const currentText = String(line.text ?? '').trim();
        const indentBreak = line.x > previous.x + Math.max(previous.fontSize, line.fontSize) * 0.8;
        const noteLine = /^(?:注|Note)\s*\d*\s*[：:]/i;
        const noteStart = NOTE_START_RE;
        const currentFormatted = String(line.formatted || line.text).trim();
        const previousFormatted = String(previous.formatted || '').trim();
        if (gap > Math.max(previous.fontSize, line.fontSize) * 2.5) flushParagraph();
        else if (indentBreak) flushParagraph();
        else if (isSchematicLine(previousText) || isSchematicLine(currentText)) flushParagraph();
        else if (noteLine.test(previousText) || noteLine.test(currentText)) flushParagraph();
        else if (NOTE_ONLY_RE.test(previousText)) flushParagraph();
        else if (noteStart.test(currentText)) flushParagraph();
        else if (/[。！？；：.!?;:]$/.test(previousText) && currentFormatted.startsWith('**')) flushParagraph();
        else if (previousFormatted.startsWith('**') && currentFormatted.startsWith('**') && /^\d+[A-Z]/.test(currentText)) flushParagraph();
        else if (line.x > minX + Math.max(bodySize * 1.5, 12) && previous.x > minX + Math.max(bodySize * 1.5, 12)) flushParagraph();
        else if (/[：:]$/.test(previousText) && currentText.length <= 30 && /[：:]$/.test(currentText)) flushParagraph();
        else if (currentText.length <= 8 && /[：:]$/.test(currentText) && !/[：:]$/.test(previousText)) flushParagraph();
        else if (/^\d+(?:\.\d+)*\s/.test(currentText) && /[。；;！？.!?]$/.test(previousText)) flushParagraph();
        else if (/^(?:附表[一二三四五六七八九十]+[：:]|表\s*[A-Z]\.\d+\s|附录\s*[A-Z])/.test(currentText)) flushParagraph();
      }
      appendParagraph(line);
      previous = line;
    }
  }
  flushParagraph();
  if (lines.length > 0 && lines[lines.length - 1] !== '') lines.push('');

  const flatLines = lines.flatMap(line => String(line).includes('\n') ? String(line).split('\n') : [line]);
  const mergedLines = mergeAdjacentTables(flatLines);
  let body = mergedLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const title = titleLines.size > 0
    ? clean(displayTitle)
    : clean(options.title) || (body.match(/^#\s+(.+)$/m) || [])[1] || clean(sourceName.replace(/\.[^.]+$/, '')) || '文档';
  body = body.replace(/([\u3400-\u9fff])\*\* \*\*([\u3400-\u9fff])/g, '$1$2');
  const definitions = (options.footnotes || [])
    .map(item => `[^${item.num}]: ${item.text}`)
    .join('\n\n');
  if (definitions) body = `${body}\n\n${definitions}`;
  const meta = [
    '---',
    `title: ${title}`,
    sourceName ? `source: ${sourceName}` : null,
    options.converted ? `converted: ${options.converted}` : null,
    'truth_source: markdown',
    '---',
    '',
  ].filter(value => value !== null);
  return `${meta.join('\n')}\n${body}\n`;
}
