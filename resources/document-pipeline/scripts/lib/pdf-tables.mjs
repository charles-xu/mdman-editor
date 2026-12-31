/** Reconstruct bordered tables from PDF cell clip rectangles. */
import { cleanText } from './pdf-text.mjs';

function multiply(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function collectClipRects(opList, pdfjs, pageWidth, pageHeight) {
  const ops = pdfjs.OPS;
  const rects = [];
  const seen = new Set();
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  for (let i = 0; i < opList.fnArray.length; i += 1) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];
    if (fn === ops.save) {
      stack.push(ctm);
      continue;
    }
    if (fn === ops.restore) {
      ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      continue;
    }
    if (fn === ops.transform && Array.isArray(args) && args.length >= 6) {
      ctm = multiply(ctm, args);
      continue;
    }
    if (fn !== ops.constructPath) continue;
    const next = opList.fnArray[i + 1];
    if (next !== ops.eoClip && next !== ops.clip) continue;
    const path = args?.[1];
    if (!Array.isArray(path) || path.length < 4) continue;
    const [x, y, w, h] = path;
    if (![x, y, w, h].every(Number.isFinite)) continue;
    if (w < 8 || h < 8) continue;
    const points = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([px, py]) => [
      ctm[0] * px + ctm[2] * py + ctm[4],
      ctm[1] * px + ctm[3] * py + ctm[5],
    ]);
    const xs = points.map(point => point[0]);
    const ys = points.map(point => point[1]);
    const rx = Math.min(...xs);
    const ry = Math.min(...ys);
    const rw = Math.max(...xs) - rx;
    const rh = Math.max(...ys) - ry;
    if (rw >= pageWidth * 0.95 && rh >= pageHeight * 0.95) continue;
    if (rw * rh > pageWidth * pageHeight * 0.8) continue;
    const key = [rx, ry, rw, rh].map(value => Math.round(value * 10) / 10).join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    rects.push({ x: rx, y: ry, w: rw, h: rh });
  }
  return rects;
}

function normalizeItems(items) {
  return (items ?? [])
    .filter(item => item && typeof item.str === 'string' && item.str.trim().length > 0)
    .map(item => {
      const t = Array.isArray(item.transform) ? item.transform : [12, 0, 0, 12, 0, 0];
      return {
        str: item.str,
        x: Number(t[4]) || 0,
        y: Number(t[5]) || 0,
        width: Math.max(0, Number(item.width) || 0),
        fontSize: Math.max(1, Number(item.height) || Math.hypot(Number(t[2]) || 0, Number(t[3]) || 0) || 12),
      };
    });
}

function joinCell(items) {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const item of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - item.y) <= Math.max(last.fontSize, item.fontSize) * 0.5) {
      last.items.push(item);
      last.fontSize = Math.max(last.fontSize, item.fontSize);
    } else {
      lines.push({ y: item.y, fontSize: item.fontSize, items: [item] });
    }
  }
  const parts = [];
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
    let text = '';
    let last = null;
    for (const item of line.items) {
      if (last) {
        const gap = item.x - (last.x + last.width);
        if (gap > Math.max(last.fontSize * 0.25, 1)) text += ' ';
      }
      text += item.str;
      last = item;
    }
    if (text.trim()) parts.push(text.trim());
  }
  return cleanText(parts.join(' '));
}

function connectedComponents(rects) {
  const parent = rects.map((_, index) => index);
  const find = index => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  for (let i = 0; i < rects.length; i += 1) {
    const a = rects[i];
    for (let j = i + 1; j < rects.length; j += 1) {
      const b = rects[j];
      const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      const gapX = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w));
      const gapY = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h));
      const horizontal = gapX <= 4 && overlapY > 1;
      const sameRow = gapX <= 250 && overlapY > Math.min(a.h, b.h) * 0.5;
      const vertical = gapY <= 4 && overlapX > 1;
      if (horizontal || sameRow || vertical) union(i, j);
    }
  }
  const groups = new Map();
  rects.forEach((rect, index) => {
    const root = find(index);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(rect);
  });
  return [...groups.values()];
}

function uniqueBounds(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const out = [];
  for (const value of sorted) {
    if (out.length === 0 || Math.abs(value - out[out.length - 1]) > 2) out.push(value);
  }
  return out;
}

function cellBounds(cells) {
  const xs = uniqueBounds(cells.flatMap(cell => [cell.x, cell.x + cell.w]));
  const ys = uniqueBounds(cells.flatMap(cell => [cell.y, cell.y + cell.h]));
  return { xs, ys };
}

