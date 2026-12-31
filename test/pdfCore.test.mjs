import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  batchPdfAssetsDirForImport,
  batchPdfImportOutputPath,
  buildPdfToMarkdownArgs,
  classifyPdfImportFailure,
  defaultPdfImportOutputPath,
  listPdfFiles,
  parsePdfImportReport,
} from '../dist/test/pdfCore.js';

test('PDF 导入参数与默认落点', () => {
  assert.deepEqual(
    buildPdfToMarkdownArgs({
      scriptsDir: '/s/scripts',
      sourcePdf: '/in/规范.pdf',
      outputMarkdown: '/out/规范.md',
      assetsDir: '/out/assets',
      title: '规范',
    }),
    ['/s/scripts/pdf2md.mjs', '/in/规范.pdf', '/out/规范.md', '--assets=/out/assets', '--title=规范']
  );
  assert.equal(defaultPdfImportOutputPath('/d/规范.PDF'), '/d/规范.md');
  assert.equal(defaultPdfImportOutputPath('/d/无扩展名'), '/d/无扩展名.md');
  assert.equal(batchPdfImportOutputPath('/out', '子目录/规范.pdf'), path.join('/out', '子目录', '规范.md'));
  assert.equal(
    batchPdfAssetsDirForImport('/out/子目录/规范.md', '子目录/规范.pdf', '/ws', 'assets'),
    path.join('/out', '子目录', 'assets', '规范')
  );
});

test('列出 PDF 文件：递归、扩展名与临时文件过滤', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-pdf-list-'));
  try {
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'a.pdf'), 'x');
    fs.writeFileSync(path.join(dir, 'b.PDF'), 'x');
    fs.writeFileSync(path.join(dir, '~$skip.pdf'), 'x');
    fs.writeFileSync(path.join(dir, 'sub', 'c.pdf'), 'x');
    fs.writeFileSync(path.join(dir, 'not.txt'), 'x');
    assert.deepEqual(listPdfFiles(dir, { recursive: true }), ['a.pdf', 'b.PDF', 'sub/c.pdf']);
    assert.deepEqual(listPdfFiles(dir, { recursive: false }), ['a.pdf', 'b.PDF']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PDF 失败分类：加密、扫描、损坏、空文档与退出码兜底', () => {
  assert.equal(classifyPdfImportFailure('', 'PDF_ENCRYPTED: 受密码保护').kind, 'encrypted');
  assert.match(classifyPdfImportFailure('', 'PDF_ENCRYPTED: 受密码保护').reason, /PDF_ENCRYPTED/);
  assert.equal(classifyPdfImportFailure('', 'PDF_PROTECTED: 权限保护').kind, 'protected');
  assert.equal(classifyPdfImportFailure('', 'PDF_SCANNED: 可能是扫描件').kind, 'scanned');
  assert.equal(classifyPdfImportFailure('', 'PDF_UNREADABLE: 不是有效的 PDF').kind, 'unreadable');
  assert.equal(classifyPdfImportFailure('', 'PDF_EMPTY: 没有可导入内容').kind, 'empty');
  assert.equal(classifyPdfImportFailure('', '', 3).kind, 'encrypted');
  assert.equal(classifyPdfImportFailure('', '', 4).kind, 'scanned');
  assert.equal(classifyPdfImportFailure('', '', 5).kind, 'unreadable');
  assert.equal(classifyPdfImportFailure('', '', 6).kind, 'empty');
  assert.equal(classifyPdfImportFailure('other', 'error', 1).kind, 'other');
});

test('解析导入报告中的警告', () => {
  const report = parsePdfImportReport('准备中\n{\n  "ok": true,\n  "warnings": ["第 2 页没有文字层"]\n}\n');
  assert.deepEqual(report.warnings, ['第 2 页没有文字层']);
  assert.deepEqual(parsePdfImportReport('not json').warnings, []);
});
