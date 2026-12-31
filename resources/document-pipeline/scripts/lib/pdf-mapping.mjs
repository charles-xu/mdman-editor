/** Reconstruct borderless multi-column mapping tables from positioned PDF text items. */
import { cleanText } from './pdf-text.mjs';

const CJK = /[\u3400-\u9fff]/;
const CN_HEADER = ['安全风险', '技术应对措施', '综合治理措施'];
const EN_HEADER = ['Safety risks', 'Technological', 'measures', 'Comprehensive', 'governance'];

function joinCell(previous, next) {
  const left = cleanText(previous);
  const right = cleanText(next);
  if (!left) return right;
  if (!right) return left;
  if (/[\u2010-\u2015-]$/.test(left) && /^[a-z]/.test(right)) return left.slice(0, -1) + right;
  if (CJK.test(left.slice(-1)) || CJK.test(right[0])) return left + right;
  return `${left} ${right}`;
}

function joinItems(items) {
  let text = '';
  for (const item of items.sort((a, b) => a.x - b.x)) text = joinCell(text, item.text);
  return cleanText(text);
}

function joinRef(items) {
  const raw = items.sort((a, b) => a.x - b.x).map(item => item.text).join('');
  let normalized = cleanText(raw)
    .replace(/(\d)\s*\.\s*(?=\d)/g, '$1.')
    .replace(/\s*\(/g, ' (')
    .replace(/\(\s*/g, '(')
    .replace(/\s*\)/g, ')');
  if (normalized.includes('(') && normalized.includes('）')) normalized = normalized.replace(/）/g, ')');
  if (normalized.includes('（') && normalized.includes(')')) normalized = normalized.replace(/（/g, '(');
  const match = /^(\d+(?:\.\d+)+)\s*(.*)$/.exec(normalized);
  return match ? cleanText(`${match[1]} ${match[2]}`) : normalized;
}

function normalizeItems(page) {
  const margin = page.height * 0.06;
  const top = page.height * 0.9;
  return (page.items ?? [])
    .filter(item => item && typeof item.str === 'string' && item.str.trim().length > 0)
    .map(item => {
      const transform = Array.isArray(item.transform) ? item.transform : [12, 0, 0, 12, 0, 0];
      const fontSize = Math.max(1, Number(item.height) || Math.hypot(Number(transform[2]) || 0, Number(transform[3]) || 0) || 12);
      return {
        text: cleanText(item.str),
        x: Number(transform[4]) || 0,
        y: Number(transform[5]) || 0,
        width: Math.max(0, Number(item.width) || 0),
        fontSize,
      };
    })
    .filter(item => item.text && item.y > margin && item.y < top);
}

function headerItems(page, options = {}) {
  const items = normalizeItems(page);
  const cnHeader = options.cnHeader ?? CN_HEADER;
  const enHeader = options.enHeader ?? EN_HEADER;
  const cnAnchors = options.cnAnchors ?? ['技术应对措施', '综合治理措施'];
  const enAnchors = options.enAnchors ?? ['Technological', 'Comprehensive'];
  const pick = (labels, language, anchorLabels) => {
    const anchor = items.find(item => anchorLabels.includes(item.text));
    if (!anchor) return null;
    const band = items.filter(item => labels.includes(item.text) && Math.abs(item.y - anchor.y) <= 40);
    if (!labels.every(label => band.some(item => item.text === label))) return null;
    return { items: band, language };
  };
  return pick(cnHeader, 'zh', cnAnchors)
    ?? pick(enHeader, 'en', enAnchors);
}

function clusterColumns(items) {
  const xs = items.map(item => Math.round(item.x * 10) / 10).sort((a, b) => a - b);
  const clusters = [];
  for (const x of xs) {
    const last = clusters[clusters.length - 1];
    if (last && x - last.max <= 20) {
      last.max = x;
      last.count += 1;
    } else {
      clusters.push({ min: x, max: x, count: 1 });
    }
  }
  while (clusters.length > 5) {
    let smallest = 0;
    for (let i = 1; i < clusters.length; i += 1) {
      if (clusters[i].count < clusters[smallest].count) smallest = i;
    }
    const cluster = clusters[smallest];
    const left = clusters[smallest - 1];
    const right = clusters[smallest + 1];
    const mergeLeft = left && (!right || cluster.min - left.max <= right.min - cluster.max);
    const target = mergeLeft ? left : right;
    if (!target) break;
    target.min = Math.min(target.min, cluster.min);
    target.max = Math.max(target.max, cluster.max);
    target.count += cluster.count;
    clusters.splice(smallest, 1);
  }
  if (clusters.length !== 5) return null;
  return clusters.map((cluster, index) => {
    const next = clusters[index + 1];
    return {
      min: cluster.min,
      max: cluster.max,
      lower: index === 0 ? -Infinity : (cluster.min + clusters[index - 1].max) / 2,
      upper: next ? (cluster.max + next.min) / 2 : Infinity,
    };
  });
}

function columnOf(x, columns) {
  return columns.findIndex(column => x >= column.lower && x <= column.upper);
}

function buildColumnLines(pageIndex, items, columns, options) {
  const byColumn = Array.from({ length: columns.length }, () => []);
  for (const item of items) {
    if (options.maxY !== undefined && item.y >= options.maxY) continue;
    if (options.minY !== undefined && item.y <= options.minY) continue;
    const col = columnOf(item.x, columns);
    if (col < 0) continue;
    byColumn[col].push(item);
  }
  return byColumn.map((columnItems, col) => {
    const sorted = [...columnItems].sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const item of sorted) {
      const last = lines[lines.length - 1];
      const tolerance = Math.max(1.5, item.fontSize * 0.4);
      if (last && Math.abs(last.y - item.y) <= tolerance) {
        last.items.push(item);
        last.fontSize = Math.max(last.fontSize, item.fontSize);
        last.y = last.items.reduce((sum, entry) => sum + entry.y, 0) / last.items.length;
      } else {
        lines.push({ pageIndex, col, y: item.y, fontSize: item.fontSize, items: [item] });
      }
    }
    return lines
      .map(line => ({
        pageIndex,
        col,
        y: line.y,
        fontSize: line.fontSize,
        text: col === 3 ? joinRef(line.items) : joinItems(line.items),
      }))
      .filter(line => line.text);
  });
}

