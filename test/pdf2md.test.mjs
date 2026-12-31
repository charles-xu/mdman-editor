import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildLines, buildMarkdown } from '../resources/document-pipeline/scripts/lib/pdf-layout.mjs';
import { consumeTableLines, extractPageTables } from '../resources/document-pipeline/scripts/lib/pdf-tables.mjs';
import { isTocPage } from '../resources/document-pipeline/scripts/lib/pdf-toc.mjs';
import { extractHorizontalRules, extractListMarkers, extractPaintedBoldRuns, markPaintedBold } from '../resources/document-pipeline/scripts/lib/pdf-markers.mjs';
import { filterWatermarkItems, findDiagramRegions, stripRepeatedFurniture } from '../resources/document-pipeline/scripts/lib/pdf-extract.mjs';
import { extractStrokeLines } from '../resources/document-pipeline/scripts/lib/pdf-appendix.mjs';
import { extractAppendixTables, extractPortraitGridTables } from '../resources/document-pipeline/scripts/lib/pdf-appendix.mjs';
import { isLetterSpaced, repairLetterSpacedItems, reconstructShowText } from '../resources/document-pipeline/scripts/lib/pdf-text.mjs';
import { extractColumnTables } from '../resources/document-pipeline/scripts/lib/pdf-mapping.mjs';
import {
  ENCRYPTED_PDF_BASE64,
  OWNER_ENCRYPTED_PDF_BASE64,
  makeEmptyPdf,
  makeFootnotePdf,
  makeImageOnlyPdf,
  makeListPdf,
  makeTablePdf,
  makeTextPdf,
  makeTocPdf,
  makeTextWithImagePdf,
} from './fixtures/pdf.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'resources', 'document-pipeline', 'scripts', 'pdf2md.mjs');

