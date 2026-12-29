/**
 * Export the active Markdown document as HTML, EPUB or PDF.
 *
 * All formats share the same host Node, save point, heading-numbering override,
 * prerequisite checks and result reporting; each format only supplies its save
 * dialog, CLI arguments and summary lines.
 */
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { resolveDocument } from './activeDocument';
import { readSettings } from './docxTemplates';
import { docxBlocker, flushAndSave, scriptsDirFor } from './docxPipeline';
import { applyNumbering, numberedScratchPath } from './numbering';
import { headingNumberingModeFor } from './headingNumberingState';
import { runScript } from './docxRun';
import { announceExport } from './exportAnnounce';
import { confirmMissingAssets } from './assetPreflight';
import {
  WEB_EXPORT_LABELS,
  buildPdfExportArgs,
  buildWebExportArgs,
  defaultPdfOutputPath,
  defaultWebOutputPath,
  parseWebExportReport,
  type PdfMargins,
  type PdfPageSize,
  type WebExportFormat,
  type WebExportOutputStats,
  type WebExportSourceCounts,
} from './webExportCore';

type NumberingResult = ReturnType<typeof applyNumbering>;

interface ExportOutcome {
  ok: boolean;
  lines: string[];
  problems: string[];
  failure?: string;
  cancelled?: boolean;
}

interface ExportJob {
  label: string;
  format: WebExportFormat | 'pdf';
  document: vscode.TextDocument;
  output: vscode.Uri;
  scriptsDir: string;
  buildArgs: (markdownPath: string) => string[];
  summary: (stats: WebExportOutputStats, source: WebExportSourceCounts, numbered: NumberingResult) => string[];
  detailTitle: string;
}

function withExtension(target: vscode.Uri, format: WebExportFormat): vscode.Uri {
  const ext = path.extname(target.fsPath).toLowerCase();
  if (format === 'html' && (ext === '.html' || ext === '.htm')) return target;
  if (format === 'epub' && ext === '.epub') return target;
  return vscode.Uri.file(`${target.fsPath}.${format}`);
}

function withPdfExtension(target: vscode.Uri): vscode.Uri {
  return path.extname(target.fsPath).toLowerCase() === '.pdf'
    ? target
    : vscode.Uri.file(`${target.fsPath}.pdf`);
}

async function prepareExport(
  context: vscode.ExtensionContext,
  document: vscode.TextDocument,
  label: string
): Promise<string | null> {
  const settings = readSettings(document.uri, context.extensionUri, context.globalStorageUri);
  const blocked = await docxBlocker(settings);
  if (blocked) {
    void vscode.window.showErrorMessage(`MDMan: 无法导出 ${label} — ${blocked.title}。${blocked.detail}`);
    return null;
  }
  const scriptsDir = scriptsDirFor(settings);
  if (!scriptsDir) {
    void vscode.window.showErrorMessage(`MDMan: 无法导出 ${label} — 找不到内置导出脚本。`);
    return null;
  }
  if (!(await confirmMissingAssets(document))) return null;
  return scriptsDir;
}

async function writeNumberedScratch(document: vscode.TextDocument): Promise<{
  source: string;
  scratch: string | null;
  numbered: NumberingResult;
}> {
  const numbered = applyNumbering(document.getText(), headingNumberingModeFor(document.uri));
  if (!numbered.changed) return { source: document.uri.fsPath, scratch: null, numbered };
  const scratch = numberedScratchPath(document.uri.fsPath);
  await fs.promises.writeFile(scratch, numbered.markdown, 'utf8');
  return { source: scratch, scratch, numbered };
}

async function runExport(job: ExportJob, flush: (uri: vscode.Uri) => Promise<void>): Promise<void> {
  const outcome = await vscode.window.withProgress<ExportOutcome>(
    {
      location: vscode.ProgressLocation.Notification,
      title: `正在导出 ${job.label} → ${path.basename(job.output.fsPath)}…`,
      cancellable: true,
    },
    async (_progress, token) => {
      let scratch: string | null = null;
      try {
        await flushAndSave(job.document, flush);
        const prepared = await writeNumberedScratch(job.document);
        scratch = prepared.scratch;
        const result = await runScript(
          job.buildArgs(prepared.source),
          path.dirname(job.document.uri.fsPath),
          kill => token.onCancellationRequested(() => kill())
        );
        if (result.killed) return { ok: false, lines: [], problems: [], cancelled: true };
        const report = parseWebExportReport(
          result.stdout,
          result.stderr,
          result.exitCode,
          job.output.fsPath,
          job.format
        );
        if (!report.ok || !fs.existsSync(job.output.fsPath)) {
          return {
            ok: false,
            lines: [],
            problems: [],
            failure: report.error || `导出失败，没有生成 ${job.label} 文件。`,
          };
        }
        return {
          ok: true,
          lines: job.summary(report.output, report.source, prepared.numbered),
          problems: report.warnings,
        };
      } catch (error) {
        return {
          ok: false,
          lines: [],
          problems: [],
          failure: error instanceof Error ? error.message : String(error),
        };
      } finally {
        if (scratch) await fs.promises.rm(scratch, { force: true });
      }
    }
  );

  if (outcome.cancelled) {
    void vscode.window.showInformationMessage(`MDMan: ${job.label} 导出已中止。`);
    return;
  }
  if (!outcome.ok) {
    void vscode.window.showErrorMessage(`MDMan: ${job.label} 导出失败 — ${outcome.failure ?? '未知原因'}`);
    return;
  }
  await announceExport({
    output: job.output,
    lines: outcome.lines,
    problems: outcome.problems,
    detailTitle: job.detailTitle,
  });
}

