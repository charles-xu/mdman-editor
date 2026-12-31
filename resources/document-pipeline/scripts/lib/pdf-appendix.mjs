/** Reconstruct landscape appendix tables from PDF stroke grid lines. */
import { buildLines } from './pdf-layout.mjs';
import { cleanText } from './pdf-text.mjs';

const CJK = /[\u3400-\u9fff]/;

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

export function extractStrokeLines(opList, OPS) {
  if (!opList || !OPS) return [];
  const horizontal = [];
  const vertical = [];
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const addSegment = (x1, y1, x2, y2) => {
    const p1 = [ctm[0] * x1 + ctm[2] * y1 + ctm[4], ctm[1] * x1 + ctm[3] * y1 + ctm[5]];
    const p2 = [ctm[0] * x2 + ctm[2] * y2 + ctm[4], ctm[1] * x2 + ctm[3] * y2 + ctm[5]];
    if (Math.abs(p1[1] - p2[1]) <= 1 && Math.abs(p1[0] - p2[0]) > 5) {
      horizontal.push({ x0: Math.min(p1[0], p2[0]), x1: Math.max(p1[0], p2[0]), y: (p1[1] + p2[1]) / 2 });
    } else if (Math.abs(p1[0] - p2[0]) <= 1 && Math.abs(p1[1] - p2[1]) > 5) {
      vertical.push({ x: (p1[0] + p2[0]) / 2, y0: Math.min(p1[1], p2[1]), y1: Math.max(p1[1], p2[1]) });
    }
  };
  for (let i = 0; i < opList.fnArray.length; i += 1) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];
    if (fn === OPS.save) {
      stack.push(ctm);
      continue;
    }
    if (fn === OPS.restore) {
      ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      continue;
    }
    if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
      ctm = multiply(ctm, args);
      continue;
    }
    if (fn !== OPS.constructPath || opList.fnArray[i + 1] !== OPS.stroke) continue;
    const pathOps = args?.[0];
    const coords = args?.[1];
    if (!Array.isArray(pathOps) || !Array.isArray(coords)) continue;
    if (pathOps.length === 2 && pathOps[0] === 13 && pathOps[1] === 14 && coords.length >= 4) {
      addSegment(coords[0], coords[1], coords[2], coords[3]);
    } else if (pathOps.length === 1 && pathOps[0] === 19 && coords.length >= 4) {
      const [x, y, w, h] = coords;
      addSegment(x, y, x + w, y);
      addSegment(x, y + h, x + w, y + h);
      addSegment(x, y, x, y + h);
      addSegment(x + w, y, x + w, y + h);
    }
  }
  return { horizontal, vertical };
}

function uniqueSorted(values, tolerance = 2) {
  const sorted = [...values].sort((a, b) => a - b);
  const out = [];
  for (const value of sorted) {
    if (out.length === 0 || Math.abs(value - out[out.length - 1]) > tolerance) out.push(value);
    else out[out.length - 1] = (out[out.length - 1] + value) / 2;
  }
  return out;
}

function joinItems(items) {
  const sorted = [...items].sort((a, b) => (a.pageOrder ?? 0) - (b.pageOrder ?? 0) || b.y - a.y || a.x - b.x);
  const lines = [];
  for (const item of sorted) {
    const last = lines[lines.length - 1];
    if (last && (last.pageOrder ?? 0) === (item.pageOrder ?? 0) && Math.abs(last.y - item.y) <= Math.max(1.5, item.fontSize * 0.4)) {
      last.items.push(item);
      last.y = last.items.reduce((sum, entry) => sum + entry.y, 0) / last.items.length;
    } else {
      lines.push({ y: item.y, pageOrder: item.pageOrder ?? 0, items: [item] });
    }
  }
  const rendered = [];
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
    let text = '';
    let last = null;
    for (const item of line.items) {
      if (last) {
        const gap = item.x - (last.x + last.width);
        if (gap > Math.max(item.fontSize * 0.25, 1) && text && !CJK.test(text.slice(-1)) && !CJK.test(item.str[0])) text += ' ';
      }
      text += item.str;
      last = item;
    }
    const cleaned = cleanText(text);
    if (cleaned) rendered.push({ text: cleaned, y: line.y, fontSize: line.fontSize, pageOrder: line.pageOrder ?? 0 });
  }
  let result = '';
  let previous = null;
  for (const current of rendered) {
    const text = current.text;
    if (!result) result = text;
    else {
      const gap = previous ? previous.y - current.y : 0;
      const separated = previous && (previous.pageOrder !== current.pageOrder || gap > Math.max(previous.fontSize, current.fontSize) * 1.5);
      if (separated && !/[；。：:;]$/.test(result)) result += `；${text}`;
      else if (/^(?:\d+、|[a-z]\)|（\d+）|--)/.test(text) && !/[；。：:;]$/.test(result)) result += `；${text}`;
      else if (CJK.test(result.slice(-1)) || CJK.test(text[0]) || /[；。，：:;,.!?、]$/.test(result)) result += text;
      else result += ` ${text}`;
    }
    previous = current;
  }
  return result;
}