function run(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

test('文字型 PDF 转出段落、列表与 front matter，不自动加 H1', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-pdf2md-'));
  try {
    const src = path.join(dir, 'Document Title.pdf');
    const out = path.join(dir, 'doc.md');
    fs.writeFileSync(src, makeTextPdf([
      [24, 72, 720, 'Document Title'],
      [12, 72, 680, 'First paragraph line.'],
      [12, 72, 664, 'Second paragraph line.'],
      [12, 72, 620, '- First item'],
      [12, 72, 604, '- Second item'],
    ]));
    const result = run([src, out]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const markdown = fs.readFileSync(out, 'utf8');
    assert.match(markdown, /^---\ntitle: Document Title/m);
    assert.ok(!markdown.includes('# Document Title'), '文档名不应自动作为 H1 开头');
    assert.match(markdown, /First paragraph line\. Second paragraph line\./);
    assert.match(markdown, /^- First item$/m);
    assert.match(markdown, /^- Second item$/m);
    assert.ok(!fs.existsSync(path.join(dir, 'doc.style.json')), 'PDF 导入不生成模板档案');
    const report = JSON.parse(result.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.pages, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('简单对齐表格转为 GFM 表格', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-pdf-table-'));
  try {
    const src = path.join(dir, 'table.pdf');
    const out = path.join(dir, 'table.md');
    fs.writeFileSync(src, makeTablePdf());
    const result = run([src, out]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const markdown = fs.readFileSync(out, 'utf8');
    assert.match(markdown, /\| Name\s+\| Value\s+\|/);
    assert.match(markdown, /\|---\|---\|/);
    assert.match(markdown, /\| Alpha\s+\| 1\s+\|/);
    assert.match(markdown, /\| Beta\s+\| 2\s+\|/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('项目符号与续行合并为无序列表', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-pdf-list-'));
  try {
    const src = path.join(dir, 'list.pdf');
    const out = path.join(dir, 'list.md');
    fs.writeFileSync(src, makeListPdf());
    const result = run([src, out]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const markdown = fs.readFileSync(out, 'utf8');
    assert.match(markdown, /Notes:\n\n- Alpha service handles incoming requests\. continued on the next line\./);
    assert.match(markdown, /- Beta manages records and keys\./);
    assert.match(markdown, /- Gamma stores records\./);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('中文破折号项目符号与续行合并', () => {
  const items = [
    ['其中：', 70, 700, 33],
    ['——甲服务后台对外服务，并将请求发送给乙服务。', 92, 680, 300],
    ['继续说明第一项的剩余内容。', 70, 661, 180],
    ['——乙服务集成记录管理和密钥管理功能。', 92, 642, 250],
    ['——丙目录提供记录存储与查询服务。', 92, 623, 220],
  ].map(([str, x, y, width]) => ({
    str,
    transform: [11, 0, 0, 11, x, y],
    width,
    height: 11,
  }));
  const markdown = buildMarkdown([{
    number: 1,
    width: 612,
    height: 792,
    lines: buildLines(items),
    images: [],
  }], { title: '列表', sourceName: 'list.pdf' });
  assert.match(markdown, /其中：\n\n- 甲服务后台对外服务/);
  assert.match(markdown, /- 甲服务后台对外服务[^\n]*继续说明第一项的剩余内容。/);
  assert.match(markdown, /- 乙服务集成记录管理和密钥管理功能。/);
  assert.match(markdown, /- 丙目录提供记录存储与查询服务。/);
});

test('字母有序列表与续行合并，不被当成表格', () => {
  const items = [
    ['a)', 91.9, 439.5, 8.6],
    [' ', 100.5, 439.5, 12.4],
    ['终端用户根据协议规范生成请求数据，发送给乙系统的甲服务后台。', 112.9, 439.5, 300],
    ['b)', 91.9, 420.8, 8.6],
    [' ', 100.5, 420.8, 12.4],
    ['甲服务后台接收请求数据后校验，校验失败则产生', 112.9, 420.8, 240],
    ['错误，返回响应数据给终端用户。', 112.9, 402.1, 180],
  ].map(([str, x, y, width]) => ({
    str,
    transform: [11, 0, 0, 11, x, y],
    width,
    height: str.trim() ? 11 : 0,
  }));
  const markdown = buildMarkdown([{
    number: 1,
    width: 612,
    height: 792,
    lines: buildLines(items),
    images: [],
  }], { title: '流程', sourceName: 'flow.pdf' });
  assert.match(markdown, /1\. 终端用户根据协议规范/);
  assert.match(markdown, /2\. 甲服务后台接收请求数据后校验，校验失败则产生错误，返回响应数据给终端用户。/);
  assert.ok(!markdown.includes('| a) |'), '有序列表不能被识别为表格');
});

test('同一单元格内的字符间距合并为一列', () => {
  const items = [
    ['编制', 65.7, 130, 22.1],
    [' ', 87.7, 130, 66],
    ['编制人甲', 153.7, 130, 33.1],
    [' ', 186.9, 130, 226.1],
    ['日', 413, 130, 11],
    [' ', 424, 130, 11],
    ['期', 435.1, 130, 11],
    [' ', 446.1, 130, 23.6],
    ['2024.1.2', 469.7, 130, 38.6],
    ['审核/会签', 65.7, 110.8, 44.1],
    [' ', 112.9, 110.8, 300],
    ['日', 413, 110.8, 11],
    [' ', 424, 110.8, 11],
    ['期', 435.1, 110.8, 11],
  ].map(([str, x, y, width]) => ({
    str,
    transform: [11, 0, 0, 11, x, y],
    width,
    height: str.trim() ? 11 : 0,
  }));
  const markdown = buildMarkdown([{
    number: 1,
    width: 612,
    height: 792,
    lines: buildLines(items),
    images: [],
  }], { title: '封面', sourceName: 'cover.pdf' });
  assert.match(markdown, /\| 编制 \| 编制人甲 \| 日期 \| 2024\.1\.2 \|/);
  assert.match(markdown, /\| 审核\/会签 \|\s+\| 日期 \|\s+\|/);
  assert.ok(!markdown.includes('| 日 | 期 |'), '日期不能拆成两列');
});

test('冒号结尾的短标签另起一段', () => {
  const items = [
    ['3 种证书的自检状态可设置如下：', 70, 700, 200],
    ['内置证书状态：', 70, 681, 80],
    ['1. 证书不存在', 90, 662, 80],
  ].map(([str, x, y, width]) => ({
    str,
    transform: [11, 0, 0, 11, x, y],
    width,
    height: 11,
  }));
  const markdown = buildMarkdown([{
    number: 1,
    width: 612,
    height: 792,
    lines: buildLines(items),
    images: [],
  }], { title: '自检', sourceName: 'self.pdf' });
  assert.match(markdown, /可设置如下：\n\n内置证书状态：\n\n1\. 证书不存在/);
});

test('按单元格裁剪框重建表格并移除重复文本行', () => {
  const ops = {
    constructPath: 1,
    eoClip: 2,
  };
  const rect = (x, y, w, h) => ({ fn: ops.constructPath, args: [[19], [x, y, w, h]] });
  const cells = [
    rect(75, 692, 75, 22), rect(152, 692, 71, 22), rect(224, 692, 249, 22), rect(474, 692, 46, 22),
    rect(75, 669, 75, 22), rect(152, 669, 71, 22), rect(224, 669, 249, 22), rect(474, 669, 46, 22),
  ];
  const fnArray = [];
  const argsArray = [];
  for (const cell of cells) {
    fnArray.push(cell.fn, ops.eoClip);
    argsArray.push(cell.args, null);
  }
  const opList = { fnArray, argsArray };
  const items = [
    ['原章节号', 91, 700, 44], ['现章节号', 165, 700, 44],
    ['修订内容说明', 315, 700, 66], ['备注', 485, 700, 22],
    ['1-7', 180, 677, 15], ['首次编制', 228, 677, 44],
  ].map(([str, x, y, width]) => ({
    str,
    transform: [11, 0, 0, 11, x, y],
    width,
    height: 11,
  }));
  const tables = extractPageTables(opList, { OPS: ops }, items, 595, 842);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].matrix, [
    ['原章节号', '现章节号', '修订内容说明', '备注'],
    ['', '1-7', '首次编制', ''],
  ]);
  const lines = [
    { y: 700, x: 91, text: '原章节号' },
    { y: 640, x: 91, text: '表外段落' },
  ];
  assert.deepEqual(consumeTableLines(lines, tables).map(line => line.text), ['表外段落']);
});

test('合并单元格用方向标记保留跨行跨列关系', () => {
  const ops = { constructPath: 1, eoClip: 2 };
  const rect = (x, y, w, h) => ({ fn: ops.constructPath, args: [[19], [x, y, w, h]] });
  const cells = [
    rect(75, 692, 75, 22), rect(152, 692, 71, 22),
    rect(75, 669, 148, 22),
  ];
  const fnArray = [];
  const argsArray = [];
  for (const cell of cells) {
    fnArray.push(cell.fn, ops.eoClip);
    argsArray.push(cell.args, null);
  }
  const items = [
    ['甲', 91, 700, 22], ['乙', 165, 700, 22], ['合并', 120, 677, 44],
  ].map(([str, x, y, width]) => ({
    str,
    transform: [11, 0, 0, 11, x, y],
    width,
    height: 11,
  }));
  const tables = extractPageTables({ fnArray, argsArray }, { OPS: ops }, items, 595, 842);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].matrix, [
    ['甲', '乙'],
    ['合并', '←'],
  ]);
});

test('目录页忽略，不输出混乱点线、页码或 [toc]', () => {
  assert.equal(isTocPage([{ text: '1. Introduction ........ 1' }]), false);
  assert.equal(isTocPage([
    { text: 'Contents' },
    { text: '1. Introduction ........ 1' },
    { text: '2. Scope ............... 1' },
    { text: '3. References .......... 2' },
  ]), true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-pdf-toc-'));
  try {
    const src = path.join(dir, 'toc.pdf');
    const out = path.join(dir, 'toc.md');
    fs.writeFileSync(src, makeTocPdf());
    const result = run([src, out]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const markdown = fs.readFileSync(out, 'utf8');
    assert.ok(!markdown.includes('[toc]'));
    assert.ok(!markdown.includes('.....'));
    assert.ok(!markdown.includes('Contents'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('粗体文本保留为 Markdown 粗体', () => {
  const items = [
    { str: '普通', transform: [11, 0, 0, 11, 42, 100], width: 22, height: 11 },
    { str: '加粗', transform: [11, 0, 0, 11, 64, 100], width: 22, height: 11, bold: true },
  ];
  const lines = buildLines(items);
  assert.equal(lines[0].formatted, '普通**加粗**');
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines,
    images: [],
  }], { title: '粗体', sourceName: 'bold.pdf' });
  assert.match(markdown, /普通\*\*加粗\*\*/);
});

test('PDF 标记的列表标签识别为无序列表并合并续行', () => {
  const items = [
    { str: '第一项', transform: [11, 0, 0, 11, 59, 100], width: 33, height: 11 },
    { str: '续行内容', transform: [11, 0, 0, 11, 59, 85], width: 44, height: 11 },
  ];
  const lines = buildLines(items);
  lines[0].list = true;
  lines[0].listLevel = 0;
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines,
    images: [],
  }], { title: '列表', sourceName: 'list.pdf' });
  assert.match(markdown, /- 第一项续行内容/);
});

test('列表标签与水平线从绘制操作符中提取', () => {
  const ops = {
    save: 1,
    restore: 2,
    transform: 3,
    beginMarkedContentProps: 4,
    beginMarkedContent: 5,
    endMarkedContent: 6,
    constructPath: 7,
    fill: 8,
    eoFill: 9,
  };
  const markerOps = {
    fnArray: [
      ops.beginMarkedContentProps, ops.constructPath, ops.fill, ops.endMarkedContent,
      ops.constructPath, ops.fill,
    ],
    argsArray: [
      ['Lbl'], [[19], [10, 10, 5, 5]], null, null,
      [[19], [0, 100, 300, 1]], null,
    ],
  };
  const markers = extractListMarkers(markerOps, { OPS: ops });
  assert.equal(markers.length, 1);
  assert.equal(markers[0].level, 0);
  const rules = extractHorizontalRules(markerOps, { OPS: ops }, 595);
  assert.equal(rules.length, 1);
  assert.ok(Math.abs(rules[0].y - 100.5) < 0.01);
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [{ text: '上', formatted: '上', x: 40, y: 200, fontSize: 11, cells: ['上'], cellX: [40] }],
    images: [],
    rules: [{ y: 150 }],
  }], { title: '分割线', sourceName: 'rule.pdf' });
  assert.match(markdown, /上\n\n---/);
});

test('脚注索引转为 GFM 脚注引用，注定义移到文末', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-pdf-fn-'));
  try {
    const src = path.join(dir, 'fn.pdf');
    const out = path.join(dir, 'fn.md');
    fs.writeFileSync(src, makeFootnotePdf());
    const result = run([src, out]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const markdown = fs.readFileSync(out, 'utf8');
    assert.match(markdown, /Body text with enough characters for import\.\[\^1\]/);
    assert.match(markdown, /\[\^1\]: Footnote body\./);
    assert.ok(!markdown.includes('| Note'));
    assert.ok(!markdown.includes('- 1 -'), '页码不能被吞进脚注或正文');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('有序列表项中的粗体与脚注引用保留格式', () => {
  const items = [
    ['（1）', 111, 500, 30],
    ['示例条目内容', 141, 500, 140, true],
    ['[', 295, 505, 3, false, 10],
    ['3', 298, 505, 5, false, 10],
    [']', 303, 505, 3, false, 10],
  ].map(([str, x, y, width, bold, size]) => ({
    str,
    transform: [size || 16, 0, 0, size || 16, x, y],
    width,
    height: size || 16,
    bold: Boolean(bold),
  }));
  const lines = buildLines(items);
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines,
    images: [],
  }], { title: '脚注列表', sourceName: 'fn-list.pdf' });
  assert.match(markdown, /1\. \*\*示例条目内容\*\*\s*\[\^3\]/);
});

test('填充加描边的伪粗体文本识别为粗体', () => {
  const ops = { setTextRenderingMode: 1, showText: 2 };
  const opList = {
    fnArray: Array.from({ length: 3 }, () => [ops.setTextRenderingMode, ops.showText]).flat(),
    argsArray: [
      [0], [[{ unicode: '1.' }]],
      [2], [[{ unicode: '示例文本' }]],
      [0], [[{ unicode: '普通' }]],
    ],
  };
  const runs = extractPaintedBoldRuns(opList, { OPS: ops });
  const items = [{ str: '1.' }, { str: '示例文本' }, { str: '普通' }];
  markPaintedBold(items, runs);
  assert.equal(items[0].bold, undefined);
  assert.equal(items[1].bold, true);
  assert.equal(items[2].bold, undefined);
});

test('中文一级标题、中文括号有序列表与无空格编号列表', () => {
  const makeLine = (text, formatted = text, y = 700) => ({
    text,
    formatted,
    x: 111,
    y,
    fontSize: 16,
    cells: [text],
    cellX: [111],
  });
  const lines = [
    makeLine('一、总则', '一、总则', 760),
    makeLine('（一）适用范围', '**（一）适用范围**', 730),
    makeLine('符合以下情形之一的示例内容：', '符合以下情形之一的示例内容：', 700),
    makeLine('1.其他业务场景中符合上述规则的；', '1.其他业务场景中符合上述规则的；', 670),
    makeLine('2.示例条目按照通用规则识别重点内容。', '2.示例条目按照通用规则识别重点内容。', 640),
    makeLine('三、处理流程', '三、处理流程', 610),
    makeLine('（一）内容识别', '**（一）内容识别**', 580),
    makeLine('示例条目在重点内容清单基础上开展工作。', '示例条目在重点内容清单基础上开展工作。', 550),
  ];
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines,
    images: [],
  }], { title: '结构', sourceName: 'structure.pdf' });
  assert.match(markdown, /^## 一、总则$/m);
  assert.match(markdown, /^### 适用范围$/m);
  assert.match(markdown, /^1\. 其他业务场景中符合上述规则的；$/m);
  assert.match(markdown, /^2\. 示例条目按照通用规则识别重点内容。$/m);
  assert.match(markdown, /^## 三、处理流程$/m);
  assert.match(markdown, /^1\. 内容识别$/m);
  assert.match(markdown, /^    示例条目在重点内容清单基础上开展工作。$/m);
});

test('粗体编号段落后的有序列表嵌套缩进', () => {
  const line = (text, formatted, y) => ({
    text,
    formatted,
    x: 111,
    y,
    fontSize: 16,
    cells: [text],
    cellX: [111],
  });
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [
      line('1.示例条目在业务场景中符合以下情形之一的，应当提交审核：', '**1.示例条目在业务场景中符合以下情形之一的，应当提交审核：**', 700),
      line('1. 提交重点内容说明；', '1. 提交重点内容说明；', 670),
      line('2. 累计提交大量说明材料。', '2. 累计提交大量说明材料。', 640),
    ],
    images: [],
  }], { title: '层次', sourceName: 'levels.pdf' });
  assert.match(markdown, /^1\. \*\*示例条目在业务场景中符合以下情形之一的，应当提交审核：\*\*$/m);
  assert.match(markdown, /^    1\. 提交重点内容说明；$/m);
  assert.match(markdown, /^    2\. 累计提交大量说明材料。$/m);
});

test('小字号文字聚集区域识别为流程图渲染区域', () => {
  const line = (text, x, y, fontSize) => ({
    text,
    x,
    xEnd: x + text.length * fontSize,
    y,
    fontSize,
    cells: [text],
    cellX: [x],
  });
  const lines = [
    line('处理流程如下：', 100, 705, 16),
    line('准备申请材料', 233, 676, 10.5),
    line('内容识别', 264, 637, 10.5),
    line('实施审核', 66, 529, 10.5),
    line('明确申报主体', 87, 488, 10.5),
    line('开展示例处理活动', 66, 315, 10.5),
    line('（一）内容识别', 111, 256, 16),
  ];
  const regions = findDiagramRegions(lines, 16, 595, 842, []);
  assert.equal(regions.length, 1);
  assert.ok(regions[0].y0 < 315 && regions[0].y1 > 676);
  assert.ok(regions[0].y1 < 705, '流程图区域不能盖住上方正文');
  assert.ok(regions[0].y0 > 256, '流程图区域不能盖住下方标题');
});

test('中文逐字空格归一化与标准章节标题识别', () => {
  const items = [
    { str: '本 文 件 按 照 标 准 起 草。', transform: [9.7, 0, 0, 9.7, 92, 662], width: 120, height: 9.7 },
  ];
  const lines = buildLines(items);
  assert.equal(lines[0].text, '本文件按照标准起草。');
  assert.equal(lines[0].formatted, '本文件按照标准起草。');

  const line = (text, formatted, y, fontSize = 9.7) => ({
    text,
    formatted,
    x: 71,
    y,
    fontSize,
    cells: [text],
    cellX: [71],
  });
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [
      line('1范围', '1范围', 700),
      line('本文件规定了基本要求。', '本文件规定了基本要求。', 680),
      line('注1：说明文字。', '注1：说明文字。', 665, 8.3),
      line('2规范性引用文件', '2规范性引用文件', 640),
      line('本文件没有规范性引用文件。', '本文件没有规范性引用文件。', 620),
    ],
    images: [],
  }], { title: '标准', sourceName: 'standard.pdf' });
  assert.match(markdown, /^## 1 范围$/m);
  assert.match(markdown, /^## 2 规范性引用文件$/m);
  assert.match(markdown, /本文件规定了基本要求。\n\n注1：说明文字。\n\n## 2 规范性引用文件/);
});

test('页眉、页脚与页码从正文中移除', () => {
  const makeLine = (text, y, fontSize) => ({
    text,
    formatted: text,
    x: 70,
    xEnd: 200,
    y,
    fontSize,
    cells: [text],
    cellX: [70],
  });
  const pages = [
    {
      height: 842,
      bodySize: 11,
      lines: [makeLine('公司页眉', 800, 9), makeLine('正文第一页', 500, 11), makeLine('1', 58, 9)],
    },
    {
      height: 842,
      bodySize: 11,
      lines: [makeLine('公司页眉', 800, 9), makeLine('正文第二页', 500, 11), makeLine('Ⅱ', 58, 9)],
    },
  ];
  stripRepeatedFurniture(pages);
  assert.deepEqual(pages.map(page => page.lines.map(line => line.text)), [
    ['正文第一页'],
    ['正文第二页'],
  ]);
});

test('上标指数转 Unicode，纯装饰横线不进入正文', () => {
  const items = [
    { str: '10', transform: [11, 0, 0, 11, 70, 100], width: 11, height: 11 },
    { str: '-5', transform: [6, 0, 0, 6, 81, 104], width: 8, height: 6 },
    { str: 'm/s', transform: [11, 0, 0, 11, 89, 100], width: 16, height: 11 },
    { str: '2', transform: [6, 0, 0, 6, 105, 104], width: 4, height: 6 },
  ];
  const lines = buildLines(items);
  assert.match(lines[0].formatted, /10⁻⁵m\/s²/);
  assert.ok(!lines[0].formatted.includes('<sup>'));

  const pages = [{
    height: 842,
    bodySize: 11,
    lines: [
      { text: '正文', formatted: '正文', x: 70, xEnd: 90, y: 500, fontSize: 11, cells: ['正文'], cellX: [70] },
      { text: '———————————', formatted: '———————————', x: 237, xEnd: 400, y: 300, fontSize: 11, cells: ['———————————'], cellX: [237] },
    ],
  }];
  stripRepeatedFurniture(pages);
  assert.deepEqual(pages[0].lines.map(line => line.text), ['正文']);
});

test('中文括号长条目识别为有序列表并合并续行', () => {
  const line = (text, x, y) => ({
    text,
    formatted: text,
    x,
    xEnd: x + text.length * 16,
    y,
    fontSize: 16,
    cells: [text],
    cellX: [x],
  });
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [
      line('一、通用原则', 122, 700),
      line('（一）为保障示例流程、公共秩序或者公共利益，需', 122, 660),
      line('要遵守的；', 90, 630),
    ],
    images: [],
  }], { title: '原则', sourceName: 'principles.pdf' });
  assert.match(markdown, /^1\. 为保障示例流程、公共秩序或者公共利益，需要遵守的；$/m);
});