function resolveTarget(explicit?: vscode.Uri | vscode.TextDocument): vscode.TextDocument | null {
  const document = resolveDocument(explicit);
  if (document) return document;
  void vscode.window.showWarningMessage(
    'MDMan: 当前活动标签不是一个已打开的文档,无法确定要导出哪一个。请在某个 Markdown 文件里再执行。'
  );
  return null;
}

export function registerWebExportCommands(
  context: vscode.ExtensionContext,
  flush: (uri: vscode.Uri) => Promise<void>
): void {
  async function exportWeb(
    format: WebExportFormat,
    explicit?: vscode.Uri | vscode.TextDocument
  ): Promise<void> {
    const document = resolveTarget(explicit);
    if (!document) return;
    const label = WEB_EXPORT_LABELS[format];
    const scriptsDir = await prepareExport(context, document, label);
    if (!scriptsDir) return;
    const picked = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(defaultWebOutputPath(document.uri.fsPath, format)),
      filters: format === 'html' ? { 'HTML 网页': ['html', 'htm'] } : { 'EPUB 电子书': ['epub'] },
      saveLabel: `导出为 ${label}`,
    });
    if (!picked) return;
    const output = withExtension(picked, format);
    await runExport({
      label,
      format,
      document,
      output,
      scriptsDir,
      buildArgs: markdownPath => buildWebExportArgs(format, { scriptsDir, markdownPath, outputPath: output.fsPath }),
      summary: (stats, source, numbered) => [
        `标题 ${stats.headings} · 表格 ${stats.tables} · 图片 ${stats.images}`,
        numbered.changed ? `编号 ${numbered.numbered} 个标题` : '未加编号',
        numbered.alreadyNumbered > 0 ? `跳过已编号 ${numbered.alreadyNumbered} 个` : '',
        source.pageBreaks > 0 ? `分页符 ${source.pageBreaks} 处` : '',
      ],
      detailTitle: `${label} 导出待确认项`,
    }, flush);
  }

  async function exportPdf(explicit?: vscode.Uri | vscode.TextDocument): Promise<void> {
    const document = resolveTarget(explicit);
    if (!document) return;
    const scriptsDir = await prepareExport(context, document, 'PDF');
    if (!scriptsDir) return;
    const picked = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(defaultPdfOutputPath(document.uri.fsPath)),
      filters: { 'PDF 文档': ['pdf'] },
      saveLabel: '导出为 PDF',
    });
    if (!picked) return;
    const output = withPdfExtension(picked);
    const cfg = vscode.workspace.getConfiguration('mdman.pdf', document.uri);
    const pageSize = cfg.get<PdfPageSize>('pageSize', 'a4');
    const margins = cfg.get<PdfMargins>('margins', 'normal');
    const pageNumbers = cfg.get<boolean>('pageNumbers', true);
    await runExport({
      label: 'PDF',
      format: 'pdf',
      document,
      output,
      scriptsDir,
      buildArgs: markdownPath => buildPdfExportArgs({
        scriptsDir,
        markdownPath,
        outputPath: output.fsPath,
        pageSize,
        margins,
        pageNumbers,
      }),
      summary: (stats, _source, numbered) => [
        `标题 ${stats.headings} · 表格 ${stats.tables} · 图片 ${stats.images}`,
        `页面 ${pageSize.toUpperCase()} · 页边距 ${margins}`,
        pageNumbers ? '含页码' : '无页码',
        numbered.changed ? `编号 ${numbered.numbered} 个标题` : '未加编号',
      ],
      detailTitle: 'PDF 导出待确认项',
    }, flush);
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('mdman.export.html', (target?: vscode.Uri | vscode.TextDocument) =>
      exportWeb('html', target)
    ),
    vscode.commands.registerCommand('mdman.export.epub', (target?: vscode.Uri | vscode.TextDocument) =>
      exportWeb('epub', target)
    ),
    vscode.commands.registerCommand('mdman.export.pdf', (target?: vscode.Uri | vscode.TextDocument) =>
      exportPdf(target)
    )
  );
}