function groupByLines(items) {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const item of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - item.y) <= Math.max(1.5, item.fontSize * 0.4)) {
      last.items.push(item);
    } else {
      lines.push({ y: item.y, items: [item] });
    }
  }
  return lines;
}

function normalizeItems(page) {
  return (page.items ?? [])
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

function cellItems(items, x0, x1, y0, y1) {
  return items.filter(item => {
    const cx = item.x + Math.min(item.width, 20) / 2;
    return cx >= x0 && cx < x1 && item.y > y0 && item.y <= y1;
  });
}

function columnIndex(x, columns) {
  for (let i = 0; i < columns.length - 1; i += 1) {
    if (x >= columns[i] && x < columns[i + 1]) return i;
  }
  return -1;
}

function tableFromGrid(items, horizontal, vertical, pageWidth) {
  const mergedHorizontal = [];
  for (const line of [...horizontal].sort((a, b) => b.y - a.y)) {
    const last = mergedHorizontal[mergedHorizontal.length - 1];
    const disjoint = last && (line.x0 >= last.x1 - 1 || last.x0 >= line.x1 - 1);
    if (last && Math.abs(last.y - line.y) <= 1 && disjoint) {
      last.x0 = Math.min(last.x0, line.x0);
      last.x1 = Math.max(last.x1, line.x1);
      last.y = (last.y + line.y) / 2;
    } else {
      mergedHorizontal.push({ ...line });
    }
  }
  const fullWidth = mergedHorizontal.filter(line => line.x1 - line.x0 > pageWidth * 0.65);
  if (fullWidth.length < 2) return [];
  const groups = [];
  for (const line of fullWidth) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(last.x0 - line.x0) <= 4 && Math.abs(last.x1 - line.x1) <= 4) {
      last.lines.push(line);
    } else {
      groups.push({ x0: line.x0, x1: line.x1, lines: [line] });
    }
  }
  const tables = [];
  for (const group of groups) {
    if (group.lines.length < 2) continue;
    const ys = uniqueSorted(group.lines.map(line => line.y)).sort((a, b) => b - a);
    if (ys.length < 2) continue;
    const top = ys[0];
    const bottom = ys[ys.length - 1];
    const x0 = Math.min(...group.lines.map(line => line.x0));
    const x1 = Math.max(...group.lines.map(line => line.x1));
    const groupHeight = top - bottom;
    const inner = uniqueSorted(
      vertical
        .filter(v => {
          const overlap = Math.min(v.y1, top) - Math.max(v.y0, bottom);
          return overlap >= Math.max(4, groupHeight * 0.1) && v.x > x0 + 2 && v.x < x1 - 2;
        })
        .map(v => v.x)
    );
    const columns = [x0, ...inner.filter(x => x > x0 + 2 && x < x1 - 2), x1];
    if (columns.length < 2) continue;
    const digitStarts = items.filter(item => /^\d+$/.test(item.str.trim()) && item.x >= x0 && item.x < columns[1] && item.y > bottom && item.y < top);
    const intervals = [];
    for (let i = 0; i < ys.length - 1; i += 1) intervals.push([ys[i], ys[i + 1]]);
    const useRowStarts = digitStarts.length > 1 && (columns.length - 1 >= 4 || intervals.some(([yTop, yBottom]) => digitStarts.filter(start => start.y <= yTop && start.y > yBottom).length > 1));
    const matrix = [];
    if (useRowStarts) {
      const firstDigit = [...digitStarts].sort((a, b) => b.y - a.y)[0];
      const headerBottom = firstDigit.y + Math.max(2, firstDigit.fontSize * 0.5);
      const header = [];
      for (let c = 0; c < columns.length - 1; c += 1) {
        header.push(joinItems(cellItems(items, columns[c], columns[c + 1], headerBottom, ys[0])));
      }
      const rows = [];
      let current = null;
      const dataItems = items.filter(item => item.x >= columns[0] - 2 && item.x <= columns[columns.length - 1] + 2 && item.y > bottom && item.y <= headerBottom);
      for (const line of groupByLines(dataItems)) {
        const col0 = line.items.filter(item => columnIndex(item.x, columns) === 0);
        if (col0.length > 0 && /^\d+$/.test(joinItems(col0))) {
          current = { cells: columns.slice(0, -1).map(() => []) };
          rows.push(current);
        }
        if (!current) continue;
        for (const item of line.items) {
          const col = columnIndex(item.x, columns);
          if (col >= 0) current.cells[col].push(item);
        }
      }
      matrix.push(header, ...rows.map(row => row.cells.map(cell => joinItems(cell))));
    } else {
      for (let r = 0; r < ys.length - 1; r += 1) {
        const rowTop = ys[r];
        const rowBottom = ys[r + 1];
        const rowHeight = rowTop - rowBottom;
        const active = uniqueSorted(
          vertical
            .filter(v => {
              const overlap = Math.min(v.y1, rowTop) - Math.max(v.y0, rowBottom);
              return overlap >= Math.max(2, rowHeight * 0.4) && v.x > x0 + 2 && v.x < x1 - 2;
            })
            .map(v => v.x)
        ).filter(x => columns.some(boundary => Math.abs(boundary - x) <= 2));
        const row = columns.slice(0, -1).map(() => '');
        let startCol = 0;
        const splits = [...active.map(x => columns.findIndex(boundary => Math.abs(boundary - x) <= 2)).filter(i => i > 0), columns.length - 1];
        for (const endCol of splits) {
          if (endCol <= startCol) continue;
          const text = joinItems(cellItems(items, columns[startCol], columns[endCol], rowBottom, rowTop));
          row[startCol] = text;
          startCol = endCol;
        }
        matrix.push(row);
      }
    }
    if (matrix.length === 0) continue;
    if (matrix.every(row => row.every(cell => !cell))) continue;
    if (columns.length - 1 === 3 && matrix[0].filter(Boolean).length === 1) {
      matrix.unshift(['序号', '项目', '填写内容']);
    }
    tables.push({
      x0,
      x1,
      top,
      bottom,
      columns,
      matrix,
      rowStart: useRowStarts,
    });
  }
  return tables;
}

