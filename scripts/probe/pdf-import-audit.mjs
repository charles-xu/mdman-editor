/**
 * Minimum acceptance audit for PDF -> Markdown import.
 *
 * Usage:
 *   node scripts/probe/pdf-import-audit.mjs <input.pdf> [output.md]
 *
 * When output.md is omitted, the pipeline writes a temporary Markdown file.
 * Exit code 0 means all hard checks pass.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.min.mjs';
import { marked } from 'marked';
import { buildLines, bodyFontSize, alignedPlaceholderTable, normalizeTable } from '../../resources/document-pipeline/scripts/lib/pdf-layout.mjs';
import { isTocPage } from '../../resources/document-pipeline/scripts/lib/pdf-toc.mjs';
import { extractListMarkers, extractPaintedBoldRuns, markPaintedBold } from '../../resources/document-pipeline/scripts/lib/pdf-markers.mjs';
import { isCodeLikeText } from '../../resources/document-pipeline/scripts/lib/pdf-text.mjs';
import { extractAppendixTables, extractPortraitGridTables, extractStrokeLines } from '../../resources/document-pipeline/scripts/lib/pdf-appendix.mjs';
import { extractPageTables, consumeTableLines } from '../../resources/document-pipeline/scripts/lib/pdf-tables.mjs';
import { extractColumnTables } from '../../resources/document-pipeline/scripts/lib/pdf-mapping.mjs';
import { mergeContinuationTables, stripRepeatedFurniture, findDiagramRegions } from '../../resources/document-pipeline/scripts/lib/pdf-extract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = path.join(ROOT, 'resources', 'document-pipeline', 'scripts', 'pdf2md.mjs');
const [pdfArg, mdArg] = process.argv.slice(2);
if (!pdfArg) {
  console.error('用法: node scripts/probe/pdf-import-audit.mjs <input.pdf> [output.md]');
  process.exit(2);
}
const pdfPath = path.resolve(pdfArg);
let mdPath = mdArg ? path.resolve(mdArg) : '';
let tempDir = '';

try {
  if (!mdPath) {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-pdf-audit-'));
    mdPath = path.join(tempDir, 'out.md');
    const result = spawnSync(process.execPath, [SCRIPT, pdfPath, mdPath, `--assets=${path.join(tempDir, 'assets')}`], { encoding: 'utf8' });
    if (result.status !== 0) {
      console.error(result.stderr || result.stdout);
      process.exit(result.status || 1);
    }
  }
  const markdown = fs.readFileSync(mdPath, 'utf8');
  const html = marked.parse(markdown);
  const failures = [];
  const warnings = [];

  const superscripts = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-', '⁺': '+', '−': '-', '–': '-', '—': '-' };
  const normalize = text => [...String(text).normalize('NFKC')]
    .map(ch => superscripts[ch] ?? ch)
    .join('')
    .replace(/\[\^/g, '[')
    .replace(/\s+/g, '')
    .replace(/[*#|>`~]/g, '');
  const stripMarker = text => text
    .replace(/^第[一二三四五六七八九十百零〇\d]+(?:部分|编|章|节)\s*/, '')
    .replace(/^[（(][^）)]{1,10}[）)]\s*/, '')
    .replace(/^[一二三四五六七八九十]+、\s*/, '')
    .replace(/^\d+\s*[.)、．）]\s*/, '')
    .replace(/^[A-Za-z][.)、．）]\s*/, '')
    .replace(/^[①-⑳]\s*/, '')
    .replace(/^(?:——|—|–|[-*+•·▪◦●○■□◆◇※])\s*/, '')
    .replace(/[。；：:;,，]+$/, '');

  // 1. Body text coverage: every non-TOC PDF text line must survive in Markdown.
  const markdownNormalized = normalize(markdown);
  const markdownLineStarts = [];
  for (const mdLine of markdown.split('\n')) {
    const stripped = mdLine.trim()
      .replace(/^#{1,6}\s*/, '')
      .replace(/^(?:[-*+]|\d+[.)])\s+/, '')
      .replace(/^第[一二三四五六七八九十百零〇\d]+(?:部分|编|章|节)\s*/, '')
      .replace(/^[一二三四五六七八九十]+、\s*/, '');
    const normalized = normalize(stripped);
    if (normalized) markdownLineStarts.push(normalized);
  }
  const boldStates = str => {
    const states = [];
    let bold = false;
    for (let i = 0; i < str.length;) {
      if (str.startsWith('**', i)) { bold = !bold; i += 2; continue; }
      states.push({ ch: str[i], bold });
      i += 1;
    }
    return states;
  };
  const noteLabelRe = /^(技术说明|说明|注意|备注|例如|例外|特别说明|补充说明)\s*[：:]/;
  const markdownNoteLabels = [];
  for (const line of markdown.split('\n')) {
    const t = line.trim();
    const match = /^(?:\*\*)?(技术说明|说明|注意|备注|例如|例外|特别说明|补充说明)(?:\*\*)?\s*[：:]/.exec(t);
    if (!match) continue;
    const states = boldStates(t);
    const text = states.map(item => item.ch).join('');
    const colonIndex = text.search(/[：:]/);
    markdownNoteLabels.push({
      label: match[1],
      labelBold: Boolean(states[0]?.bold),
      colonBold: Boolean(states[colonIndex]?.bold),
      line: t,
    });
  }
  const pdfNoteLabels = [];
  const markdownHeadings = [];
  let headingFence = false;
  for (const [lineIndex, mdLine] of markdown.split('\n').entries()) {
    if (/^\s*(```|~~~)/.test(mdLine)) { headingFence = !headingFence; continue; }
    if (headingFence) continue;
    const match = /^(#{1,6})\s+(.*)$/.exec(mdLine);
    if (!match) continue;
    const text = match[2].trim();
    const numberMatch = /^(\d+(?:\.\d+)*)\.?\s*/.exec(text);
    markdownHeadings.push({
      lineIndex,
      level: match[1].length,
      text,
      key: normalize(stripMarker(text)),
      numericPrefix: numberMatch ? numberMatch[1] : null,
    });
  }
  const markdownListEntries = [];
  let currentMdHeading = -1;
  let currentMdBlockId = null;
  let mdBlockSeq = 0;
  let listFence = false;
  for (const [lineIndex, mdLine] of markdown.split('\n').entries()) {
    if (/^\s*(```|~~~)/.test(mdLine)) { listFence = !listFence; currentMdBlockId = null; continue; }
    if (listFence) continue;
    const heading = markdownHeadings.find(item => item.lineIndex === lineIndex);
    if (heading) {
      currentMdHeading = markdownHeadings.indexOf(heading);
      currentMdBlockId = null;
      continue;
    }
    const match = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(mdLine);
    if (!match) {
      if (mdLine.trim() && !/^\s/.test(mdLine)) currentMdBlockId = null;
      continue;
    }
    const key = normalize(match[3]);
    if (!key) continue;
    if (currentMdBlockId === null) currentMdBlockId = mdBlockSeq++;
    const marker = match[2];
    const kind = /^\d/.test(marker) ? 'ol' : 'ul';
    markdownListEntries.push({
      key,
      indent: match[1].length,
      kind,
      marker,
      number: kind === 'ol' ? Number.parseInt(marker, 10) : null,
      lineIndex,
      sectionIndex: currentMdHeading,
      blockId: currentMdBlockId,
    });
  }
  const pdfMarkerEntries = [];
  const unorderedMdEntries = markdownListEntries
    .filter(entry => entry.kind === 'ul')
    .map(entry => ({ entry, used: false }));
  const blockStarts = [];
  const noteLabelOnly = [];
  const paragraphStarts = [];
  const indentedStarts = [];
  const noteStartRe = /^(?:技术说明|特别说明|补充说明|说明|注意事项|注意|备注|附注|注释|编者注|示例|例如|例外|例|提示|警告|警示|注|Note|Notes|Remark|Remarks|Warning|Caution|Example|Notice|Attention)\s*[：:]/i;
  const markerInfo = text => {
    let match;
    if ((match = /^[（(]([一二三四五六七八九十]+)[）)]/.exec(text))) {
      return { family: 'cn-paren', kind: 'ol', number: null, marker: match[0] };
    }
    if ((match = /^[（(]([A-Za-z]|\d+)[）)]\s*/.exec(text)) || (match = /^([A-Za-z]|\d+)[）)]\s*/.exec(text))) {
      const raw = match[1];
      const number = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : raw.toLowerCase().charCodeAt(0) - 96;
      return { family: 'paren', kind: 'ol', number, marker: match[0] };
    }
    if ((match = /^(\d+)\s*(?:[.)、）](?!\d)|．)\s*/.exec(text))) {
      return { family: 'decimal', kind: 'ol', number: Number.parseInt(match[1], 10), marker: match[0] };
    }
    if ((match = /^([A-Za-z])[.)、．）]\s*/.exec(text))) {
      return { family: 'letter', kind: 'ol', number: match[1].toLowerCase().charCodeAt(0) - 96, marker: match[0] };
    }
    if ((match = /^([①-⑳])/.exec(text))) {
      const code = match[1].charCodeAt(0);
      return { family: 'circled', kind: 'ol', number: code >= 0x2460 && code <= 0x2473 ? code - 0x2460 + 1 : null, marker: match[0] };
    }
    if ((match = /^(?:——|—|–|[-*+•·▪◦●○■□◆◇※])\s*/.exec(text))) {
      return { family: 'bullet', kind: 'ul', number: null, marker: match[0] };
    }
    return null;
  };
  const markerFamily = text => markerInfo(text)?.family ?? null;
  const markerLevels = new Map();
  const tableHeaderCells = new Set(['安全风险', '技术应对措施', '综合治理措施', 'Safety risks', 'Technological', 'Comprehensive', 'governance', 'measures']);
  const markerEntries = [];
  const listHierarchyIssues = [];
  const listKindIssues = [];
  const listNumberIssues = [];
  const listCountIssues = [];
  const listSectionIssues = [];
  const listBlockIssues = [];
  const headingHierarchyIssues = [];
  let pdfHeadingCursor = 0;
  let currentPdfSection = -1;
  let currentPdfBlockId = null;
  let nextPdfBlockId = 0;
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(pdfPath)), verbosity: 0 }).promise;
  const metadata = await pdf.getMetadata().catch(() => ({}));
  const frontTitle = (/^title:\s*(.+)$/m.exec(markdown) || [])[1] || '';
  const titleNormalized = normalize(metadata?.info?.Title || frontTitle);
  let previousToc = false;
  let previousTablePage = false;
  let previousAppendixTablePage = false;
  let lastBodyText = '';
  let tablePages = 0;
  let checkedLines = 0;
  const missing = [];
  const pdfCodeLines = [];
  const auditRawPages = [];
  const auditPages = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: true });
    const opList = await page.getOperatorList();
    const boldFonts = new Set();
    for (const name of Object.keys(content.styles || {})) {
      try {
        const font = page.commonObjs.get(name);
        if (font && typeof font.name === 'string' && /bold|black|heavy|semibold|demibold/i.test(font.name)) boldFonts.add(name);
      } catch { /* optional font metadata */ }
    }
    const styles = content.styles || {};
    const textItems = content.items.map(item => ({
      ...item,
      bold: boldFonts.has(item.fontName),
      monospace: styles[item.fontName]?.fontFamily === 'monospace',
    }));
    markPaintedBold(textItems, extractPaintedBoldRuns(opList, pdfjs));
    const lines = buildLines(textItems);
    for (let start = 0; start < lines.length;) {
      if (!lines[start].monospace) { start += 1; continue; }
      let end = start + 1;
      while (end < lines.length && lines[end].monospace) {
        const prev = lines[end - 1];
        const next = lines[end];
        if (Math.abs(next.fontSize - prev.fontSize) > 1) break;
        if (prev.y - next.y > Math.max(prev.fontSize, next.fontSize) * 2.5) break;
        end += 1;
      }
      const group = lines.slice(start, end);
      if (group.length >= 2 && group.filter(line => isCodeLikeText(line.text)).length >= Math.max(2, Math.ceil(group.length * 0.5))) {
        for (let k = start; k < end; k += 1) lines[k].__code = true;
      }
      start = end;
    }
    const vectorMarkers = extractListMarkers(opList, pdfjs);
    const vectorListXs = [];
    for (const line of lines) {
      const marker = vectorMarkers.find(candidate =>
        Math.abs(candidate.y - (line.y + line.fontSize * 0.3)) <= line.fontSize * 1.5 &&
        candidate.x < line.x &&
        line.x - candidate.x <= line.fontSize * 3
      );
      if (marker && !markerInfo(line.text.trim())) {
        line.__vectorMarker = true;
        vectorListXs.push(line.x);
      }
    }
    const strokeLines = extractStrokeLines(opList, pdfjs.OPS);
    const rawPage = { number: pageNumber, width: viewport.width, height: viewport.height, items: textItems, strokeLines };
    auditRawPages.push(rawPage);
    const clipTables = extractPageTables(opList, pdfjs, textItems, viewport.width, viewport.height);
    auditPages.push({ number: pageNumber, width: viewport.width, height: viewport.height, lines, images: [], tables: clipTables });
    const gridResults = viewport.width <= viewport.height
      ? extractPortraitGridTables([rawPage])
      : extractAppendixTables([rawPage]);
    const tableBoxes = gridResults.flatMap(result => result.tables.map(table => ({ x0: table.x0, x1: table.x1, top: table.top, bottom: table.bottom })));
    const insideTable = line => tableBoxes.some(box => line.y >= box.bottom - 2 && line.y <= box.top + 2 && line.x >= box.x0 - 2 && line.x <= box.x1 + 2);
    const toc = isTocPage(lines, previousToc);
    previousToc = toc;
    auditPages[auditPages.length - 1].toc = toc;
    if (!toc) {
      const diagramRegions = findDiagramRegions(lines, bodyFontSize(lines), viewport.width, viewport.height, []);
      const page = auditPages[auditPages.length - 1];
      page.tables = (page.tables ?? []).filter(table => {
        const cx = (table.x0 + table.x1) / 2;
        const cy = (table.top + table.bottom) / 2;
        return !diagramRegions.some(region => cx >= region.x0 - 2 && cx <= region.x1 + 2 && cy >= region.y0 - 2 && cy <= region.y1 + 2);
      });
    }
    if (toc) {
      for (const line of lines) {
        if (insideTable(line)) continue;
        const headingText = String(line.text ?? '').trim();
        const headingKey = normalize(stripMarker(headingText));
        while (pdfHeadingCursor < markdownHeadings.length) {
          const heading = markdownHeadings[pdfHeadingCursor];
          if (headingKey === heading.key) {
            currentPdfSection = pdfHeadingCursor;
            pdfHeadingCursor += 1;
          }
          break;
        }
      }
      previousTablePage = false;
      previousAppendixTablePage = false;
      continue;
    }
    for (const line of lines) {
      if (insideTable(line)) continue;
      const headingText = String(line.text ?? '').trim();
      const headingKey = normalize(stripMarker(headingText));
      while (pdfHeadingCursor < markdownHeadings.length) {
        const heading = markdownHeadings[pdfHeadingCursor];
        if (headingKey === heading.key || (headingKey.length >= 3 && heading.key.startsWith(headingKey) && !/[。！？.!?]$/.test(headingText))) {
          currentPdfSection = pdfHeadingCursor;
          pdfHeadingCursor += 1;
          line.__isPdfHeading = true;
        }
        break;
      }
      line.__sectionIndex = currentPdfSection;
    }
    const pageBodySize = bodyFontSize(lines);
    const pageLines = lines.filter(item => {
      if (!item.text.trim() || insideTable(item)) return false;
      if (/^[-—–]?\s*(?:\d+|[ivxlcdm]+)\s*[-—–]?$/i.test(item.text.trim())) return false;
      const edge = item.y <= viewport.height * 0.06 || item.y >= viewport.height * 0.94;
      if (edge && item.fontSize < pageBodySize * 0.9) return false;
      return true;
    });
    const bodyLines = pageLines.filter(item => item.fontSize >= pageBodySize * 0.75 || noteStartRe.test(item.text.trim()));
    const pageMinX = Math.min(...bodyLines.map(item => item.x));
    const pageCellTexts = lines.flatMap(line => (line.cells?.length ? line.cells : [line.text])).map(text => text.trim());
    const hasCnHeader = ['安全风险', '技术应对措施', '综合治理措施'].every(label => pageCellTexts.includes(label));
    const hasEnHeader = ['Safety risks', 'Technological', 'measures', 'Comprehensive', 'governance'].every(label => pageCellTexts.includes(label));
    const isAppendixTablePage = viewport.width > viewport.height && (pageCellTexts.some(text => /^表\s*[A-Z]\.\d+/.test(text)) || previousAppendixTablePage);
    const isTablePage = hasCnHeader || hasEnHeader || (previousTablePage && pageLines.length >= 20 && !lines.some(line => line.fontSize >= 18)) || isAppendixTablePage;
    previousTablePage = hasCnHeader || hasEnHeader || (previousTablePage && pageLines.length >= 20 && !lines.some(line => line.fontSize >= 18));
    previousAppendixTablePage = isAppendixTablePage;
    if (isTablePage) {
      tablePages += 1;
      currentPdfBlockId = null;
      for (const item of content.items) {
        const text = String(item.str ?? '').trim();
        const y = item.transform?.[5] ?? 0;
        if (text.length < 4 || y <= viewport.height * 0.06 || y >= viewport.height * 0.9) continue;
        if (tableHeaderCells.has(text)) continue;
        const key = normalize(stripMarker(text));
        if (key.length < 4) continue;
        checkedLines += 1;
        const hyphenless = key.replace(/-$/, '');
        if (!markdownNormalized.includes(key) && !(hyphenless.length >= 4 && markdownNormalized.includes(hyphenless))) {
          missing.push({ page: pageNumber, y: Math.round(y), text });
        }
      }
      continue;
    }
    let previousLine = null;
    let currentPdfListX = null;
    for (const line of bodyLines) {
      const text = line.text.trim();
      const key = normalize(stripMarker(text));
      if (line.__code) {
        if (key.length >= 2) {
          pdfCodeLines.push(key);
          if (!markdownNormalized.includes(key)) missing.push({ page: pageNumber, y: Math.round(line.y), text });
        }
        continue;
      }
      const pdfLineIsHeading = Boolean(line.__isPdfHeading);
      if (text.length < 4) {
        const shortInfo = markerInfo(text);
        if (shortInfo && !line.__isPdfHeading) {
          const shortKey = normalize(stripMarker(text));
          if (shortKey) pdfMarkerEntries.push({ page: pageNumber, y: Math.round(line.y), ...shortInfo, x: line.x, text, key: shortKey, sectionIndex: line.__sectionIndex ?? currentPdfSection, blockId: currentPdfBlockId });
        }
        continue;
      }
      if (/^\d+$/.test(text)) continue;
      if (/^[—–\-_=~·.．\s]+$/.test(text)) continue;
      if (/^[IVXLCDM]+$/.test(text)) continue;
      if (/^[①-⑳]$/.test(text)) continue;
      if (key.length < 4) {
        const shortInfo = markerInfo(text);
        if (shortInfo && !line.__isPdfHeading) {
          if (currentPdfBlockId === null) currentPdfBlockId = nextPdfBlockId++;
          pdfMarkerEntries.push({ page: pageNumber, y: Math.round(line.y), ...shortInfo, x: line.x, text, key, sectionIndex: line.__sectionIndex ?? currentPdfSection, blockId: currentPdfBlockId });
        }
        continue;
      }
      checkedLines += 1;
      if (!markdownNormalized.includes(key)) missing.push({ page: pageNumber, y: Math.round(line.y), text });
      if (pdfLineIsHeading || /^\d+(?:\.\d+)+\s/.test(text)) {
        currentPdfBlockId = null;
        currentPdfListX = null;
      }
      const noteLabelLine = /^(?:专栏[一二三四五六七八九十\d]+|Panel\s+\d+)\s*[：:]/i.test(text) || noteStartRe.test(text);
      if (noteLabelLine && (currentPdfListX === null || line.x <= currentPdfListX - 3)) {
        currentPdfBlockId = null;
        currentPdfListX = null;
      }
      const boldParagraph = /^\*\*/.test(String(line.formatted || '').trim()) && !markerInfo(text) && !noteLabelLine
        && (line.x <= pageMinX + 8 || !/[：:]/.test(String(line.formatted || '')));
      if (boldParagraph) {
        currentPdfBlockId = null;
        currentPdfListX = null;
      }
      const parentheticalClose = /^\d+\)\./.test(text) && (lastBodyText.match(/\(/g) || []).length > (lastBodyText.match(/\)/g) || []).length;
      lastBodyText = text;
      let info = parentheticalClose ? null : markerInfo(text);
      if (!info && line.__vectorMarker) info = { family: 'bullet', kind: 'ul', number: null, marker: '•' };
      if (!info && !pdfLineIsHeading) {
        const implicit = unorderedMdEntries.find(item => !item.used && (
          item.entry.key === key || item.entry.key.startsWith(key) || key.startsWith(item.entry.key)
        ));
        if (implicit && (line.x > pageMinX + 8 || /^\*\*[^*]+\*\*/.test(String(line.formatted || '').trim()))) {
          implicit.used = true;
          info = { family: 'bullet', kind: 'ul', number: null, marker: '-', implicit: true };
        }
      }
      const family = info?.family ?? null;
      const paragraphFamily = family || (/^\d+[.)、．）]/.test(text) ? 'decimal' : null);
      if (info && !pdfLineIsHeading) {
        if (currentPdfBlockId === null) currentPdfBlockId = nextPdfBlockId++;
        currentPdfListX = line.x;
        pdfMarkerEntries.push({
          page: pageNumber,
          y: Math.round(line.y),
          ...info,
          x: line.x,
          text,
          key,
          sectionIndex: line.__sectionIndex ?? currentPdfSection,
          blockId: currentPdfBlockId,
        });
      }
      if (/^\d+[A-Z]\d*(?:\.\d+)?\s/.test(text) || noteStartRe.test(text)) {
        blockStarts.push({ page: pageNumber, y: Math.round(line.y), text, key });
      }
      if (noteStartRe.test(text) && /^[^：:]+[：:]$/.test(text)) {
        noteLabelOnly.push({ page: pageNumber, y: Math.round(line.y), text, key: normalize(text) });
      }
      const noteMatch = noteLabelRe.exec(text);
      if (noteMatch) {
        const states = boldStates(String(line.formatted || '').trim());
        const formattedText = states.map(item => item.ch).join('');
        const colonIndex = formattedText.search(/[：:]/);
        if (colonIndex >= 0) {
          pdfNoteLabels.push({
            page: pageNumber,
            y: Math.round(line.y),
            label: noteMatch[1],
            labelBold: Boolean(states[0]?.bold),
            colonBold: Boolean(states[colonIndex]?.bold),
            text,
          });
        }
      }
      if (previousLine && line.x > previousLine.x + 5 && /[。！？；：.!?;:]$/.test(previousLine.text.trim()) && !paragraphFamily) {
        paragraphStarts.push({ page: pageNumber, y: Math.round(line.y), text, key });
      }
      const onVectorListX = vectorListXs.some(x => Math.abs(x - line.x) <= 2);
      if (previousLine && previousLine.x > pageMinX + Math.max(pageBodySize * 1.5, 12) && line.x > pageMinX + Math.max(pageBodySize * 1.5, 12) && !paragraphFamily && !markerFamily(previousLine.text.trim()) && !line.__vectorMarker && !onVectorListX) {
        indentedStarts.push({ page: pageNumber, y: Math.round(line.y), text, key });
      }
      previousLine = line;
    }
  }
  await pdf.destroy().catch(() => {});
  const swallowedBlocks = [];
  for (const block of blockStarts) {
    if (block.key.length < 4) continue;
    if (!markdownLineStarts.some(line => line.startsWith(block.key))) swallowedBlocks.push(block);
  }
  const swallowedNoteLabels = [];
  for (const note of noteLabelOnly) {
    if (note.key.length < 2) continue;
    const exact = markdownLineStarts.some(line => line === note.key);
    if (!exact) swallowedNoteLabels.push(note);
  }
  if (swallowedNoteLabels.length > 0) {
    failures.push(`说明标签后内容未换行 ${swallowedNoteLabels.length} 处`);
    for (const item of swallowedNoteLabels.slice(0, 20)) warnings.push(`P${item.page} y=${item.y}: ${item.text.slice(0, 120)}`);
  }
  const noteBoldIssues = [];
  let noteCursor = 0;
  for (const note of pdfNoteLabels) {
    while (noteCursor < markdownNoteLabels.length && markdownNoteLabels[noteCursor].label !== note.label) noteCursor += 1;
    if (noteCursor >= markdownNoteLabels.length) break;
    const output = markdownNoteLabels[noteCursor];
    if (output.labelBold !== note.labelBold || output.colonBold) {
      noteBoldIssues.push({ ...note, output: output.line });
    }
    noteCursor += 1;
  }
  if (noteBoldIssues.length > 0) {
    failures.push(`说明标签粗体与原文不一致 ${noteBoldIssues.length} 处`);
    for (const item of noteBoldIssues.slice(0, 20)) warnings.push(`P${item.page} y=${item.y}: ${item.text.slice(0, 120)}`);
  }
  const markdownHeadingKeys = markdown
    .split('\n')
    .filter(line => /^#{1,6}\s/.test(line))
    .map(line => normalize(stripMarker(line.replace(/^#{1,6}\s+/, ''))));
  const swallowedIndented = [];
  for (const block of indentedStarts) {
    if (block.key.length < 4) continue;
    if (titleNormalized.includes(block.key)) continue;
    if (markdownHeadingKeys.some(heading => heading.includes(block.key))) continue;
    if (!markdownLineStarts.some(line => line.startsWith(block.key))) swallowedIndented.push(block);
  }
  if (swallowedIndented.length > 0) {
    failures.push(`疑似吞掉换行的缩进行 ${swallowedIndented.length} 处`);
    for (const item of swallowedIndented.slice(0, 20)) warnings.push(`P${item.page} y=${item.y}: ${item.text.slice(0, 120)}`);
  }
  const swallowedParagraphs = [];
  for (const block of paragraphStarts) {
    if (block.key.length < 4) continue;
    if (!markdownLineStarts.some(line => line.startsWith(block.key))) swallowedParagraphs.push(block);
  }
  if (swallowedParagraphs.length > 0) {
    failures.push(`疑似吞掉换行的段落起始行 ${swallowedParagraphs.length} 处`);
    for (const item of swallowedParagraphs.slice(0, 20)) warnings.push(`P${item.page} y=${item.y}: ${item.text.slice(0, 120)}`);
  }
  if (swallowedBlocks.length > 0) {
    failures.push(`疑似吞掉换行的块起始行 ${swallowedBlocks.length} 处`);
    for (const item of swallowedBlocks.slice(0, 20)) warnings.push(`P${item.page} y=${item.y}: ${item.text.slice(0, 120)}`);
  }
  let mdCursor = 0;
  const matchedMdIndices = new Set();
  for (const entry of pdfMarkerEntries) {
    let found = -1;
    for (let i = mdCursor; i < markdownListEntries.length; i += 1) {
      const mdKey = markdownListEntries[i].key;
      if (mdKey === entry.key || mdKey.startsWith(entry.key) || entry.key.startsWith(mdKey)) {
        found = i;
        break;
      }
    }
    if (found < 0) {
      listCountIssues.push({ kind: 'missing-in-markdown', ...entry });
      continue;
    }
    const mdEntry = markdownListEntries[found];
    matchedMdIndices.add(found);
    if (entry.kind !== mdEntry.kind) {
      listKindIssues.push({ page: entry.page, y: entry.y, expected: entry.kind, actual: mdEntry.kind, text: entry.text });
    }
    if (entry.kind === 'ol' && mdEntry.kind === 'ol' && entry.number !== null && mdEntry.number !== null && entry.number !== mdEntry.number) {
      listNumberIssues.push({ page: entry.page, y: entry.y, expected: entry.number, actual: mdEntry.number, text: entry.text });
    }
    entry.indent = mdEntry.indent;
    entry.mdBlockId = mdEntry.blockId;
    mdCursor = found + 1;
    if (!entry.implicit) {
      const groupKey = `${entry.page}|${entry.blockId}|${entry.family}|${Math.round(entry.x / 3)}`;
      const seen = markerLevels.get(groupKey);
      if (seen === undefined) markerLevels.set(groupKey, entry.indent);
      else if (seen !== entry.indent) listHierarchyIssues.push({ page: entry.page, y: entry.y, family: entry.family, x: Math.round(entry.x), expectedIndent: seen, actualIndent: entry.indent, text: entry.text });
    }
    markerEntries.push(entry);
  }
  for (let i = 0; i < markdownListEntries.length; i += 1) {
    if (!matchedMdIndices.has(i)) {
      const mdEntry = markdownListEntries[i];
      listCountIssues.push({
        kind: 'extra-in-markdown',
        line: mdEntry.lineIndex + 1,
        text: mdEntry.marker + ' ' + mdEntry.key,
        sectionIndex: mdEntry.sectionIndex,
      });
    }
  }
  const sectionCounts = (entries, getSection) => {
    const map = new Map();
    for (const entry of entries) {
      const section = getSection(entry);
      if (!map.has(section)) map.set(section, { ol: 0, ul: 0, total: 0 });
      const bucket = map.get(section);
      bucket[entry.kind] += 1;
      bucket.total += 1;
    }
    return map;
  };
  const pdfSections = sectionCounts(pdfMarkerEntries, entry => entry.sectionIndex);
  const mdSections = sectionCounts(markdownListEntries, entry => entry.sectionIndex);
  const allSections = new Set([...pdfSections.keys(), ...mdSections.keys()]);
  for (const section of allSections) {
    const pdfCount = pdfSections.get(section) || { ol: 0, ul: 0, total: 0 };
    const mdCount = mdSections.get(section) || { ol: 0, ul: 0, total: 0 };
    if (pdfCount.total !== mdCount.total || pdfCount.ol !== mdCount.ol || pdfCount.ul !== mdCount.ul) {
      listSectionIssues.push({
        heading: section >= 0 ? markdownHeadings[section]?.text : '(文首)',
        pdf: pdfCount,
        markdown: mdCount,
      });
    }
  }
  for (let i = 1; i < markerEntries.length; i += 1) {
    const prev = markerEntries[i - 1];
    const cur = markerEntries[i];
    if (cur.page !== prev.page || cur.sectionIndex !== prev.sectionIndex || cur.blockId !== prev.blockId) continue;
    if (cur.implicit || prev.implicit) continue;
    if (cur.x > prev.x + 3 && cur.family !== prev.family && cur.indent < prev.indent) {
      listHierarchyIssues.push({ page: cur.page, y: cur.y, family: cur.family, x: Math.round(cur.x), expectedIndent: prev.indent, actualIndent: cur.indent, text: cur.text });
    }
  }
  if (listHierarchyIssues.length > 0) {
    failures.push(`同类序号同缩进层级不一致 ${listHierarchyIssues.length} 处`);
    for (const item of listHierarchyIssues.slice(0, 10)) warnings.push(`P${item.page} y=${item.y} ${item.family} x=${item.x} indent ${item.expectedIndent}->${item.actualIndent}: ${item.text.slice(0, 100)}`);
  }
  if (listKindIssues.length > 0) {
    failures.push(`列表有序/无序类型不一致 ${listKindIssues.length} 处`);
    for (const item of listKindIssues.slice(0, 10)) warnings.push(`P${item.page} y=${item.y} 期望 ${item.expected} 实际 ${item.actual}: ${item.text.slice(0, 100)}`);
  }
  if (listNumberIssues.length > 0) {
    failures.push(`列表编号不一致 ${listNumberIssues.length} 处`);
    for (const item of listNumberIssues.slice(0, 10)) warnings.push(`P${item.page} y=${item.y} 期望 ${item.expected} 实际 ${item.actual}: ${item.text.slice(0, 100)}`);
  }
  if (listCountIssues.length > 0) {
    failures.push(`列表项数量不一致 ${listCountIssues.length} 处`);
    for (const item of listCountIssues.slice(0, 10)) warnings.push(`${item.kind} P${item.page ?? '-'} y=${item.y ?? '-'} line=${item.line ?? '-'}: ${String(item.text).slice(0, 100)}`);
  }
  if (listSectionIssues.length > 0) {
    failures.push(`标题下列表类型/数量不一致 ${listSectionIssues.length} 个标题`);
    for (const item of listSectionIssues.slice(0, 10)) warnings.push(`标题「${String(item.heading).slice(0, 60)}」 PDF=${JSON.stringify(item.pdf)} MD=${JSON.stringify(item.markdown)}`);
  }
  const markdownBlocks = new Map();
  for (const mdEntry of markdownListEntries) {
    let block = markdownBlocks.get(mdEntry.blockId);
    if (!block) {
      block = {
        heading: mdEntry.sectionIndex >= 0 ? markdownHeadings[mdEntry.sectionIndex]?.text : '(文首)',
        counts: { total: 0, ordered: 0, unordered: 0 },
        start: mdEntry.number,
      };
      markdownBlocks.set(mdEntry.blockId, block);
    }
    block.counts.total += 1;
    if (mdEntry.kind === 'ol') block.counts.ordered += 1;
    else block.counts.unordered += 1;
  }
  const pdfBlocks = new Map();
  for (const entry of pdfMarkerEntries) {
    const blockId = entry.mdBlockId;
    if (blockId === undefined) continue;
    let block = pdfBlocks.get(blockId);
    if (!block) {
      block = { entries: [] };
      pdfBlocks.set(blockId, block);
    }
    block.entries.push(entry);
  }
  for (const [blockId, mdBlock] of markdownBlocks) {
    const pdfEntries = pdfBlocks.get(blockId)?.entries || [];
    const pdfCounts = { total: pdfEntries.length, ordered: 0, unordered: 0 };
    for (const entry of pdfEntries) {
      if (entry.kind === 'ol') pdfCounts.ordered += 1;
      else pdfCounts.unordered += 1;
    }
    if (pdfCounts.total !== mdBlock.counts.total || pdfCounts.ordered !== mdBlock.counts.ordered || pdfCounts.unordered !== mdBlock.counts.unordered) {
      listBlockIssues.push({ heading: mdBlock.heading, kind: 'block-items', block: blockId + 1, pdf: pdfCounts, markdown: mdBlock.counts });
    }
    const firstNumber = pdfEntries[0]?.number;
    if (mdBlock.counts.ordered > 0 && firstNumber !== null && firstNumber !== undefined && mdBlock.start !== null && mdBlock.start !== undefined && firstNumber !== mdBlock.start) {
      listBlockIssues.push({ heading: mdBlock.heading, kind: 'block-start', block: blockId + 1, expected: firstNumber, actual: mdBlock.start });
    }
  }
  if (listBlockIssues.length > 0) {
    failures.push(`逐列表块数量/类型/起始编号不一致 ${listBlockIssues.length} 处`);
    for (const item of listBlockIssues.slice(0, 10)) warnings.push(`列表块问题「${String(item.heading).slice(0, 50)}」 ${JSON.stringify(item)}`);
  }
  // Heading hierarchy: numbering depth must map to strictly increasing heading levels.
  const numericLevels = new Map();
  const siblingLevels = new Map();
  let previousHeading = null;
  for (const heading of markdownHeadings) {
    if (previousHeading && heading.level > previousHeading.level + 1) {
      headingHierarchyIssues.push({ kind: 'jump', heading, previous: previousHeading });
    }
    if (heading.numericPrefix) {
      if (heading.level === 2) {
        numericLevels.clear();
        siblingLevels.clear();
      }
      const segments = heading.numericPrefix.split('.');
      const parentPrefix = segments.slice(0, -1).join('.');
      if (segments.length > 1) {
        const parentLevel = numericLevels.get(parentPrefix);
        if (parentLevel !== undefined) {
          if (heading.level <= parentLevel) {
            headingHierarchyIssues.push({ kind: 'inverted', heading, parentPrefix, parentLevel });
          } else if (heading.level > parentLevel + 1) {
            headingHierarchyIssues.push({ kind: 'skip', heading, parentPrefix, parentLevel });
          }
        }
      }
      const siblingKey = `${parentPrefix}|${segments.length}`;
      const siblingLevel = siblingLevels.get(siblingKey);
      if (siblingLevel !== undefined && siblingLevel !== heading.level) {
        headingHierarchyIssues.push({ kind: 'sibling', heading, siblingKey, siblingLevel });
      } else {
        siblingLevels.set(siblingKey, heading.level);
      }
      numericLevels.set(heading.numericPrefix, heading.level);
    } else if (heading.level <= 2) {
      numericLevels.clear();
      siblingLevels.clear();
    }
    previousHeading = heading;
  }
  if (headingHierarchyIssues.length > 0) {
    failures.push(`标题层级与编号不一致 ${headingHierarchyIssues.length} 处`);
    for (const item of headingHierarchyIssues.slice(0, 10)) {
      warnings.push(`标题层级问题 ${item.kind}: ${item.heading.text.slice(0, 100)} (H${item.heading.level})`);
    }
  }
  if (missing.length > 0) {
    failures.push(`正文缺失 ${missing.length} 行`);
    for (const item of missing.slice(0, 20)) warnings.push(`P${item.page} y=${item.y}: ${item.text.slice(0, 120)}`);
  }

  // 2. Rendered structure: unexpected code blocks and broken bold markers.
  const preBlocks = (html.match(/<pre/g) || []).length;
  if (pdfCodeLines.length > 0 && preBlocks === 0) failures.push('PDF 含代码文本，但 Markdown 未生成代码块');
  if (pdfCodeLines.length === 0 && preBlocks > 0) failures.push(`渲染出 ${preBlocks} 个意外代码块`);
  const unbalancedBold = [];
  const malformedBold = [];
  let boldFence = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { boldFence = !boldFence; continue; }
    if (boldFence) continue;
    if ((line.match(/\*\*/g) || []).length % 2 !== 0) unbalancedBold.push(line);
    if (/\*{4,}/.test(line)) malformedBold.push(line);
  }
  if (unbalancedBold.length > 0) {
    failures.push(`有 ${unbalancedBold.length} 行粗体标记未闭合`);
    for (const line of unbalancedBold.slice(0, 10)) warnings.push(line.slice(0, 160));
  }
  if (malformedBold.length > 0) {
    failures.push(`有 ${malformedBold.length} 行畸形粗体标记`);
    for (const line of malformedBold.slice(0, 10)) warnings.push(line.slice(0, 160));
  }
  const renderedWithoutCode = html
    .replace(/<pre[\s\S]*?<\/pre>/gi, '')
    .replace(/<code[\s\S]*?<\/code>/gi, '');
  if (renderedWithoutCode.includes('**')) {
    failures.push('渲染结果中残留未解析的粗体标记');
  }

  // 3. Tables: PDF table count/shape must match Markdown, and every Markdown row must match its separator.
  const markdownLines = markdown.split('\n');
  const markdownTableShapes = [];
  let tables = 0;
  for (let i = 0; i + 1 < markdownLines.length; i += 1) {
    if (!/^\|.*\|$/.test(markdownLines[i]) || !/^\|(?:\s*---\s*\|)+$/.test(markdownLines[i + 1])) continue;
    tables += 1;
    const expected = markdownLines[i + 1].split('|').slice(1, -1).length;
    let rows = 1;
    for (let j = i; j < markdownLines.length && /^\|.*\|$/.test(markdownLines[j]); j += 1) {
      if (j >= i + 2) rows += 1;
      const cells = markdownLines[j].split('|').slice(1, -1).length;
      if (cells !== expected) {
        failures.push(`第 ${j + 1} 行表格列数不一致（期望 ${expected}，实际 ${cells}）`);
        break;
      }
    }
    markdownTableShapes.push({ rows, cols: expected });
  }
  for (const table of extractColumnTables(auditRawPages)) {
    const firstPage = table.pages[0];
    for (const number of table.pages) {
      const page = auditPages.find(candidate => candidate.number === number);
      if (!page) continue;
      page.skipAsColumnTable = true;
      if (number === firstPage) page.columnTableMarkdown = table.markdown;
    }
  }
  for (const result of extractAppendixTables(auditRawPages)) {
    const page = auditPages.find(candidate => candidate.number === result.pageNumber);
    if (!page) continue;
    page.tables = result.tables;
    page.lines = consumeTableLines(page.lines ?? [], result.consumeBoxes ?? []);
  }
  for (const result of extractPortraitGridTables(auditRawPages)) {
    const page = auditPages.find(candidate => candidate.number === result.pageNumber);
    if (!page) continue;
    const existing = page.tables ?? [];
    const fresh = result.tables.filter(table => !existing.some(other =>
      table.x0 < other.x1 - 2 && table.x1 > other.x0 + 2 &&
      table.bottom < other.top - 2 && table.top > other.bottom + 2
    ));
    if (fresh.length > 0) page.tables = [...existing, ...fresh];
    page.lines = consumeTableLines(page.lines ?? [], result.consumeBoxes ?? []);
  }
  for (const page of auditPages) {
    if (page.skipAsColumnTable) continue;
    const tableBoxes = (page.tables ?? []).map(table => ({ x0: table.x0, x1: table.x1, top: table.top, bottom: table.bottom }));
    page.lines = consumeTableLines(page.lines ?? [], tableBoxes);
  }
  stripRepeatedFurniture(auditPages);
  mergeContinuationTables(auditPages);
  const pdfTableShapes = [];
  for (const page of auditPages) {
    if (page.skipAsColumnTable) {
      if (page.columnTableMarkdown) {
        const pipeLines = page.columnTableMarkdown.split('\n').filter(line => /^\|.*\|$/.test(line));
        const dataLines = pipeLines.filter((line, index) => index !== 1);
        pdfTableShapes.push({ page: page.number, kind: 'column', rows: dataLines.length, cols: dataLines[0]?.split('|').slice(1, -1).length ?? 0 });
      }
      continue;
    }
    const entries = [];
    for (const table of page.tables ?? []) {
      entries.push({ y: table.top, kind: 'table', rows: table.matrix.length, cols: table.matrix[0]?.length ?? 0 });
    }
    if (!page.toc) {
      const pageLines = (page.lines ?? []).filter(line => line.fontSize >= bodyFontSize(page.lines ?? []) * 0.7);
      const contentLines = [...pageLines].sort((a, b) => b.y - a.y);
      for (let i = 0; i < contentLines.length; i += 1) {
        const line = contentLines[i];
        if (line.cells.length >= 2 && i + 1 < contentLines.length) {
          const aligned = alignedPlaceholderTable(line, contentLines[i + 1]);
          if (aligned) {
            entries.push({ y: line.y, kind: 'placeholder', rows: aligned.length, cols: aligned[0]?.length ?? 0 });
            i += 1;
            continue;
          }
        }
        if (line.cells.length >= 2) {
          const rows = [line];
          let j = i + 1;
          while (j < contentLines.length) {
            const next = contentLines[j];
            if (next.fontSize >= bodyFontSize(page.lines ?? []) * 1.15 || next.cells.length < 2) break;
            const gap = rows[rows.length - 1].y - next.y;
            if (gap > Math.max(next.fontSize, bodyFontSize(page.lines ?? [])) * 2.5) break;
            rows.push(next);
            j += 1;
          }
          const schematic = rows.some(row =>
            row.cells.length >= 3 &&
            row.cells.filter(cell => cell.length <= 1).length >= row.cells.length * 0.6
          ) && rows.some(row => row.cells.length !== rows[0].cells.length);
          const matrix = schematic ? null : normalizeTable(rows);
          if (matrix) {
            entries.push({ y: line.y, kind: 'layout', rows: matrix.length, cols: matrix[0]?.length ?? 0 });
            i = j - 1;
          }
        }
      }
    }
    entries.sort((a, b) => b.y - a.y);
    for (const entry of entries) {
      pdfTableShapes.push({ page: page.number, kind: entry.kind, rows: entry.rows, cols: entry.cols });
    }
  }
  const tableCountIssues = [];
  if (pdfTableShapes.length !== markdownTableShapes.length) {
    tableCountIssues.push({ expected: pdfTableShapes.length, actual: markdownTableShapes.length });
  }
  const tableShapeIssues = [];
  for (let i = 0; i < Math.max(pdfTableShapes.length, markdownTableShapes.length); i += 1) {
    const left = pdfTableShapes[i];
    const right = markdownTableShapes[i];
    if (!left || !right || left.rows !== right.rows || left.cols !== right.cols) {
      tableShapeIssues.push({ index: i, expected: left ?? null, actual: right ?? null });
    }
  }
  if (tableCountIssues.length > 0) {
    failures.push(`表格总数与原文不一致（原文 ${pdfTableShapes.length}，Markdown ${markdownTableShapes.length}）`);
    warnings.push(`表格总数差异 PDF=${JSON.stringify(pdfTableShapes.map(item => `${item.rows}x${item.cols}`))} MD=${JSON.stringify(markdownTableShapes.map(item => `${item.rows}x${item.cols}`))}`);
  }
  if (tableShapeIssues.length > 0) {
    failures.push(`表格行列数与原文不一致 ${tableShapeIssues.length} 处`);
    for (const item of tableShapeIssues.slice(0, 10)) warnings.push(`表格差异 #${item.index + 1} PDF=${JSON.stringify(item.expected)} MD=${JSON.stringify(item.actual)}`);
  }

  // 4. Heading counts in rendered HTML.
  const headings = [...html.matchAll(/<h([1-6])>/g)].map(match => Number(match[1]));

  const summary = {
    pdfPages: pdf.numPages,
    tablePages,
    bodyLinesChecked: checkedLines,
    missingBodyLines: missing.length,
    markdownTables: tables,
    pdfTables: pdfTableShapes.length,
    tableCountIssues: tableCountIssues.length,
    tableShapeIssues: tableShapeIssues.length,
    swallowedBlockStarts: swallowedBlocks.length,
    noteLabelBoldIssues: noteBoldIssues.length,
    swallowedNoteLabels: swallowedNoteLabels.length,
    swallowedIndentedStarts: swallowedIndented.length,
    swallowedParagraphStarts: swallowedParagraphs.length,
    listHierarchyIssues: listHierarchyIssues.length,
    listKindIssues: listKindIssues.length,
    listNumberIssues: listNumberIssues.length,
    listCountIssues: listCountIssues.length,
    listSectionIssues: listSectionIssues.length,
    listBlockIssues: listBlockIssues.length,
    headingHierarchyIssues: headingHierarchyIssues.length,
    listPdf: {
      total: pdfMarkerEntries.length,
      ordered: pdfMarkerEntries.filter(entry => entry.kind === 'ol').length,
      unordered: pdfMarkerEntries.filter(entry => entry.kind === 'ul').length,
    },
    listMarkdown: {
      total: markdownListEntries.length,
      ordered: markdownListEntries.filter(entry => entry.kind === 'ol').length,
      unordered: markdownListEntries.filter(entry => entry.kind === 'ul').length,
    },
    pdfCodeLines: pdfCodeLines.length,
    malformedBoldIssues: malformedBold.length,
    renderedCodeBlocks: preBlocks,
    renderedHeadings: headings.reduce((acc, level) => {
      acc[`h${level}`] = (acc[`h${level}`] || 0) + 1;
      return acc;
    }, {}),
  };
  console.log(JSON.stringify(summary, null, 2));
  for (const warning of warnings) console.log('WARN', warning);
  if (failures.length > 0) {
    for (const failure of failures) console.error('FAIL', failure);
    process.exit(1);
  }
  console.log('PASS: PDF 导入最低验收检查通过');
} finally {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
}
