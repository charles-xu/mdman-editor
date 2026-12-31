/** Read a PDF with the vendored PDF.js runtime and reject unsupported inputs clearly. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildLines, buildMarkdown, bodyFontSize, isPartHeading } from './pdf-layout.mjs';
import { encodePng, extractPageImages, operatorListHasImage } from './pdf-images.mjs';
import { consumeTableLines, extractPageTables } from './pdf-tables.mjs';
import { isTocPage } from './pdf-toc.mjs';
import { extractHorizontalRules, extractListMarkers, extractPaintedBoldRuns, markPaintedBold } from './pdf-markers.mjs';
import { repairLetterSpacedItems } from './pdf-text.mjs';
import { extractColumnTables } from './pdf-mapping.mjs';
import { extractAppendixTables, extractPortraitGridTables, extractStrokeLines } from './pdf-appendix.mjs';
import { renderPdfRegions } from './pdf-render.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VENDOR_DIR = path.resolve(HERE, '../../vendor/pdfjs');

export class PdfImportError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = 'PdfImportError';
    this.kind = kind;
  }
}

function runtimePaths() {
  const vendorEntry = path.join(VENDOR_DIR, 'pdf.min.mjs');
  if (fs.existsSync(vendorEntry)) {
    return {
      entry: vendorEntry,
      worker: path.join(VENDOR_DIR, 'pdf.worker.min.mjs'),
      cmaps: path.join(VENDOR_DIR, 'cmaps'),
      fonts: path.join(VENDOR_DIR, 'standard_fonts'),
    };
  }
  const pkg = path.resolve(HERE, '../../../../node_modules/pdfjs-dist');
  return {
    entry: path.join(pkg, 'legacy/build/pdf.min.mjs'),
    worker: path.join(pkg, 'legacy/build/pdf.worker.min.mjs'),
    cmaps: path.join(pkg, 'cmaps'),
    fonts: path.join(pkg, 'standard_fonts'),
  };
}

let pdfjsPromise;
async function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const paths = runtimePaths();
      if (!fs.existsSync(paths.entry)) {
        throw new PdfImportError('unreadable', '内置 PDF 解析器缺失，请重装扩展。');
      }
      const pdfjs = await import(pathToFileURL(paths.entry).href);
      if (pdfjs.GlobalWorkerOptions && fs.existsSync(paths.worker)) {
        pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(paths.worker).href;
      }
      return { pdfjs, paths };
    })();
  }
  return pdfjsPromise;
}

function classifyLoadError(error) {
  const name = error && error.name ? error.name : '';
  const message = error && error.message ? error.message : String(error);
  if (name === 'PasswordException' || /password|encrypt/i.test(message)) {
    return new PdfImportError('encrypted', 'PDF 受密码保护或已加密，暂不支持导入；请先解除密码后另存。');
  }
  if (name === 'InvalidPDFException' || /invalid pdf|format error|corrupt/i.test(message)) {
    return new PdfImportError('unreadable', '无法读取 PDF：文件可能已损坏或不是标准 PDF。');
  }
  if (name === 'MissingPDFException' || /missing pdf|ENOENT|no such file/i.test(message)) {
    return new PdfImportError('unreadable', '找不到 PDF 文件，或文件已被移动/删除。');
  }
  return new PdfImportError('unreadable', `无法读取 PDF：${message.slice(0, 300)}`);
}

export function stripRepeatedFurniture(pages) {
  const normalize = text => text.replace(/\d+/g, '#').replace(/\s+/g, '').slice(0, 80);
  const pageNumber = PAGE_NUMBER_RE;
  const decorative = DECORATIVE_RE;
  const counts = new Map();
  for (const page of pages) {
    for (const line of page.lines) {
      if (line.text.length > 80) continue;
      const edge = line.y > page.height * 0.9 || line.y < page.height * 0.1;
      if (!edge) continue;
      const key = normalize(line.text);
      if (key.length >= 1) counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  const repeated = new Set([...counts].filter(([, count]) => count >= 2).map(([key]) => key));
  for (const page of pages) {
    const bodySize = page.bodySize ?? bodyFontSize(page.lines);
    page.lines = page.lines.filter(line => {
      if (line.text.length > 80) return true;
      const text = line.text.trim();
      if (/^[—–\-_=~·.．\s]{5,}$/.test(text)) return false;
      const edge = line.y > page.height * 0.9 || line.y < page.height * 0.1;
      if (pageNumber.test(text) && line.fontSize <= bodySize && line.y < page.height * 0.18) return false;
      if (!edge) return true;
      if (pageNumber.test(text) || decorative.test(text)) return false;
      if (/^\d+(?:\.\d+)+$/.test(text)) return true;
      return !repeated.has(normalize(line.text));
    });
  }
}

function joinFootnote(parts) {
  let text = parts[0] || '';
  for (const part of parts.slice(1)) {
    if (/[\u3400-\u9fff\u3000-\u303f]$/.test(text) || /^[\u3400-\u9fff\u3000-\u303f]/.test(part)) text += part;
    else text += ` ${part}`;
  }
  return text;
}

const PAGE_NUMBER_RE = /^(?:[-–—]?\s*(?:\d+|[ivxlcdm]+|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫⅰⅱⅲⅳⅴⅵⅶⅷⅸⅹⅺⅻ]+)\s*[-–—]?|\d+\s*\/\s*\d+|第\s*\d+\s*页(?:\s*共\s*\d+\s*页)?|page\s*\d+(?:\s*of\s*\d+)?)$/i;
const DECORATIVE_RE = /^[—–\-_=~·.．\s]{3,}$/;

function splitFootnotes(lines) {
  const bodySize = bodyFontSize(lines);
  const footnotes = [];
  const kept = [];
  const consumedY = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const match = /^(?:注|Note)\s*(\d+)\s*[：:]\s*(.*)$/i.exec(line.text.trim());
    if (!match || line.fontSize > bodySize * 0.9) {
      kept.push(line);
      continue;
    }
    const parts = [match[2]];
    const continuationLimit = Math.min(bodySize * 0.9, line.fontSize * 1.15 + 0.1);
    let j = i + 1;
    while (j < lines.length) {
      const nextText = lines[j].text.trim();
      if (lines[j].fontSize > continuationLimit) break;
      if (/^(?:注|Note)\s*\d+\s*[：:]/i.test(nextText)) break;
      if (PAGE_NUMBER_RE.test(nextText) || DECORATIVE_RE.test(nextText)) break;
      parts.push(nextText);
      j += 1;
    }
    for (let k = i; k < j; k += 1) consumedY.push(lines[k].y);
    footnotes.push({
      num: Number(match[1]),
      text: joinFootnote(parts),
      y: line.y,
      fontSize: line.fontSize,
    });
    i = j - 1;
  }
  return { kept, footnotes, consumedY };
}

export function findDiagramRegions(lines, bodySize, pageWidth, pageHeight, tables = []) {
  const inTable = line => tables.some(table =>
    line.y >= table.bottom - 2 &&
    line.y <= table.top + 2 &&
    line.x >= table.x0 - 2 &&
    line.x <= table.x1 + 2
  );
  const small = lines.filter(line => line.fontSize < bodySize * 0.7 && !inTable(line));
  if (small.length < 4) return [];
  const normal = lines.filter(line => line.fontSize >= bodySize * 0.7 && !inTable(line));
  const sorted = [...small].sort((a, b) => b.y - a.y);
  const groups = [];
  for (const line of sorted) {
    const last = groups[groups.length - 1];
    const separatedByText = last && normal.some(item => item.y < last.minY && item.y > line.y);
    if (!last || separatedByText) {
      groups.push({ lines: [line], minY: line.y, maxY: line.y });
    } else {
      last.lines.push(line);
      last.minY = Math.min(last.minY, line.y);
      last.maxY = Math.max(last.maxY, line.y);
    }
  }
  const regions = [];
  for (const group of groups) {
    if (group.lines.length < 4) continue;
    const chars = group.lines.reduce((sum, line) => sum + line.text.length, 0);
    if (chars < 20 || group.maxY - group.minY < bodySize * 2.5) continue;
    const above = normal.filter(line => line.y > group.maxY).sort((a, b) => a.y - b.y)[0];
    const below = normal.filter(line => line.y < group.minY).sort((a, b) => b.y - a.y)[0];
    const margin = bodySize * 1.5;
    const y1 = Math.min(group.maxY + margin, above ? above.y - 2 : pageHeight);
    const y0 = Math.max(group.minY - margin, below ? below.y + 2 : 0);
    const minX = Math.min(...group.lines.map(line => line.x));
    const maxX = Math.max(...group.lines.map(line => line.xEnd ?? line.x));
    const x0 = Math.max(0, Math.min(40, minX - margin));
    const x1 = Math.min(pageWidth, Math.max(pageWidth - 40, maxX + margin));
    if (y1 - y0 > bodySize) regions.push({ x0, y0, x1, y1 });
  }
  return regions;
}

export function mergeContinuationTables(pages) {
  for (let p = 1; p < pages.length; p += 1) {
    const cur = pages[p];
    const curTable = cur.tables?.[0];
    if (!curTable) continue;
    let prevIndex = p - 1;
    while (prevIndex >= 0 && !(pages[prevIndex].tables?.length > 0)) {
      const between = pages[prevIndex];
      if (between.lines.length > 0 || between.images.length > 0 || (between.rules?.length ?? 0) > 0) break;
      prevIndex -= 1;
    }
    if (prevIndex < 0) continue;
    const prev = pages[prevIndex];
    const prevTable = prev.tables?.[prev.tables.length - 1];
    if (!prevTable) continue;
    if (prevTable.bottom > prev.height * 0.25 || curTable.top < cur.height * 0.75) continue;
    if (cur.lines.some(line => line.y > curTable.top + 2)) continue;
    const prevHeader = prevTable.matrix[0] || [];
    const curHeader = curTable.matrix[0] || [];
    const sameHeader = JSON.stringify(curHeader) === JSON.stringify(prevHeader);
    const prevColumns = prevTable.columns || [];
    const curColumns = curTable.columns || [];
    if (prevColumns.length === 0 || curColumns.length === 0) continue;
    const prevColCount = prevTable.matrix[0]?.length ?? prevColumns.length;
    const mapping = curColumns.map(x => {
      let best = -1;
      let distance = Infinity;
      for (let i = 0; i < prevColumns.length; i += 1) {
        const d = Math.abs(prevColumns[i] - x);
        if (d < distance) {
          distance = d;
          best = i;
        }
      }
      return distance <= 6 ? best : -1;
    });
    if (mapping.some(index => index < 0)) continue;
    if (new Set(mapping).size !== mapping.length) continue;
    let startRow = sameHeader ? 1 : 0;
    while (startRow < curTable.matrix.length && curTable.matrix[startRow].filter(Boolean).length < 2) {
      const target = prevTable.matrix[prevTable.matrix.length - 1];
      const row = curTable.matrix[startRow];
      for (let c = 0; c < row.length; c += 1) {
        if (!row[c]) continue;
        const col = mapping[c];
        if (col < 0) continue;
        target[col] = target[col] ? `${target[col]} ${row[c]}` : row[c];
      }
      startRow += 1;
    }
    for (let r = startRow; r < curTable.matrix.length; r += 1) {
      const source = curTable.matrix[r];
      if ((source[0] || '').trim() === '↑') {
        const target = prevTable.matrix[prevTable.matrix.length - 1];
        for (let c = 0; c < source.length; c += 1) {
          const col = mapping[c];
          if (col < 0) continue;
          const value = (source[c] || '').trim();
          if (!value || value === '↑') continue;
          target[col] = target[col] ? `${target[col]} ${value}` : value;
        }
        continue;
      }
      const sourcePresent = curTable.present?.[r] || source.map(Boolean);
      const row = Array.from({ length: prevColCount }, () => '');
      const used = new Set();
      const above = prevTable.matrix[prevTable.matrix.length - 1];
      for (let c = 0; c < source.length; c += 1) {
        const col = mapping[c];
        if (col < 0) continue;
        used.add(col);
        if (source[c]) row[col] = source[c];
        else if (!sourcePresent[c] && above?.[col]) row[col] = '↑';
      }
      for (let c = 0; c < row.length; c += 1) {
        if (!used.has(c) && !row[c]) row[c] = '↑';
      }
      prevTable.matrix.push(row);
    }
    cur.tables.shift();
  }
}

export function filterWatermarkItems(items) {
  const rotated = items.filter(item => item.str && item.transform && Math.abs(item.transform[1]) > 0.01);
  if (rotated.length === 0) return items;
  const heights = items
    .filter(item => item.str && item.transform && Math.abs(item.transform[1]) <= 0.01)
    .map(item => Number(item.height) || Math.hypot(Number(item.transform[2]) || 0, Number(item.transform[3]) || 0) || 12)
    .sort((a, b) => a - b);
  const median = heights.length > 0 ? heights[Math.floor(heights.length / 2)] : 12;
  const drop = new Set();
  for (const item of rotated) {
    const height = Number(item.height) || Math.hypot(Number(item.transform[2]) || 0, Number(item.transform[3]) || 0) || 0;
    if (height > median * 1.4) drop.add(item);
  }
  return items.filter(item => !drop.has(item));
}

export async function extractPdf(file, options = {}) {
  if (!fs.existsSync(file)) throw new PdfImportError('unreadable', '找不到 PDF 文件，或文件已被移动/删除。');
  let data;
  try {
    data = fs.readFileSync(file);
  } catch (error) {
    const code = error && error.code ? error.code : 'read-failed';
    const hint = code === 'EACCES' || code === 'EPERM'
      ? '没有读取权限'
      : code === 'EBUSY'
        ? '文件正被其他程序占用'
        : (error && error.message) || String(error);
    throw new PdfImportError('unreadable', `无法读取 PDF（${code}）：${hint}。请检查权限或关闭占用它的程序。`);
  }
  if (data.length === 0) throw new PdfImportError('unreadable', 'PDF 文件为空。');
  const probe = data.subarray(0, Math.min(data.length, 8192));
  const transparentlyEncrypted =
    probe.includes(Buffer.from('E-SafeNet', 'latin1')) ||
    probe.includes(Buffer.from('E-SafeNet', 'utf16le')) ||
    probe.includes(Buffer.from('ESafeNet', 'latin1'));
  if (transparentlyEncrypted) {
    throw new PdfImportError(
      'protected',
      '文件被终端透明加密/安全软件（检测到 E-SafeNet 标记）包裹：PDF 阅读器在白名单里能打开，但 Node 读到的是密文。' +
      '请在安全软件里把 node.exe 加入白名单，或先用 PDF 阅读器打开后「另存为」一份明文 PDF 再导入。'
    );
  }
  if (!data.subarray(0, 1024).includes(Buffer.from('%PDF-'))) {
    throw new PdfImportError('unreadable', '不是有效的 PDF 文件（缺少 %PDF 文件头）。');
  }

  const { pdfjs, paths } = await loadPdfjs();
  let doc;
  try {
    doc = await pdfjs.getDocument({
      data: new Uint8Array(data),
      useWorkerFetch: false,
      isEvalSupported: false,
      disableFontFace: true,
      verbosity: 0,
      ...(fs.existsSync(paths.cmaps) ? { cMapUrl: paths.cmaps + path.sep, cMapPacked: true } : {}),
      ...(fs.existsSync(paths.fonts) ? { standardFontDataUrl: paths.fonts + path.sep } : {}),
    }).promise;
  } catch (error) {
    throw classifyLoadError(error);
  }

  try {
    let metadata = {};
    try {
      metadata = await doc.getMetadata();
    } catch {
      metadata = {};
    }
    const info = metadata.info || {};
    const encryptFilter = typeof info.EncryptFilterName === 'string' ? info.EncryptFilterName.trim() : '';
    if (info.IsEncrypted === true || info.Encrypted === true || encryptFilter.length > 0) {
      throw new PdfImportError('encrypted', 'PDF 受密码保护或已加密，暂不支持导入；请先解除密码后另存。');
    }
    if (!doc.numPages) throw new PdfImportError('unreadable', 'PDF 没有任何页面。');

    const pages = [];
    const rawPages = [];
    const allFootnotes = [];
    const imageOnlyPages = [];
    let totalChars = 0;
    let previousToc = false;
    for (let number = 1; number <= doc.numPages; number += 1) {
      let page;
      try {
        page = await doc.getPage(number);
      } catch (error) {
        throw classifyLoadError(error);
      }
      const viewport = page.getViewport({ scale: 1 });
      let opList = null;
      try {
        opList = await page.getOperatorList();
      } catch {
        opList = null;
      }
      const content = await page.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: true });
      const boldFonts = new Set();
      for (const name of Object.keys(content.styles || {})) {
        try {
          const font = page.commonObjs.get(name);
          if (font && typeof font.name === 'string' && /bold|black|heavy|semibold|demibold/i.test(font.name)) {
            boldFonts.add(name);
          }
        } catch {
          // Font metadata may not be resolved for every synthetic font.
        }
      }
      const styles = content.styles || {};
      const textItems = filterWatermarkItems(content.items.map(item => ({
        ...item,
        bold: boldFonts.has(item.fontName),
        monospace: styles[item.fontName]?.fontFamily === 'monospace',
      })));
      markPaintedBold(textItems, extractPaintedBoldRuns(opList, pdfjs));
      repairLetterSpacedItems(textItems, opList, pdfjs.OPS);
      rawPages.push({
        number,
        width: viewport.width,
        height: viewport.height,
        items: textItems,
        strokeLines: extractStrokeLines(opList, pdfjs.OPS),
      });
      const allLines = buildLines(textItems);
      const { kept: lines, footnotes, consumedY } = splitFootnotes(allLines);
      allFootnotes.push(...footnotes.map(item => ({ ...item, pageNumber: number })));
      const chars = lines.reduce((sum, line) => sum + line.text.replace(/\s+/g, '').length, 0);
      totalChars += chars;
      const markers = extractListMarkers(opList, pdfjs);
      for (const line of lines) {
        const marker = markers.find(candidate =>
          Math.abs(candidate.y - (line.y + line.fontSize * 0.3)) <= line.fontSize * 1.5 &&
          candidate.x < line.x &&
          line.x - candidate.x <= line.fontSize * 3
        );
        if (marker) {
          line.list = true;
          line.listLevel = marker.level;
        }
      }
      const rawRules = extractHorizontalRules(opList, pdfjs, viewport.width);
      let imageOnly = false;
      if (chars < 10 && operatorListHasImage(opList, pdfjs.OPS || {})) {
        imageOnly = true;
        imageOnlyPages.push(number);
      }
      const imageCandidates = await extractPageImages(page, pdfjs, opList);
      const tableItems = consumedY.length === 0
        ? content.items
        : content.items.filter(item => {
          const y = item.transform?.[5] ?? 0;
          return !consumedY.some(fy => Math.abs(y - fy) <= 4);
        });
      const tables = extractPageTables(opList, pdfjs, tableItems, viewport.width, viewport.height);
      const rules = rawRules.filter(rule =>
        rule.y > viewport.height * 0.1 &&
        rule.y < viewport.height * 0.9 &&
        !tables.some(table =>
          rule.y >= table.bottom - 3 &&
          rule.y <= table.top + 3 &&
          rule.x1 >= table.x0 - 5 &&
          rule.x0 <= table.x1 + 5
        )
      );
      const toc = isTocPage(lines, previousToc);
      previousToc = toc;
      const pageBodySize = bodyFontSize(lines);
      const diagramRegions = toc ? [] : findDiagramRegions(lines, pageBodySize, viewport.width, viewport.height, []);
      const keptTables = tables.filter(table => {
        const cx = (table.x0 + table.x1) / 2;
        const cy = (table.top + table.bottom) / 2;
        return !diagramRegions.some(region => cx >= region.x0 - 2 && cx <= region.x1 + 2 && cy >= region.y0 - 2 && cy <= region.y1 + 2);
      });
      const tocHeadings = toc
        ? lines.filter(line => line.y > viewport.height * 0.6 && isPartHeading(line.text))
        : [];
      pages.push({
        number,
        width: viewport.width,
        height: viewport.height,
        bodySize: pageBodySize,
        lines: toc ? tocHeadings : consumeTableLines(lines, keptTables),
        tables: toc ? [] : keptTables,
        rules: toc ? [] : rules,
        diagramRegions,
        toc,
        chars,
        imageOnly,
        imageCandidates,
        images: [],
      });
      if (typeof page.cleanup === 'function') page.cleanup();
    }

    if (totalChars < 20) {
      if (imageOnlyPages.length > 0) {
        throw new PdfImportError(
          'scanned',
          `未检测到可提取文字层（第 ${imageOnlyPages.join('、')} 页为图片/扫描页），可能是影印或扫描 PDF；请先 OCR 后再导入。`
        );
      }
      throw new PdfImportError('empty', 'PDF 没有可导入的文字内容。');
    }
    if (imageOnlyPages.length * 2 >= pages.length) {
      throw new PdfImportError(
        'scanned',
        `大部分页面没有文字层（第 ${imageOnlyPages.join('、')} 页为图片/扫描页），可能是影印或扫描 PDF；请先 OCR 后再导入。`
      );
    }

    stripRepeatedFurniture(pages);
    for (const table of extractColumnTables(rawPages)) {
      const firstPage = table.pages[0];
      for (const number of table.pages) {
        const page = pages.find(candidate => candidate.number === number);
        if (!page) continue;
        page.skipAsColumnTable = true;
        if (number === firstPage) page.columnTableMarkdown = table.markdown;
      }
    }
    for (const result of extractAppendixTables(rawPages)) {
      const page = pages.find(candidate => candidate.number === result.pageNumber);
      if (!page) continue;
      page.tables = [];
      for (const table of result.tables) {
        page.tables.push(table);
        page.lines = consumeTableLines(page.lines, [table]);
      }
      for (const box of result.consumeBoxes) page.lines = consumeTableLines(page.lines, [box]);
    }
    for (const result of extractPortraitGridTables(rawPages)) {
      const page = pages.find(candidate => candidate.number === result.pageNumber);
      if (!page) continue;
      const existing = page.tables ?? [];
      const fresh = result.tables.filter(table => !existing.some(other =>
        table.x0 < other.x1 - 2 && table.x1 > other.x0 + 2 &&
        table.bottom < other.top - 2 && table.top > other.bottom + 2
      ));
      if (fresh.length === 0) continue;
      page.tables = [...existing, ...fresh];
      for (const table of fresh) {
        page.lines = consumeTableLines(page.lines, [table]);
      }
      for (const box of result.consumeBoxes) page.lines = consumeTableLines(page.lines, [box]);
    }
    mergeContinuationTables(pages);
    const referencedFootnotes = new Set();
    for (const page of pages) {
      for (const line of page.lines) {
        if (/^\s*\[\d+\]/.test(line.text)) continue;
        for (const match of line.text.matchAll(/\[(\d+)\]/g)) referencedFootnotes.add(Number(match[1]));
      }
    }
    const keptFootnotes = [];
    for (const footnote of allFootnotes) {
      if (referencedFootnotes.has(footnote.num)) {
        keptFootnotes.push(footnote);
        continue;
      }
      const page = pages.find(candidate => candidate.number === footnote.pageNumber);
      if (!page) continue;
      const text = `注${footnote.num}：${footnote.text}`;
      page.lines.push({
        text,
        formatted: text,
        x: 89,
        xEnd: 89 + text.length * footnote.fontSize,
        y: footnote.y,
        fontSize: footnote.fontSize,
        cells: [text],
        cellX: [89],
      });
    }
    for (const page of pages) page.lines.sort((a, b) => b.y - a.y);
    const warnings = [];
    if (imageOnlyPages.length > 0) {
      warnings.push(`第 ${imageOnlyPages.join('、')} 页没有文字层（可能是扫描页），未导入该页内容。`);
    }

    const assetsDir = options.assetsDir ? path.resolve(options.assetsDir) : null;
    const assetLink = options.assetLink || 'assets';
    const written = new Map();
    let imageIndex = 0;
    for (const page of pages) {
      for (const candidate of page.imageCandidates) {
        if (candidate.objId && written.has(candidate.objId)) {
          page.images.push({ link: `${assetLink}/${written.get(candidate.objId)}`, y: candidate.y, alt: '图' });
          continue;
        }
        const png = encodePng(candidate);
        if (!png || !assetsDir) continue;
        fs.mkdirSync(assetsDir, { recursive: true });
        imageIndex += 1;
        const name = `fig-p${page.number}-${imageIndex}.png`;
        fs.writeFileSync(path.join(assetsDir, name), png);
        if (candidate.objId) written.set(candidate.objId, name);
        page.images.push({ link: `${assetLink}/${name}`, y: candidate.y, alt: '图' });
      }
      delete page.imageCandidates;
    }

    const diagramRegions = pages.flatMap(page =>
      (page.diagramRegions || []).map(region => ({ ...region, pageNumber: page.number }))
    );
    if (diagramRegions.length > 0 && assetsDir) {
      try {
        const rendered = await renderPdfRegions(file, diagramRegions, { scale: 2 });
        if (!rendered) {
          warnings.push('检测到矢量流程图，但未找到 Chrome/Edge，已跳过图片导出。');
        } else {
          for (const item of rendered) {
            const page = pages.find(candidate => candidate.number === item.region.pageNumber);
            if (!page || !item.png) continue;
            imageIndex += 1;
            const name = `fig-p${page.number}-diagram-${imageIndex}.png`;
            fs.mkdirSync(assetsDir, { recursive: true });
            fs.writeFileSync(path.join(assetsDir, name), item.png);
            page.images.push({ link: `${assetLink}/${name}`, y: item.region.y1, alt: '图' });
          }
        }
      } catch (error) {
        warnings.push(`流程图渲染失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const infoTitle = typeof info.Title === 'string' ? info.Title.trim() : '';
    const title = options.title || infoTitle || path.basename(file).replace(/\.[^.]+$/, '');
    const markdown = buildMarkdown(pages, {
      title,
      sourceName: path.basename(file),
      converted: new Date().toISOString().slice(0, 10),
      footnotes: keptFootnotes,
    });
    return {
      markdown,
      title: title || path.basename(file).replace(/\.[^.]+$/, ''),
      pages: doc.numPages,
      chars: totalChars,
      warnings,
      imageOnlyPages,
    };
  } finally {
    try {
      await doc.destroy();
    } catch {
      // PDF.js cleanup is best effort.
    }
  }
}