function joinRowCells(rows) {
  return rows.map(row => row.cells.map(cell => joinItems(cell)).join('\u0000'));
}

function extractRowStartTable(rawPages, pageIndexes, columns, boundsList) {
  const rows = [];
  let current = null;
  for (let index = 0; index < pageIndexes.length; index += 1) {
    const pageIndex = pageIndexes[index];
    const page = rawPages[pageIndex];
    const [topY, bottomY] = boundsList[index];
    const items = normalizeItems(page).filter(item =>
      item.x >= columns[0] - 2 && item.x <= columns[columns.length - 1] + 2 &&
      item.y > bottomY && item.y < topY
    ).map(item => ({ ...item, pageOrder: index }));
    for (const line of groupByLines(items)) {
      const col0 = line.items.filter(item => columnIndex(item.x, columns) === 0);
      if (col0.length > 0 && /^\d+$/.test(joinItems(col0))) {
        current = { number: joinItems(col0), cells: columns.slice(0, -1).map(() => []) };
        rows.push(current);
      }
      if (!current) continue;
      for (const item of line.items) {
        const col = columnIndex(item.x, columns);
        if (col >= 0) current.cells[col].push(item);
      }
    }
  }
  return rows.map(row => row.cells.map(cell => joinItems(cell)));
}

