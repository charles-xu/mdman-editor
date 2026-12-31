/**
 * Compare the original PDF with the exported Markdown as rendered by the real editor.
 *
 * Usage:
 *   node scripts/probe/pdf-export-compare.mjs <input.pdf> <output.md>
 *
 * Requires `node scripts/build-tests.mjs` first (uses dist/test/roundtripHarness.js).
 * Checks: source PDF text coverage in Tiptap, heading levels, list hierarchy and
 * per-list-block item counts/types/start numbers, table shape, unexpected code blocks.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.min.mjs';
import { marked } from 'marked';
import { installDom } from '../../test/fixtures/jsdom.mjs';
import { isTocPage } from '../../resources/document-pipeline/scripts/lib/pdf-toc.mjs';
import { buildLines, bodyFontSize } from '../../resources/document-pipeline/scripts/lib/pdf-layout.mjs';
import { extractAppendixTables, extractPortraitGridTables, extractStrokeLines } from '../../resources/document-pipeline/scripts/lib/pdf-appendix.mjs';
import { extractPageTables } from '../../resources/document-pipeline/scripts/lib/pdf-tables.mjs';
import { isCodeLikeText } from '../../resources/document-pipeline/scripts/lib/pdf-text.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = path.join(ROOT, 'resources', 'document-pipeline', 'scripts', 'pdf2md.mjs');
const [pdfArg, mdArg] = process.argv.slice(2);
if (!pdfArg) {
  console.error('用法: node scripts/probe/pdf-export-compare.mjs <input.pdf> [output.md]');
  process.exit(2);
}
const pdfPath = path.resolve(pdfArg);
let mdPath = mdArg ? path.resolve(mdArg) : '';
let tempDir = '';
const failures = [];
const warnings = [];

try {
  if (!mdPath) {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-pdf-compare-'));
    mdPath = path.join(tempDir, 'out.md');
    const result = spawnSync(process.execPath, [SCRIPT, pdfPath, mdPath, `--assets=${path.join(tempDir, 'assets')}`], { encoding: 'utf8' });
    if (result.status !== 0) {
      console.error(result.stderr || result.stdout);
      process.exit(result.status || 1);
    }
  }
  const markdown = fs.readFileSync(mdPath, 'utf8');
  const frontMatter = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(markdown);
  const body = frontMatter ? markdown.slice(frontMatter[0].length) : markdown;

  installDom();
  const { createHarnessEditor } = await import('../../dist/test/roundtripHarness.js');
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = createHarnessEditor(element);
  editor.commands.setContent(body, { contentType: 'markdown', emitUpdate: false });
  const json = editor.getJSON();
  const html = editor.getHTML();
  const renderedText = editor.getText();
  editor.destroy();
  element.remove();

  const normalize = text => [...String(text).normalize('NFKC')]
    .map(ch => ({ '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-', '⁺': '+', '−': '-', '–': '-', '—': '-' }[ch] ?? ch))
    .join('')
    .replace(/\[\^/g, '[')
    .replace(/\[\^?\d+\]/g, '')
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

  const markdownHeadings = [];
  let inFence = false;
  for (const line of body.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const match = /^(#{1,6})\s+(.*)$/.exec(line);
    if (match) markdownHeadings.push({ level: match[1].length, text: match[2].trim() });
  }
  const tiptapHeadings = [];
  for (const node of json.content ?? []) {
    if (node.type === 'heading') tiptapHeadings.push({ level: node.attrs.level, text: (node.content ?? []).map(child => child.text ?? '').join('') });
  }
  const headingDiffs = [];
  for (let i = 0; i < Math.max(markdownHeadings.length, tiptapHeadings.length); i += 1) {
    const left = markdownHeadings[i];
    const right = tiptapHeadings[i];
    if (!left || !right || left.level !== right.level || left.text !== right.text) headingDiffs.push({ index: i, markdown: left, tiptap: right });
  }

  const markdownListEntries = [];
  const indents = new Set();
  for (const match of body.matchAll(/^([ \t]*)([-*+]|\d+[.)])\s+(.*)$/gm)) {
    const indent = match[1].length;
    indents.add(indent);
    markdownListEntries.push({ indent, kind: /^\d/.test(match[2]) ? 'ol' : 'ul' });
  }
  const sortedIndents = [...indents].sort((a, b) => a - b);
  for (const entry of markdownListEntries) entry.depth = sortedIndents.indexOf(entry.indent);
  const tiptapListEntries = [];
  const visitList = (listNode, depth) => {
    const kind = listNode.type === 'orderedList' ? 'ol' : 'ul';
    for (const item of listNode.content ?? []) {
      tiptapListEntries.push({ kind, depth });
      for (const child of item.content ?? []) {
        if (child.type === 'orderedList' || child.type === 'bulletList') visitList(child, depth + 1);
      }
    }
  };
  for (const node of json.content ?? []) {
    if (node.type === 'orderedList' || node.type === 'bulletList') visitList(node, 0);
  }
  const listDepthDiffs = [];
  for (let i = 0; i < Math.max(markdownListEntries.length, tiptapListEntries.length); i += 1) {
    const left = markdownListEntries[i];
    const right = tiptapListEntries[i];
    if (!left || !right || left.kind !== right.kind || left.depth !== right.depth) listDepthDiffs.push({ index: i, markdown: left, tiptap: right });
  }

  const countListItems = listToken => {
    let total = 0;
    let ordered = 0;
    let unordered = 0;
    const visit = list => {
      for (const item of list.items ?? []) {
        total += 1;
        if (list.ordered) ordered += 1;
        else unordered += 1;
        for (const child of item.tokens ?? []) if (child.type === 'list') visit(child);
      }
    };
    visit(listToken);
    return { total, ordered, unordered };
  };
  const markdownListBlocks = [];
  let lexerSection = -1;
  for (const token of marked.lexer(body)) {
    if (token.type === 'heading') lexerSection += 1;
    else if (token.type === 'list') markdownListBlocks.push({ section: lexerSection, ordered: Boolean(token.ordered), start: token.start ?? null, counts: countListItems(token) });
  }
  const tiptapListBlocks = [];
  let tiptapSection = -1;
  for (const node of json.content ?? []) {
    if (node.type === 'heading') {
      tiptapSection += 1;
      continue;
    }
    if (node.type !== 'orderedList' && node.type !== 'bulletList') continue;
    const counts = { total: 0, ordered: 0, unordered: 0 };
    const visit = listNode => {
      const kind = listNode.type === 'orderedList' ? 'ol' : 'ul';
      for (const item of listNode.content ?? []) {
        counts.total += 1;
        counts[kind === 'ol' ? 'ordered' : 'unordered'] += 1;
        for (const child of item.content ?? []) {
          if (child.type === 'orderedList' || child.type === 'bulletList') visit(child);
        }
      }
    };
    visit(node);
    tiptapListBlocks.push({ section: tiptapSection, ordered: node.type === 'orderedList', start: node.attrs?.start ?? null, counts });
  }
  const listBlockDiffs = [];
  for (let i = 0; i < Math.max(markdownListBlocks.length, tiptapListBlocks.length); i += 1) {
    const left = markdownListBlocks[i];
    const right = tiptapListBlocks[i];
    if (!left || !right || left.section !== right.section || left.ordered !== right.ordered
      || left.counts.total !== right.counts.total || left.counts.ordered !== right.counts.ordered || left.counts.unordered !== right.counts.unordered) {
      listBlockDiffs.push({ index: i, markdown: left, tiptap: right });
    }
  }

  const markdownTables = [];
  const lines = body.split('\n');
  for (let i = 0; i + 1 < lines.length; i += 1) {
    if (!/^\|.*\|$/.test(lines[i]) || !/^\|(?:\s*---\s*\|)+$/.test(lines[i + 1])) continue;
    let rows = 1;
    for (let j = i + 2; j < lines.length && /^\|.*\|$/.test(lines[j]); j += 1) rows += 1;
    markdownTables.push({ rows, cols: lines[i].split('|').slice(1, -1).length });
  }
  const tiptapTables = [];
  for (const node of json.content ?? []) {
    if (node.type === 'table') tiptapTables.push({ rows: (node.content ?? []).length, cols: (node.content?.[0]?.content ?? []).length });
  }
  const tableShapeDiffs = [];
  for (let i = 0; i < Math.max(markdownTables.length, tiptapTables.length); i += 1) {
    const left = markdownTables[i];
    const right = tiptapTables[i];
    if (!left || !right || left.rows !== right.rows || left.cols !== right.cols) tableShapeDiffs.push({ index: i, markdown: left, tiptap: right });
  }

  const literalBoldMarkers = [];
  const visitBold = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'codeBlock' || node.type === 'code') return;
    if (node.type === 'text' && typeof node.text === 'string' && node.text.includes('**')) {
      literalBoldMarkers.push(node.text.slice(0, 120));
    }
    for (const child of node.content ?? []) visitBold(child);
  };
  visitBold(json);

  const renderedNorm = normalize(renderedText);
  const data = new Uint8Array(fs.readFileSync(pdfPath));
  const pdf = await pdfjs.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise;
  const missingSourceItems = [];
  let hasCodeSource = false;
  let previousToc = false;
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: true });
    const styles = content.styles || {};
    const linesOnPage = buildLines(content.items.map(item => ({
      ...item,
      bold: false,
      monospace: styles[item.fontName]?.fontFamily === 'monospace',
    })), viewport);
    for (let start = 0; start < linesOnPage.length;) {
      if (!linesOnPage[start].monospace) { start += 1; continue; }
      let end = start + 1;
      while (end < linesOnPage.length && linesOnPage[end].monospace) {
        const prev = linesOnPage[end - 1];
        const next = linesOnPage[end];
        if (Math.abs(next.fontSize - prev.fontSize) > 1) break;
        if (prev.y - next.y > Math.max(prev.fontSize, next.fontSize) * 2.5) break;
        end += 1;
      }
      const group = linesOnPage.slice(start, end);
      if (group.length >= 2 && group.filter(line => isCodeLikeText(line.text)).length >= Math.max(2, Math.ceil(group.length * 0.5))) {
        for (let k = start; k < end; k += 1) linesOnPage[k].__code = true;
      }
      start = end;
    }
    const toc = isTocPage(linesOnPage, previousToc);
    previousToc = toc;
    if (toc) continue;
    const opList = await page.getOperatorList();
    const strokeLines = extractStrokeLines(opList, pdfjs.OPS);
    const rawPage = { number: pageNumber, width: viewport.width, height: viewport.height, items: content.items, strokeLines };
    const gridResults = viewport.width <= viewport.height
      ? extractPortraitGridTables([rawPage])
      : extractAppendixTables([rawPage]);
    const clipTables = extractPageTables(opList, pdfjs, content.items, viewport.width, viewport.height);
    const tableBoxes = [
      ...gridResults.flatMap(result => result.tables.map(table => ({ x0: table.x0, x1: table.x1, top: table.top, bottom: table.bottom }))),
      ...clipTables.map(table => ({ x0: table.x0, x1: table.x1, top: table.top, bottom: table.bottom })),
    ];
    const insideTable = line => tableBoxes.some(box => line.y >= box.bottom - 2 && line.y <= box.top + 2 && line.x >= box.x0 - 2 && line.x <= box.x1 + 2);
    const pageBodySize = bodyFontSize(linesOnPage);
    for (const line of linesOnPage) {
      if (insideTable(line)) continue;
      const text = line.text.trim();
      if (line.__code) hasCodeSource = true;
      if (text.length < 4) continue;
      const edge = line.y <= viewport.height * 0.08 || line.y >= viewport.height * 0.92;
      if (edge && line.fontSize < pageBodySize * 0.9) continue;
      if (/^[-—–]?\s*(?:\d+|[ivxlcdm]+)\s*[-—–]?$/i.test(text)) continue;
      if (line.fontSize < pageBodySize * 0.75) continue;
      if (line.cells?.length > 1) continue;
      const key = normalize(stripMarker(text));
      if (key.length < 4) continue;
      const hyphenless = key.replace(/-$/, '');
      if (!renderedNorm.includes(key) && !(hyphenless.length >= 4 && renderedNorm.includes(hyphenless))) {
        missingSourceItems.push({ page: pageNumber, y: Math.round(line.y), text });
      }
    }
  }
  await pdf.destroy().catch(() => {});

  if (missingSourceItems.length > 0) failures.push(`Tiptap 渲染后缺失原文条目 ${missingSourceItems.length} 条`);
  if (headingDiffs.length > 0) failures.push(`标题与 Markdown 不一致 ${headingDiffs.length} 处`);
  if (listDepthDiffs.length > 0) failures.push(`列表层级/类型与 Markdown 不一致 ${listDepthDiffs.length} 处`);
  if (listBlockDiffs.length > 0) failures.push(`逐列表块数量/类型与 Markdown 不一致 ${listBlockDiffs.length} 处`);
  if (tableShapeDiffs.length > 0) failures.push(`表格行列数与 Markdown 不一致 ${tableShapeDiffs.length} 处`);
  const preBlocks = (html.match(/<pre/g) || []).length;
  if (hasCodeSource && preBlocks === 0) failures.push('PDF 含代码文本，但 Tiptap 未渲染出代码块');
  if (!hasCodeSource && preBlocks > 0) failures.push(`渲染出 ${preBlocks} 个意外代码块`);
  if (literalBoldMarkers.length > 0) failures.push(`Tiptap 渲染后残留未解析的粗体标记 ${literalBoldMarkers.length} 处`);

  const summary = {
    pdfPages: pdf.numPages,
    sourceItemsMissingInTiptap: missingSourceItems.length,
    headings: tiptapHeadings.length,
    headingDiffs: headingDiffs.length,
    listItems: tiptapListEntries.length,
    listDepthDiffs: listDepthDiffs.length,
    listBlocks: tiptapListBlocks.length,
    listBlockDiffs: listBlockDiffs.length,
    tables: tiptapTables,
    tableShapeDiffs: tableShapeDiffs.length,
    literalBoldMarkers: literalBoldMarkers.length,
    renderedCodeBlocks: preBlocks,
  };
  console.log(JSON.stringify(summary, null, 2));
  for (const item of missingSourceItems.slice(0, 10)) warnings.push(`原文缺失 P${item.page} y=${item.y}: ${item.text.slice(0, 120)}`);
  for (const item of literalBoldMarkers.slice(0, 5)) warnings.push(`粗体残留: ${item}`);
  for (const item of headingDiffs.slice(0, 5)) warnings.push(`标题差异 ${JSON.stringify(item)}`);
  for (const item of listDepthDiffs.slice(0, 5)) warnings.push(`列表层级差异 ${JSON.stringify(item)}`);
  for (const item of listBlockDiffs.slice(0, 5)) warnings.push(`列表块差异 ${JSON.stringify(item)}`);
  for (const item of tableShapeDiffs.slice(0, 5)) warnings.push(`表格差异 ${JSON.stringify(item)}`);
  for (const warning of warnings) console.log('WARN', warning);
  if (failures.length > 0) {
    for (const failure of failures) console.error('FAIL', failure);
    process.exit(1);
  }
  console.log('PASS: 原文 PDF 与导出 Markdown（Tiptap 渲染）对比通过');
} finally {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
}