function joinLines(lines, separator = ' ') {
  let text = '';
  for (const line of lines) {
    if (!text) text = line.text;
    else if (separator === ' ' && CJK.test(text.slice(-1))) text += line.text;
    else text = joinCell(text, line.text);
  }
  return cleanText(text);
}

function groupLinesByGap(lines, gapFactor) {
  const groups = [];
  for (const line of lines) {
    const last = groups[groups.length - 1];
    const lastLine = last?.lines[last.lines.length - 1];
    const gap = lastLine ? lastLine.y - line.y : Infinity;
    const threshold = lastLine
      ? Math.max(lastLine.fontSize, line.fontSize) * gapFactor
      : Infinity;
    if (!last || last.pageIndex !== line.pageIndex || gap > threshold) groups.push({ pageIndex: line.pageIndex, lines: [line] });
    else last.lines.push(line);
  }
  return groups.map(group => ({
    pageIndex: group.pageIndex,
    lines: group.lines,
    text: joinLines(group.lines),
  }));
}

function buildRiskRows(pageIndex, col3Lines, col4Lines) {
  const groups = [];
  for (const line of col3Lines) {
    const last = groups[groups.length - 1];
    const lastLine = last?.lines[last.lines.length - 1];
    const gap = lastLine ? lastLine.y - line.y : Infinity;
    const threshold = lastLine
      ? Math.max(lastLine.fontSize, line.fontSize) * 1.6
      : Infinity;
    if (!last || last.pageIndex !== pageIndex || gap > threshold) groups.push({ pageIndex, lines: [line] });
    else last.lines.push(line);
  }
  const rows = groups.map(group => {
    const ys = group.lines.map(line => line.y);
    const center = ys.reduce((sum, y) => sum + y, 0) / ys.length;
    return {
      pageIndex,
      y: center,
      fontSize: Math.max(...group.lines.map(line => line.fontSize)),
      text: joinLines(group.lines),
      refLines: [],
    };
  });
  for (const refLine of col4Lines) {
    let best = null;
    let distance = Infinity;
    for (const row of rows) {
      if (row.pageIndex !== refLine.pageIndex) continue;
      const d = Math.abs(row.y - refLine.y);
      if (d < distance) {
        distance = d;
        best = row;
      }
    }
    if (best && distance <= Math.max(12, best.fontSize * 2.2)) best.refLines.push(refLine);
  }
  for (const row of rows) row.ref = joinLines(row.refLines.sort((a, b) => b.y - a.y || a.x - b.x), ' ');
  return rows;
}