export function extractAppendixTables(rawPages) {
  const results = [];
  for (let pageIndex = 0; pageIndex < rawPages.length; pageIndex += 1) {
    const page = rawPages[pageIndex];
    if (!page || page.width <= page.height) continue;
    const lines = buildLines((page.items ?? []).map(item => ({ ...item, bold: false })));
    const caption = lines.find(line => /^(?:表\s*[A-Z]\.\d+\s|附表[一二三四五六七八九十]+[：:]?)/.test(line.text.trim()));
    if (!caption) continue;
    const captionY = caption.y;
    const strokes = page.strokeLines || { horizontal: [], vertical: [] };
    const horizontal = strokes.horizontal.filter(line => line.y < captionY - 2);
    const vertical = strokes.vertical;
    const items = normalizeItems(page);
    const tables = tableFromGrid(items, horizontal, vertical, page.width);
    if (tables.length === 0) continue;
    const pageResult = { pageNumber: page.number, tables: [], consumeBoxes: [] };
    for (const table of tables) {
      pageResult.tables.push(table);
      pageResult.consumeBoxes.push({ x0: table.x0, x1: table.x1, top: table.top, bottom: table.bottom });
    }
    // Merge a continuation page with the same column grid (appendix table spanning pages).
    const lastTable = tables[tables.length - 1];
    if (lastTable && lastTable.rowStart && lastTable.columns.length === 6) {
      const continuation = [];
      for (let next = pageIndex + 1; next < rawPages.length; next += 1) {
        const nextPage = rawPages[next];
        if (!nextPage || nextPage.width <= nextPage.height) break;
        const nextStrokes = nextPage.strokeLines || { horizontal: [], vertical: [] };
        const nextX = uniqueSorted(nextStrokes.vertical.filter(line => line.y1 - line.y0 > 30).map(line => line.x));
        const overlap = lastTable.columns.filter(x => nextX.some(v => Math.abs(v - x) <= 3)).length;
        if (overlap < lastTable.columns.length - 1) break;
        continuation.push(nextPage);
      }
      if (continuation.length > 0) {
        const firstNext = continuation[0];
        const nextHorizontal = firstNext.strokeLines.horizontal.filter(line => line.y < 520 && line.y > 300);
        const nextBottom = nextHorizontal.length > 0 ? Math.min(...nextHorizontal.map(line => line.y)) + 12 : 0;
        const nextTop = nextHorizontal.length > 0 ? Math.max(...nextHorizontal.map(line => line.y)) : 0;
        const headerBottom = lastTable.top - 12;
        const bounds = [[headerBottom, lastTable.bottom]];
        for (const contPage of continuation) {
          const contHorizontal = contPage.strokeLines.horizontal.filter(line => line.y < 520 && line.y > 300);
          const top = contHorizontal.length > 0 ? Math.max(...contHorizontal.map(line => line.y)) : nextTop;
          const bottom = contHorizontal.length > 0 ? Math.min(...contHorizontal.map(line => line.y)) + 12 : nextBottom;
          bounds.push([top, bottom]);
        }
        const rows = extractRowStartTable(rawPages, [pageIndex, ...continuation.map(p => rawPages.indexOf(p))], lastTable.columns, bounds);
        lastTable.matrix = [lastTable.matrix[0], ...rows];
        for (const contPage of continuation) {
          const contHorizontal = contPage.strokeLines.horizontal.filter(line => line.y < 520 && line.y > 300);
          if (contHorizontal.length === 0) continue;
          const top = Math.max(...contHorizontal.map(line => line.y));
          const bottom = Math.min(...contHorizontal.map(line => line.y)) + 12;
          results.push({ pageNumber: contPage.number, tables: [], consumeBoxes: [{ x0: lastTable.x0, x1: lastTable.x1, top, bottom }] });
        }
      }
    }
    results.push(pageResult);
  }
  return results;
}