test('编号格式示意转为对齐表格，子项保持有序列表', () => {
  const line = (text, x, y, cells = [text], cellX = [x]) => ({
    text,
    formatted: text,
    x,
    xEnd: x + text.length * 16,
    y,
    fontSize: 16,
    cells,
    cellX,
  });
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [
      line('（1）字段：共 6 位', 122, 700),
      line('A A A A A Z(A)', 114, 670, ['A', 'A', 'A', 'A', 'A', 'Z(A)'], [114, 130, 213, 229, 312, 427]),
      line('甲字段乙字段丙字段丁字段', 90, 640, ['甲字段', '乙字段', '丙字段', '丁字段'], [90, 178, 306, 386]),
      line('1) 甲字段说明', 142, 610),
      line('2) 乙字段说明', 142, 580),
      line('（2）名称：某一类名称。', 122, 550),
    ],
    images: [],
  }], { title: '格式', sourceName: 'format.pdf' });
  assert.match(markdown, /^1\. 字段：共 6 位$/m);
  assert.match(markdown, /^\s*\| A A \| A A \| A \| Z\(A\) \|$/m);
  assert.match(markdown, /^\s*\|---\|---\|---\|---\|$/m);
  assert.match(markdown, /^\s*\| 甲字段 \| 乙字段 \| 丙字段 \| 丁字段 \|$/m);
  assert.match(markdown, /^1\. 甲字段说明$/m);
  assert.match(markdown, /^2\. 乙字段说明$/m);
  assert.match(markdown, /^2\. 名称：某一类名称。$/m);
});