function buildTable(cells, items) {
  const { xs, ys } = cellBounds(cells);
  if (xs.length < 3 || ys.length < 3) return null;
  const rows = ys.length - 1;
  const cols = xs.length - 1;
  if (rows > 100 || cols > 20) return null;
  const grid = Array.from({ length: rows }, () => Array(cols).fill(''));
  const present = Array.from({ length: rows }, () => Array(cols).fill(false));
  const rowCounts = Array(rows).fill(0);
  const rowMinX = Array(rows).fill(Infinity);
  const rowMaxX = Array(rows).fill(-Infinity);
  const assigned = cells.map(() => []);
  for (const item of items) {
    const centerX = item.x + item.width / 2;
    const cellIndex = cells.findIndex(rect =>
      centerX >= rect.x &&
      centerX <= rect.x + rect.w &&
      item.y >= rect.y - 1 &&
      item.y <= rect.y + rect.h + 1
    );
    if (cellIndex >= 0) assigned[cellIndex].push(item);
  }
  const nearestIndex = (values, target) => {
    let best = 0;
    let distance = Infinity;
    for (let i = 0; i < values.length; i += 1) {
      const d = Math.abs(values[i] - target);
      if (d < distance) {
        distance = d;
        best = i;
      }
    }
    return best;
  };
  for (let i = 0; i < cells.length; i += 1) {
    const cell = cells[i];
    const col = Math.min(cols - 1, nearestIndex(xs, cell.x));
    const colEnd = Math.max(col, Math.min(cols - 1, nearestIndex(xs, cell.x + cell.w) - 1));
    const rowBottom = Math.min(rows - 1, nearestIndex(ys, cell.y));
    const rowTop = Math.max(rowBottom, Math.min(rows - 1, nearestIndex(ys, cell.y + cell.h) - 1));
    const text = joinCell(assigned[i]);
    for (let r = rowBottom; r <= rowTop; r += 1) {
      rowCounts[r] += 1;
      rowMinX[r] = Math.min(rowMinX[r], cell.x);
      rowMaxX[r] = Math.max(rowMaxX[r], cell.x + cell.w);
    }
    for (let r = rowBottom; r <= rowTop; r += 1) {
      for (let c = col; c <= colEnd; c += 1) {
        present[r][c] = true;
        if (r === rowTop && c === col) grid[r][c] = text;
        else if (r === rowTop) grid[r][c] = '←';
        else if (c === col) grid[r][c] = '↑';
        else grid[r][c] = '↖';
      }
    }
  }
  grid.reverse();
  present.reverse();
  rowCounts.reverse();
  rowMinX.reverse();
  rowMaxX.reverse();
  for (let r = 1; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      if (!present[r][c] && grid[r - 1][c] && !grid[r][c]) grid[r][c] = '↑';
    }
  }
  const tableWidth = xs[xs.length - 1] - xs[0];
  let start = 0;
  while (start < rows && rowCounts[start] < 2 && (rowMaxX[start] - rowMinX[start]) >= tableWidth * 0.85) start += 1;
  const end = rows - 1;
  if (end - start + 1 < 2) return null;
  const matrix = [];
  const presentMatrix = [];
  for (let r = start; r <= end; r += 1) {
    if (!grid[r].some(Boolean)) continue;
    matrix.push(grid[r]);
    presentMatrix.push(present[r]);
  }
  if (matrix.length < 2) return null;
  const ysTopDown = [...ys].reverse();
  return { matrix, present: presentMatrix, columns: xs.slice(0, -1), top: ysTopDown[start], bottom: ysTopDown[end + 1] };
}

/** Extract bordered tables from clip rectangles and their text items. */
export function extractPageTables(opList, pdfjs, items, pageWidth, pageHeight) {
  if (!opList) return [];
  const rects = collectClipRects(opList, pdfjs, pageWidth, pageHeight);
  if (rects.length === 0) return [];
  const normalized = normalizeItems(items);
  const tables = [];
  for (const component of connectedComponents(rects)) {
    if (component.length < 2) continue;
    const built = buildTable(component, normalized);
    if (!built) continue;
    const x0 = Math.min(...component.map(cell => cell.x));
    const x1 = Math.max(...component.map(cell => cell.x + cell.w));
    tables.push({ x0, x1, top: built.top, bottom: built.bottom, columns: built.columns, matrix: built.matrix, present: built.present });
  }
  return tables;
}

/** Remove text lines that belong to an extracted bordered table. */
export function consumeTableLines(lines, tables) {
  if (tables.length === 0) return lines;
  return lines.filter(line => !tables.some(table =>
    line.y >= table.bottom - 2 &&
    line.y <= table.top + 2 &&
    line.x >= table.x0 - 2 &&
    line.x <= table.x1 + 2
  ));
}