function mergeHorizontalSegments(horizontal) {
  const merged = [];
  for (const line of [...horizontal].sort((a, b) => b.y - a.y)) {
    const last = merged[merged.length - 1];
    const disjoint = last && (line.x0 >= last.x1 - 1 || last.x0 >= line.x1 - 1);
    if (last && Math.abs(last.y - line.y) <= 1 && disjoint) {
      last.x0 = Math.min(last.x0, line.x0);
      last.x1 = Math.max(last.x1, line.x1);
      last.y = (last.y + line.y) / 2;
    } else {
      merged.push({ ...line });
    }
  }
  return merged;
}

function clusterVerticalLines(vertical) {
  const clusters = [];
  for (const line of vertical.filter(item => item.y1 - item.y0 > 10)) {
    let placed = false;
    for (const cluster of clusters) {
      const overlap = Math.min(cluster.y1, line.y1) - Math.max(cluster.y0, line.y0);
      const shorter = Math.min(cluster.y1 - cluster.y0, line.y1 - line.y0);
      if (overlap > Math.max(4, shorter * 0.3)) {
        cluster.lines.push(line);
        cluster.y0 = Math.min(cluster.y0, line.y0);
        cluster.y1 = Math.max(cluster.y1, line.y1);
        placed = true;
        break;
      }
    }
    if (!placed) clusters.push({ y0: line.y0, y1: line.y1, lines: [line] });
  }
  return clusters;
}

/** Reconstruct stroked grid tables on portrait pages (guides, forms, etc.). */
export function extractPortraitGridTables(rawPages) {
  const results = [];
  for (const page of rawPages) {
    if (!page || page.width > page.height) continue;
    const strokes = page.strokeLines;
    if (!strokes || strokes.vertical.length < 2 || strokes.horizontal.length < 2) continue;
    const items = normalizeItems(page);
    const clusters = clusterVerticalLines(strokes.vertical);
    const tables = [];
    for (const cluster of clusters) {
      const columns = uniqueSorted(cluster.lines.map(line => line.x));
      if (columns.length < 2) continue;
      const x0 = columns[0];
      const x1 = columns[columns.length - 1];
      if (x1 - x0 < 40) continue;
      const mergedHorizontal = mergeHorizontalSegments(
        strokes.horizontal.filter(line => line.y >= cluster.y0 - 2 && line.y <= cluster.y1 + 2 && line.x1 > x0 - 5 && line.x0 < x1 + 5)
      );
      const horizontal = mergedHorizontal.filter(line => line.x1 - line.x0 >= (x1 - x0) * 0.75);
      const yValues = uniqueSorted([...horizontal.map(line => line.y), cluster.y0, cluster.y1]).sort((a, b) => b - a);
      if (yValues.length < 2) continue;
      const matrix = [];
      for (let r = 0; r < yValues.length - 1; r += 1) {
        const rowTop = yValues[r];
        const rowBottom = yValues[r + 1];
        const rowHeight = rowTop - rowBottom;
        if (rowHeight < 1) continue;
        const active = uniqueSorted(
          cluster.lines
            .filter(line => {
              const overlap = Math.min(line.y1, rowTop) - Math.max(line.y0, rowBottom);
              return overlap >= Math.max(2, rowHeight * 0.35);
            })
            .map(line => line.x)
        ).filter(x => columns.some(boundary => Math.abs(boundary - x) <= 2));
        const row = columns.slice(0, -1).map(() => '');
        const splitCols = [...active.map(x => columns.findIndex(boundary => Math.abs(boundary - x) <= 2)).filter(i => i > 0), columns.length - 1];
        let startCol = 0;
        for (const endCol of splitCols) {
          if (endCol <= startCol) continue;
          const cells = items.filter(item =>
            item.x >= columns[startCol] - 1 && item.x < columns[endCol] &&
            item.y > rowBottom - 1 && item.y <= rowTop + 1
          );
          row[startCol] = joinItems(cells);
          startCol = endCol;
        }
        if (row.some(Boolean)) matrix.push(row);
      }
      if (matrix.length === 0) continue;
      const top = Math.max(...yValues);
      const bottom = Math.min(...yValues);
      tables.push({ x0, x1, top, bottom, columns, matrix });
    }
    if (tables.length > 0) {
      results.push({
        pageNumber: page.number,
        tables,
        consumeBoxes: tables.map(table => ({ x0: table.x0, x1: table.x1, top: table.top, bottom: table.bottom })),
      });
    }
  }
  return results;
}