test('封面标题、部分标题与中文编号标题层级递减', () => {
  const line = (text, x, y, fontSize = 16) => ({
    text,
    formatted: text,
    x,
    xEnd: x + text.length * fontSize,
    y,
    fontSize,
    cells: [text],
    cellX: [x],
  });
  const markdown = buildMarkdown([
    {
      number: 1,
      width: 595,
      height: 842,
      lines: [
        line('示例文档', 120, 560, 24),
        line('总览', 120, 520, 24),
      ],
      images: [],
    },
    {
      number: 2,
      width: 595,
      height: 842,
      lines: [
        line('第一部分', 120, 740, 18),
        line('一、基础规则', 120, 700, 16),
        line('（一）基本说明。', 120, 660, 16),
        line('1．条目内容。', 120, 620, 16),
        line('2．条目说明。', 120, 580, 16),
        line('这是一段用于验证层级识别的普通正文内容，不包含任何真实文档信息。', 120, 540, 16),
        line('这是另一段用于验证层级识别的普通正文内容，用来提供足够的正文统计样本。', 120, 500, 16),
        line('这是第三段用于验证层级识别的普通正文内容，确保正文字号占主要比例。', 120, 460, 16),
      ],
      images: [],
    },
  ], { title: '示例文档总览', sourceName: 'sample.pdf' });
  assert.match(markdown, /^# 示例文档总览$/m);
  assert.match(markdown, /^## 第一部分$/m);
  assert.match(markdown, /^### 一、基础规则$/m);
  assert.match(markdown, /^#### 基本说明$/m);
  assert.match(markdown, /^1\. 条目内容。$/m);
  assert.match(markdown, /^2\. 条目说明。$/m);
});

test('伪粗体渲染模式受图形状态栈约束', () => {
  const ops = { save: 1, restore: 2, setTextRenderingMode: 3, showText: 4 };
  const opList = {
    fnArray: [ops.save, ops.setTextRenderingMode, ops.showText, ops.restore, ops.showText],
    argsArray: [[], [2], [[{ unicode: '标题' }]], [], [[{ unicode: '正文' }]]],
  };
  const runs = extractPaintedBoldRuns(opList, { OPS: ops });
  assert.deepEqual(runs, [
    { text: '标题', bold: true },
    { text: '正文', bold: false },
  ]);
});

test('全角编号、圈号子项与跨段落列表延续', () => {
  const line = (text, y) => ({
    text,
    formatted: text,
    x: 120,
    xEnd: 120 + text.length * 16,
    y,
    fontSize: 16,
    cells: [text],
    cellX: [120],
  });
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [
      line('1．步骤说明：', 700),
      line('（1）条目一。', 670),
      line('（2）条目二：', 640),
      line('①子项甲；', 610),
      line('②子项乙。', 580),
      line('2．后续步骤：', 550),
      line('（1）后续条目；', 520),
      line('技术说明：中间说明。', 490),
      line('（2）后续条目二；', 460),
      line('（3）后续条目三。', 430),
      line('3．结果说明：', 400),
      line('测量结果包括：', 370),
      line('（1）结果一；', 340),
      line('（2）结果二。', 310),
    ],
    images: [],
  }], { title: '列表示意', sourceName: 'lists.pdf' });
  assert.match(markdown, /^1\. 步骤说明：$/m);
  assert.match(markdown, /^    1\. 条目一。$/m);
  assert.match(markdown, /^    2\. 条目二：$/m);
  assert.match(markdown, /^        1\. 子项甲；$/m);
  assert.match(markdown, /^        2\. 子项乙。$/m);
  assert.match(markdown, /^2\. 后续步骤：$/m);
  assert.match(markdown, /^    1\. 后续条目；$/m);
  assert.match(markdown, /^        技术说明：中间说明。$/m);
  assert.match(markdown, /^    2\. 后续条目二；$/m);
  assert.match(markdown, /^    3\. 后续条目三。$/m);
  assert.match(markdown, /^3\. 结果说明：$/m);
  assert.match(markdown, /^    测量结果包括：$/m);
  assert.match(markdown, /^    1\. 结果一；$/m);
  assert.match(markdown, /^    2\. 结果二。$/m);
});

test('说明与技术说明同层并恢复外层编号', () => {
  const line = (text, y) => ({
    text,
    formatted: text,
    x: 120,
    xEnd: 120 + text.length * 16,
    y,
    fontSize: 16,
    cells: [text],
    cellX: [120],
  });
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [
      line('（1）主条目内容。', 700),
      line('说明：', 670),
      line('1．第一条；', 640),
      line('2．第二条。', 610),
      line('技术说明：', 580),
      line('1．子项一；', 550),
      line('2．子项二。', 520),
      line('（2）下一条目。', 490),
    ],
    images: [],
  }], { title: '说明层级', sourceName: 'notes.pdf' });
  assert.match(markdown, /^1\. 主条目内容。$/m);
  assert.match(markdown, /^    说明：$/m);
  assert.match(markdown, /^    1\. 第一条；$/m);
  assert.match(markdown, /^    2\. 第二条。$/m);
  assert.match(markdown, /^    技术说明：$/m);
  assert.match(markdown, /^    1\. 子项一；$/m);
  assert.match(markdown, /^    2\. 子项二。$/m);
  assert.match(markdown, /^2\. 下一条目。$/m);
});