function refPrefix(ref) {
  const match = /(\d+(?:\.\d+)+)/.exec(ref || '');
  return match ? match[1] : '';
}

function buildGovernanceCells(col5Lines, language, expected) {
  const bullets = [];
  for (const line of col5Lines) {
    const bulletMatch = /^[·•]\s*(.*)$/.exec(line.text);
    if (bulletMatch) {
      bullets.push({
        pageIndex: line.pageIndex,
        startY: line.y,
        endY: line.y,
        fontSize: line.fontSize,
        text: bulletMatch[1],
      });
    } else if (bullets.length > 0) {
      const last = bullets[bullets.length - 1];
      last.text = joinCell(last.text, line.text);
      last.endY = line.y;
    }
  }
  const cells = [];
  for (const bullet of bullets) {
    const last = cells[cells.length - 1];
    const lastBullet = last?.[last.length - 1];
    const gap = lastBullet && lastBullet.pageIndex === bullet.pageIndex
      ? lastBullet.endY - bullet.startY
      : 0;
    if (!last || (lastBullet.pageIndex === bullet.pageIndex && gap > Math.max(35, bullet.fontSize * 3.2))) {
      cells.push([bullet]);
    } else {
      last.push(bullet);
    }
  }
  if (cells.length !== expected) return null;
  const separator = language === 'zh' ? '；' : '; ';
  return cells.map(cell => cleanText(cell.map(bullet => bullet.text).join(separator)));
}

function escapeCell(text) {
  return cleanText(text).replace(/\|/g, '\\|') || ' ';
}

function buildTableMarkdown(title, language, rows, mainBlocks, subBlocks, govCells, outputHeader) {
  const header = outputHeader ?? (language === 'zh'
    ? ['安全风险大类', '安全风险子类', '具体安全风险', '技术应对措施', '综合治理措施']
    : ['Safety risk category', 'Safety risk subcategory', 'Specific safety risk', 'Technological measures', 'Comprehensive governance measures']);
  const lines = [
    `| ${header.join(' | ')} |`,
    `|${header.map(() => '---').join('|')}|`,
  ];
  let lastMain = -1;
  let lastSub = -1;
  for (let subIndex = 0; subIndex < rows.length; subIndex += 1) {
    const group = rows[subIndex];
    const mainIndex = group.mainIndex;
    const subLabel = subBlocks[subIndex]?.text ?? '';
    const mainLabel = mainBlocks[mainIndex]?.text ?? '';
    for (let rowIndex = 0; rowIndex < group.rows.length; rowIndex += 1) {
      const row = group.rows[rowIndex];
      const firstMain = mainIndex !== lastMain;
      const firstSub = subIndex !== lastSub;
      const mainCell = firstMain ? mainLabel : '↑';
      const subCell = firstSub ? subLabel : '↑';
      const govCell = firstMain ? govCells[mainIndex] : '↑';
      lines.push(`| ${[mainCell, subCell, row.text, row.ref, govCell].map(escapeCell).join(' | ')} |`);
      lastMain = mainIndex;
      lastSub = subIndex;
    }
  }
  return title ? `${title}\n\n${lines.join('\n')}` : lines.join('\n');
}