test('罗马数字有序列表与同类序号层级', () => {
  const line = (text, y) => ({
    text,
    formatted: text,
    x: 120,
    xEnd: 120 + text.length * 16,
    y,
    fontSize: 16,
    cells: [text],
    cellX: [120],
  });
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [
      line('1．主项：', 700),
      line('i．子项一；', 670),
      line('ii．子项二；', 640),
      line('III．子项三。', 610),
      line('2．下一项。', 580),
    ],
    images: [],
  }], { title: '罗马序号', sourceName: 'roman.pdf' });
  assert.match(markdown, /^1\. 主项：$/m);
  assert.match(markdown, /^    1\. 子项一；$/m);
  assert.match(markdown, /^    2\. 子项二；$/m);
  assert.match(markdown, /^    3\. 子项三。$/m);
  assert.match(markdown, /^2\. 下一项。$/m);
});

test('Unicode 圈号、括号数字与中文括号序号', () => {
  const line = (text, y) => ({
    text,
    formatted: text,
    x: 120,
    xEnd: 120 + text.length * 16,
    y,
    fontSize: 16,
    cells: [text],
    cellX: [120],
  });
  const render = lines => buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines,
    images: [],
  }], { title: '序号', sourceName: 'markers.pdf' });
  const paren = render([line('⑴甲；', 700), line('⑵乙。', 670)]);
  assert.match(paren, /^1\. 甲；$/m);
  assert.match(paren, /^2\. 乙。$/m);
  const cnParen = render([line('㈠丙；', 700), line('㈡丁。', 670)]);
  assert.match(cnParen, /^1\. 丙；$/m);
  assert.match(cnParen, /^2\. 丁。$/m);
  const decimal = render([line('⒈戊；', 700), line('⒉己。', 670)]);
  assert.match(decimal, /^1\. 戊；$/m);
  assert.match(decimal, /^2\. 己。$/m);
});

test('说明后编号独立成行且缩进更深的同类序号可重新嵌套', () => {
  const line = (text, y, x = 120) => ({
    text,
    formatted: text,
    x,
    xEnd: x + text.length * 16,
    y,
    fontSize: 16,
    cells: [text],
    cellX: [x],
  });
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [
      line('说明：', 700),
      line('1．1A001 项内容；', 670),
      line('2．1A001 项补充。', 640),
      line('1．主项：', 610),
      line('a．子项甲；', 580, 140),
      line('b．子项乙；', 550, 140),
      line('2．下一项。', 520),
    ],
    images: [],
  }], { title: '换行与缩进', sourceName: 'breaks.pdf' });
  assert.match(markdown, /^说明：$/m);
  assert.match(markdown, /^1\. 1A001 项内容；$/m);
  assert.match(markdown, /^2\. 1A001 项补充。$/m);
  assert.match(markdown, /^1\. 主项：$/m);
  assert.match(markdown, /^    1\. 子项甲；$/m);
  assert.match(markdown, /^    2\. 子项乙；$/m);
  assert.match(markdown, /^2\. 下一项。$/m);
});

test('跨页段落与说明标签自动换行，粗体内上标不拆断标记', () => {
  const line = (text, formatted, y, fontSize = 16) => ({
    text,
    formatted,
    x: 90,
    xEnd: 90 + text.length * fontSize,
    y,
    fontSize,
    cells: [text],
    cellX: [90],
  });
  const markdown = buildMarkdown([
    {
      number: 1,
      width: 595,
      height: 842,
      lines: [line('前一段内容。', '前一段内容。', 100)],
      images: [],
    },
    {
      number: 2,
      width: 595,
      height: 842,
      lines: [line('1A001 标题内容。', '**1A001 标题内容。**', 750)],
      images: [],
    },
    {
      number: 3,
      width: 595,
      height: 842,
      lines: [
        line('说明：第一条内容。', '**说明**：第一条内容。', 700, 14),
        line('技术说明：第二条内容。', '**技术说明**：第二条内容。', 670, 14),
      ],
      images: [],
    },
  ], { title: '换行', sourceName: 'breaks.pdf' });
  assert.match(markdown, /^前一段内容。$/m);
  assert.match(markdown, /^\*\*1A001 标题内容。\*\*$/m);
  assert.match(markdown, /^\*\*说明\*\*：第一条内容。$/m);
  assert.match(markdown, /^\*\*技术说明\*\*：第二条内容。$/m);
  assert.ok(markdown.indexOf('前一段内容。') < markdown.indexOf('**1A001 标题内容。**'));

  const items = [
    { str: '示例（ClF', transform: [16, 0, 0, 16, 100, 700], width: 64, height: 16, bold: true },
    { str: '3', transform: [9, 0, 0, 9, 164, 704], width: 5, height: 9, bold: true },
    { str: '）。', transform: [16, 0, 0, 16, 169, 700], width: 20, height: 16, bold: true },
  ];
  const lines = buildLines(items);
  assert.match(lines[0].formatted, /^\*\*示例（ClF³）。\*\*$/);
});

test('说明标签后的有序列表独立成表，伪粗体匹配兼容微符号', () => {
  const line = (text, formatted, y, fontSize = 14) => ({
    text,
    formatted,
    x: 118,
    xEnd: 118 + text.length * fontSize,
    y,
    fontSize,
    cells: [text],
    cellX: [118],
  });
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [
      line('1A001 条目：', '**1A001 条目：**', 700, 16),
      line('a．甲；', 'a．甲；', 670),
      line('b．乙。', 'b．乙。', 640),
      line('说明：', '**说明**：', 610),
      line('1．说明项一；', '1．说明项一；', 580),
      line('2．说明项二。', '2．说明项二。', 550),
      line('1A002 下一条目。', '**1A002 下一条目。**', 520, 16),
    ],
    images: [],
  }], { title: '说明列表', sourceName: 'notes.pdf' });
  assert.match(markdown, /^    \*\*说明\*\*：$/m);
  assert.match(markdown, /^    1\. 说明项一；$/m);
  assert.match(markdown, /^    2\. 说明项二。$/m);
  assert.match(markdown, /^\*\*1A002 下一条目。\*\*$/m);

  const ops = { setTextRenderingMode: 1, showText: 2 };
  const opList = {
    fnArray: [ops.setTextRenderingMode, ops.showText],
    argsArray: [[2], [[{ unicode: '10µm' }]]],
  };
  const items = [{ str: '10μm' }];
  markPaintedBold(items, extractPaintedBoldRuns(opList, { OPS: ops }));
  assert.equal(items[0].bold, true);
});

test('例如标签换行与单字母 c 默认识别为字母序号', () => {
  const line = (text, y) => ({
    text,
    formatted: text,
    x: 120,
    xEnd: 120 + text.length * 16,
    y,
    fontSize: 16,
    cells: [text],
    cellX: [120],
  });
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [
      line('1．条目：', 700),
      line('例如：示例内容。', 670),
      line('2．下一条目。', 640),
    ],
    images: [],
  }], { title: '例如', sourceName: 'example.pdf' });
  assert.match(markdown, /^1\. 条目：$/m);
  assert.match(markdown, /^    例如：示例内容。$/m);
  assert.match(markdown, /^2\. 下一条目。$/m);

  const letter = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [line('c．条目内容。', 700)],
    images: [],
  }], { title: '字母', sourceName: 'letter.pdf' });
  assert.match(letter, /^3\. 条目内容。$/m);
});