function collectBlock(startIndex, rawPages, header, columns) {
  const page = rawPages[startIndex];
  const headerY = Math.min(...header.items.map(item => item.y));
  const headerTop = Math.max(...header.items.map(item => item.y));
  const startItems = normalizeItems(page).filter(item => item.y < headerY - 2);
  const titleLines = normalizeItems(page)
    .filter(item => item.y > headerTop + 2)
    .sort((a, b) => b.y - a.y || a.x - b.x)
    .reduce((groups, item) => {
      const last = groups[groups.length - 1];
      if (last && Math.abs(last.y - item.y) <= Math.max(1.5, item.fontSize * 0.4)) {
        last.items.push(item);
        last.y = last.items.reduce((sum, entry) => sum + entry.y, 0) / last.items.length;
      } else {
        groups.push({ y: item.y, items: [item] });
      }
      return groups;
    }, [])
    .map(group => joinItems(group.items));
  const title = cleanText(titleLines.join(' '));
  const pages = [{ pageIndex: startIndex, page, items: startItems }];
  const riskColumn = columns[2];
  for (let index = startIndex + 1; index < rawPages.length; index += 1) {
    const next = rawPages[index];
    const items = normalizeItems(next);
    if (items.some(item => item.fontSize >= 18)) break;
    const riskItems = items.filter(item => item.x >= riskColumn.min - 15 && item.x <= riskColumn.max + 15);
    if (riskItems.length < 4) break;
    pages.push({ pageIndex: index, page: next, items });
  }
  return { pages, title };
}

export function extractColumnTables(rawPages, options = {}) {
  const tables = [];
  for (let index = 0; index < rawPages.length; index += 1) {
    const page = rawPages[index];
    const header = headerItems(page, options);
    if (!header) continue;
    const headerY = Math.min(...header.items.map(item => item.y));
    const sampleItems = normalizeItems(page).filter(item => item.y < headerY - 2);
    const columns = clusterColumns(sampleItems);
    if (!columns) continue;
    const block = collectBlock(index, rawPages, header, columns);
    const pageData = block.pages.map(entry => ({
      pageIndex: entry.pageIndex,
      columns: buildColumnLines(entry.pageIndex, entry.items, columns, {}),
    }));
    const col1 = pageData.flatMap(entry => entry.columns[0]);
    const col2 = pageData.flatMap(entry => entry.columns[1]);
    const col3 = pageData.flatMap(entry => entry.columns[2]);
    const col4 = pageData.flatMap(entry => entry.columns[3]);
    const col5 = pageData.flatMap(entry => entry.columns[4]);
    const mainBlocks = groupLinesByGap(col1, 2.5);
    const subBlocks = groupLinesByGap(col2, 2.5);
    const rows = [];
    for (const entry of pageData) {
      rows.push(...buildRiskRows(entry.pageIndex, entry.columns[2], entry.columns[3]));
    }
    if (mainBlocks.length !== 3 || subBlocks.length < 1 || rows.length < 1) continue;
    const groups = [];
    let current = null;
    for (const row of rows) {
      const prefix = refPrefix(row.ref);
      if (!current || (prefix && current.prefix !== prefix)) {
        current = { prefix, rows: [] };
        groups.push(current);
      }
      current.rows.push(row);
    }
    if (groups.length !== subBlocks.length) continue;
    const mainPrefixes = [];
    for (const group of groups) {
      const mainPrefix = group.prefix.split('.').slice(0, 2).join('.');
      let mainIndex = mainPrefixes.indexOf(mainPrefix);
      if (mainIndex < 0) {
        mainIndex = mainPrefixes.length;
        mainPrefixes.push(mainPrefix);
      }
      group.mainIndex = mainIndex;
    }
    if (mainPrefixes.length !== mainBlocks.length) continue;
    const govCells = buildGovernanceCells(col5, header.language, mainBlocks.length);
    if (!govCells) continue;
    const outputHeader = header.language === 'zh' ? options.outputZhHeader : options.outputEnHeader;
    const markdown = buildTableMarkdown(block.title, header.language, groups, mainBlocks, subBlocks, govCells, outputHeader);
    tables.push({
      pages: block.pages.map(entry => entry.page.number),
      markdown,
    });
    index += block.pages.length - 1;
  }
  return tables;
}