test('提取 PDF 内嵌图片到资源目录并按位置插入 Markdown', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-pdf-img-'));
  try {
    const src = path.join(dir, 'figure.pdf');
    const out = path.join(dir, 'figure.md');
    const assets = path.join(dir, 'assets');
    fs.writeFileSync(src, makeTextWithImagePdf());
    const result = run([src, out, `--assets=${assets}`]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const markdown = fs.readFileSync(out, 'utf8');
    assert.match(markdown, /!\[图\]\(assets\/fig-p1-1\.png\)/);
    assert.ok(markdown.indexOf('Before image paragraph.') < markdown.indexOf('![图]'));
    assert.ok(markdown.indexOf('![图]') < markdown.indexOf('After image paragraph.'));
    const png = fs.readFileSync(path.join(assets, 'fig-p1-1.png'));
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(png.readUInt32BE(16), 16);
    assert.equal(png.readUInt32BE(20), 16);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('扫描/影印 PDF 报错且不生成输出', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-pdf-scan-'));
  try {
    const src = path.join(dir, 'scan.pdf');
    const out = path.join(dir, 'scan.md');
    fs.writeFileSync(src, makeImageOnlyPdf());
    const result = run([src, out]);
    assert.equal(result.status, 4);
    assert.match(result.stderr, /PDF_SCANNED/);
    assert.ok(!fs.existsSync(out));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('加密与权限保护 PDF 报错且不生成输出', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-pdf-enc-'));
  try {
    for (const [name, base64] of [
      ['encrypted.pdf', ENCRYPTED_PDF_BASE64],
      ['owner-encrypted.pdf', OWNER_ENCRYPTED_PDF_BASE64],
    ]) {
      const source = path.join(dir, name);
      fs.writeFileSync(source, Buffer.from(base64, 'base64'));
      const out = path.join(dir, `${name}.md`);
      const result = run([source, out]);
      assert.equal(result.status, 3, `${name}: ${result.stderr}`);
      assert.match(result.stderr, /PDF_ENCRYPTED/);
      assert.ok(!fs.existsSync(out));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('终端透明加密 PDF 识别为 E-SafeNet 保护并给出指引', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-pdf-esafe-'));
  try {
    const source = path.join(dir, 'esafenet.pdf');
    fs.writeFileSync(source, Buffer.from('xx\x00E-SafeNet\x00LOCK\x00\x00data', 'latin1'));
    const out = path.join(dir, 'esafenet.md');
    const result = run([source, out]);
    assert.equal(result.status, 3, result.stderr);
    assert.match(result.stderr, /PDF_PROTECTED/);
    assert.match(result.stderr, /E-SafeNet/);
    assert.match(result.stderr, /白名单|另存/);
    assert.ok(!fs.existsSync(out));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('损坏、空 PDF 报错且不覆盖已有输出', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-pdf-bad-'));
  try {
    const corrupt = path.join(dir, 'broken.pdf');
    fs.writeFileSync(corrupt, 'not a pdf');
    const out = path.join(dir, 'broken.md');
    const corruptResult = run([corrupt, out]);
    assert.equal(corruptResult.status, 5);
    assert.match(corruptResult.stderr, /PDF_UNREADABLE/);
    assert.ok(!fs.existsSync(out));

    const empty = path.join(dir, 'empty.pdf');
    fs.writeFileSync(empty, makeEmptyPdf());
    const emptyResult = run([empty, out]);
    assert.equal(emptyResult.status, 6);
    assert.match(emptyResult.stderr, /PDF_EMPTY/);
    assert.ok(!fs.existsSync(out));

    fs.writeFileSync(out, 'keep me');
    const overwrite = run([corrupt, out]);
    assert.equal(overwrite.status, 5);
    assert.equal(fs.readFileSync(out, 'utf8'), 'keep me', '失败时不能破坏已有 Markdown');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('封面标题跨行合并且封面副标题不升级为标题', () => {
  const line = (text, x, y, fontSize) => ({
    text, formatted: text, x, y, fontSize, cells: [text], cellX: [x],
  });
  const markdown = buildMarkdown([
    {
      number: 1,
      width: 595,
      height: 842,
      lines: [
        line('示例标题', 117, 700, 35),
        line('测试主题', 117, 660, 35),
        line('Sample Subtitle', 117, 600, 25),
        line('示例编制单位', 117, 570, 25),
        line('2026年1月', 117, 540, 25),
      ],
      images: [],
    },
    {
      number: 2,
      width: 595,
      height: 842,
      lines: [
        line('正文段落内容用于确定正文字号并验证标题层级。', 70, 700, 11),
        line('正文段落内容用于确定正文字号并验证标题层级。', 70, 680, 11),
        line('正文段落内容用于确定正文字号并验证标题层级。', 70, 660, 11),
        line('正文段落内容用于确定正文字号并验证标题层级。', 70, 640, 11),
        line('正文段落内容用于确定正文字号并验证标题层级。', 70, 620, 11),
        line('正文段落内容用于确定正文字号并验证标题层级。', 70, 600, 11),
        line('正文段落内容用于确定正文字号并验证标题层级。', 70, 580, 11),
        line('正文段落内容用于确定正文字号并验证标题层级。', 70, 560, 11),
      ],
      images: [],
    },
  ], { title: '《示例标题测试主题》', sourceName: 'sample.pdf' });
  assert.match(markdown, /^# 示例标题测试主题$/m);
  assert.match(markdown, /^Sample Subtitle$/m);
  assert.ok(!/^## Sample Subtitle$/m.test(markdown));
  assert.ok(!/^## 示例编制单位$/m.test(markdown));
});

test('英文编号标题跨行合并与附录罗马数字层级', () => {
  const line = (text, x, y, fontSize) => ({
    text, formatted: text, x, y, fontSize, cells: [text], cellX: [x],
  });
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [
      line('1. Overview', 70, 720, 14),
      line('Body paragraph text.', 70, 700, 11),
      line('1.1 Scope and', 70, 670, 12),
      line('limits', 70, 650, 12),
      line('Body paragraph text.', 70, 630, 11),
      line('Appendix 1', 70, 580, 11),
      line('Sample principles', 82, 550, 24),
      line('for testing', 200, 520, 24),
      line('Ⅱ . Risk levels', 70, 470, 12),
      line('1. Low risk', 70, 450, 11),
      line('Risk description.', 70, 430, 11),
      line('low-', 70, 400, 11),
      line('resource', 70, 380, 11),
      line('Body paragraph text used to determine the body font size.', 70, 340, 11),
      line('Body paragraph text used to determine the body font size.', 70, 320, 11),
      line('Body paragraph text used to determine the body font size.', 70, 300, 11),
      line('Body paragraph text used to determine the body font size.', 70, 280, 11),
      line('Body paragraph text used to determine the body font size.', 70, 260, 11),
      line('Body paragraph text used to determine the body font size.', 70, 240, 11),
      line('Body paragraph text used to determine the body font size.', 70, 220, 11),
      line('Body paragraph text used to determine the body font size.', 70, 200, 11),
    ],
    images: [],
  }], { title: 'Sample', sourceName: 'sample.pdf' });
  assert.match(markdown, /^## 1\. Overview$/m);
  assert.match(markdown, /^### 1\.1 Scope and limits$/m);
  assert.match(markdown, /^## Appendix 1 Sample principles for testing$/m);
  assert.match(markdown, /^### II\. Risk levels$/m);
  assert.match(markdown, /^#### 1\. Low risk$/m);
  assert.match(markdown, /low-resource/);
});

test('专栏提示块独立成段且不被列表缩进吞并', () => {
  const line = (text, x, y, fontSize = 11) => ({
    text, formatted: text, x, y, fontSize, cells: [text], cellX: [x],
  });
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [
      line('1. 示例条目。', 94, 700),
      line('专栏一：示例专栏', 186, 670),
      line('专栏正文第一行。', 107, 650),
      line('专栏正文第二行。', 84, 630),
    ],
    images: [],
  }], { title: '示例', sourceName: 'sample.pdf' });
  assert.match(markdown, /^1\. 示例条目。$/m);
  assert.match(markdown, /^专栏一：示例专栏$/m);
  assert.match(markdown, /^专栏正文第一行。专栏正文第二行。$/m);
  assert.ok(!/^    专栏一/m.test(markdown));
});


test('字母间距异常文本从 TJ 间距恢复单词边界', () => {
  const glyphs = [
    { unicode: 'a' }, { unicode: 'p' }, { unicode: 'p' }, { unicode: 'l' }, { unicode: 'e' },
    -88.9,
    { unicode: 'p' }, { unicode: 'i' }, { unicode: 'e' },
  ];
  assert.equal(reconstructShowText(glyphs), 'apple pie');
  const item = { str: 'a p p l e p i e', transform: [11, 0, 0, 11, 70, 600] };
  const opList = { fnArray: [1, 2], argsArray: [[1, 0, 0, 1, 70, 600], [glyphs]] };
  repairLetterSpacedItems([item], opList, { setTextMatrix: 1, showText: 2 });
  assert.equal(item.str, 'apple pie');
  assert.equal(isLetterSpaced('a p p l e p i e'), true);
  assert.equal(isLetterSpaced('apple pie'), false);
});

test('无边框映射表按列坐标重建为五列表格', () => {
  const item = (str, x, y) => ({ str, transform: [11, 0, 0, 11, x, y], width: str.length * 11, height: 11 });
  const page = {
    number: 1,
    width: 600,
    height: 800,
    items: [
      item('示例映射表', 130, 600),
      item('类别甲', 150, 550), item('类别乙', 280, 550), item('类别丙', 370, 550),
      item('主要风险一', 70, 500), item('子风险一', 120, 500), item('风险条目一', 170, 500), item('3.1.1 (a)', 280, 500), item('·措施一', 370, 500),
      item('主要风险二', 70, 400), item('子风险二', 120, 400), item('风险条目二', 170, 400), item('3.2.1 (a)', 280, 400), item('·措施二', 370, 400),
      item('主要风险三', 70, 300), item('子风险三', 120, 300), item('风险条目三', 170, 300), item('3.3.1 (a)', 280, 300), item('·措施三', 370, 300),
    ],
  };
  const tables = extractColumnTables([page], {
    cnHeader: ['类别甲', '类别乙', '类别丙'],
    cnAnchors: ['类别乙', '类别丙'],
    outputZhHeader: ['大类', '小类', '条目', '措施', '保障'],
  });
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].pages, [1]);
  assert.match(tables[0].markdown, /^示例映射表\n\n\| 大类 \| 小类 \| 条目 \| 措施 \| 保障 \|/);
  assert.match(tables[0].markdown, /\| 主要风险一 \| 子风险一 \| 风险条目一 \| 3\.1\.1 \(a\) \| 措施一 \|/);
  assert.match(tables[0].markdown, /\| 主要风险二 \| 子风险二 \| 风险条目二 \| 3\.2\.1 \(a\) \| 措施二 \|/);
});

test('跨行括号编号续行并入上一段而不误判为列表', () => {
  const line = (text, y) => ({ text, formatted: text, x: 70, y, fontSize: 11, cells: [text], cellX: [70] });
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [
      line('正文内容用于确定正文字号并验证续行合并。', 720),
      line('正文内容用于确定正文字号并验证续行合并。', 700),
      line('正文内容用于确定正文字号并验证续行合并。', 680),
      line('正文内容用于确定正文字号并验证续行合并。', 660),
      line('正文内容用于确定正文字号并验证续行合并。', 640),
      line('正文内容用于确定正文字号并验证续行合并。', 620),
      line('相关原则见（Appendix', 600),
      line('1). Starting from dimensions.', 580),
    ],
    images: [],
  }], { title: '示例', sourceName: 'sample.pdf' });
  assert.match(markdown, /相关原则见（Appendix 1\)\. Starting from dimensions\./);
  assert.ok(!/^1\. /m.test(markdown));
});


test('旋转大字号水印文本被过滤而正文保留', () => {
  const items = [
    { str: '正文一', transform: [10, 0, 0, 10, 70, 600], height: 10, width: 30 },
    { str: '内部水印', transform: [15, 15, -15, 15, 100, 500], height: 21, width: 80 },
    { str: '正文二', transform: [10, 0, 0, 10, 70, 580], height: 10, width: 30 },
  ];
  const filtered = filterWatermarkItems(items);
  assert.deepEqual(filtered.map(item => item.str), ['正文一', '正文二']);
});

test('描边网格附录表按列与行重建', () => {
  const item = (str, x, y) => ({ str, transform: [10, 0, 0, 10, x, y], width: str.length * 10, height: 10 });
  const page = {
    number: 1,
    width: 800,
    height: 600,
    items: [
      item('表 A.1 示例表', 100, 500),
      item('1', 60, 450), item('项目一', 120, 450), item('内容一', 300, 450),
      item('2', 60, 420), item('项目二', 120, 420), item('内容二', 300, 420),
    ],
    strokeLines: {
      horizontal: [{ x0: 50, x1: 750, y: 470 }, { x0: 50, x1: 750, y: 435 }, { x0: 50, x1: 750, y: 405 }],
      vertical: [
        { x: 50, y0: 405, y1: 470 },
        { x: 100, y0: 405, y1: 470 },
        { x: 250, y0: 405, y1: 470 },
        { x: 750, y0: 405, y1: 470 },
      ],
    },
  };
  const result = extractAppendixTables([page]);
  assert.equal(result.length, 1);
  assert.equal(result[0].tables.length, 1);
  const matrix = result[0].tables[0].matrix;
  assert.equal(matrix[0].length, 3);
  assert.ok(matrix.flat().join(' ').includes('项目一'));
  assert.ok(matrix.flat().join(' ').includes('内容二'));
});

test('描边线段解析水平与垂直线', () => {
  const OPS = { save: 1, restore: 2, transform: 3, constructPath: 4, stroke: 5 };
  const opList = {
    fnArray: [4, 5, 4, 5],
    argsArray: [
      [[13, 14], [50, 100, 400, 100]],
      null,
      [[13, 14], [50, 100, 50, 300]],
      null,
    ],
  };
  const lines = extractStrokeLines(opList, OPS);
  assert.equal(lines.horizontal.length, 1);
  assert.equal(lines.vertical.length, 1);
});


test('竖版描边网格表格按列与行重建', () => {
  const item = (str, x, y) => ({ str, transform: [10, 0, 0, 10, x, y], width: str.length * 10, height: 10 });
  const page = {
    number: 1,
    width: 595,
    height: 842,
    items: [
      item('序号', 60, 285), item('要点', 120, 285), item('证明材料', 320, 285),
      item('1', 60, 255), item('要点一', 120, 255), item('材料一', 320, 255),
      item('2', 60, 225), item('要点二', 120, 225), item('材料二', 320, 225),
    ],
    strokeLines: {
      horizontal: [
        { x0: 50, x1: 550, y: 300 }, { x0: 50, x1: 550, y: 270 },
        { x0: 50, x1: 550, y: 240 }, { x0: 50, x1: 550, y: 210 },
      ],
      vertical: [
        { x: 50, y0: 210, y1: 300 }, { x: 100, y0: 210, y1: 300 },
        { x: 300, y0: 210, y1: 300 }, { x: 550, y0: 210, y1: 300 },
      ],
    },
  };
  const result = extractPortraitGridTables([page]);
  assert.equal(result.length, 1);
  assert.equal(result[0].tables.length, 1);
  const matrix = result[0].tables[0].matrix;
  assert.equal(matrix[0].length, 3);
  assert.ok(matrix.flat().join(' ').includes('要点一'));
  assert.ok(matrix.flat().join(' ').includes('材料二'));
});

test('PDF 兼容区汉字归一化为标准汉字', () => {
  const items = [{ str: '⼀⼆⽰例⻛⻅', transform: [11, 0, 0, 11, 70, 700], width: 120, height: 11 }];
  const lines = buildLines(items);
  assert.equal(lines[0].text, '一二示例风见');
  assert.equal(lines[0].formatted, '一二示例风见');
});

test('连续等宽字体行生成代码块且不破坏列表上下文', () => {
  const line = (text, x, y, fontSize, monospace = false) => ({
    text,
    formatted: text,
    x,
    xEnd: x + text.length * fontSize,
    y,
    fontSize,
    monospace,
    cells: [text],
    cellX: [x],
  });
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [
      line('1. 步骤说明：', 43, 700, 10.5),
      line('# 示例代码', 91, 670, 10.5, true),
      line('def run():', 91, 656, 10.5, true),
      line('return 1', 114, 642, 10.5, true),
      line('2. 后续步骤：', 43, 610, 10.5),
    ],
    images: [],
  }], { title: '代码', sourceName: 'code.pdf' });
  assert.match(markdown, /^1\. 步骤说明：$/m);
  assert.match(markdown, /^    ```\n    # 示例代码\n    def run\(\):\n        return 1\n    ```$/m);
  assert.match(markdown, /^2\. 后续步骤：$/m);
});

test('中文编号章节下的数字子项保持列表结构', () => {
  const line = (text, fontSize, y) => ({
    text,
    formatted: text,
    x: 43,
    xEnd: 43 + text.length * fontSize,
    y,
    fontSize,
    cells: [text],
    cellX: [43],
  });
  const markdown = buildMarkdown([{
    number: 1,
    width: 595,
    height: 842,
    lines: [
      line('正文段落用于确定正文字号。', 10.5, 800),
      line('正文段落用于确定正文字号。', 10.5, 785),
      line('正文段落用于确定正文字号。', 10.5, 770),
      line('三、示例流程需求', 12.3, 730),
      line('1. 步骤检查', 10.5, 700),
      line('测试说明内容。', 10.5, 680),
    ],
    images: [],
  }], { title: '层级', sourceName: 'levels.pdf' });
  assert.match(markdown, /^## 三、示例流程需求$/m);
  assert.match(markdown, /^1\. 步骤检查$/m);
});
