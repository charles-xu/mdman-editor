/**
 * Export the active Markdown document as HTML or EPUB.
 *
 * Both formats run the bundled pipeline scripts (`md2html.mjs` / `md2epub.mjs`)
 * through the same host Node, save point, heading-numbering override and
 * prerequisite checks as Word export. There is no template picker: HTML / EPUB
 * use the bundled stylesheets.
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
import {
  WEB_EXPORT_LABELS,
  buildWebExportArgs,
  defaultWebOutputPath,
  parseWebExportReport,
  type WebExportFormat,
} from './webExportCore';

function withExtension(target: vscode.Uri, format: WebExportFormat): vscode.Uri {
  const ext = path.extname(target.fsPath).toLowerCase();
  if (format === 'html' && (ext === '.html' || ext === '.htm')) return target;
  if (format === 'epub' && ext === '.epub') return target;
  return vscode.Uri.file(`${target.fsPath}.${format}`);
}

export function registerWebExportCommands(
  context: vscode.ExtensionContext,
  flush: (uri: vscode.Uri) => Promise<void>
): void {
  async function exportWeb(
    format: WebExportFormat,
    explicit?: vscode.Uri | vscode.TextDocument
  ): Promise<void> {
    const document = resolveDocument(explicit);
    if (!document) {
      void vscode.window.showWarningMessage(
        'MDMan: 当前活动标签不是一个已打开的文档,无法确定要导出哪一个。请在某个 Markdown 文件里再执行。'
      );
      return;
    }
    const label = WEB_EXPORT_LABELS[format];
    const settings = readSettings(document.uri, context.extensionUri, context.globalStorageUri);
    const blocked = await docxBlocker(settings);
    if (blocked) {
      void vscode.window.showErrorMessage(`MDMan: 无法导出 ${label} — ${blocked.title}。${blocked.detail}`);
      return;
    }
    const scriptsDir = scriptsDirFor(settings);
    if (!scriptsDir) {
      void vscode.window.showErrorMessage(`MDMan: 无法导出 ${label} — 找不到内置导出脚本。`);
      return;
    }

    const picked = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(defaultWebOutputPath(document.uri.fsPath, format)),
      filters: format === 'html' ? { 'HTML 网页': ['html', 'htm'] } : { 'EPUB 电子书': ['epub'] },
      saveLabel: `导出为 ${label}`,
    });
    if (!picked) return;
    const output = withExtension(picked, format);

    let outcome: {
      ok: boolean;
      lines: string[];
      problems: string[];
      failure?: string;
      cancelled?: boolean;
    } = { ok: false, lines: [], problems: [] };

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `正在导出 ${label} → ${path.basename(output.fsPath)}…`,
        cancellable: true,
      },
      async (_progress, token) => {
        let scratch: string | null = null;
        try {
          await flushAndSave(document, flush);
          const numbered = applyNumbering(document.getText(), headingNumberingModeFor(document.uri));
          let exportSource = document.uri.fsPath;
          if (numbered.changed) {
            scratch = numberedScratchPath(document.uri.fsPath);
            await fs.promises.writeFile(scratch, numbered.markdown, 'utf8');
            exportSource = scratch;
          }
          const result = await runScript(
            buildWebExportArgs(format, {
              scriptsDir,
              markdownPath: exportSource,
              outputPath: output.fsPath,
            }),
            path.dirname(document.uri.fsPath),
            kill => token.onCancellationRequested(() => kill())
          );
          if (result.killed) {
            outcome = { ok: false, lines: [], problems: [], cancelled: true };
            return;
          }
          const report = parseWebExportReport(
            result.stdout,
            result.stderr,
            result.exitCode,
            output.fsPath,
            format
          );
          if (!report.ok || !fs.existsSync(output.fsPath)) {
            outcome = {
              ok: false,
              lines: [],
              problems: [],
              failure: report.error || `导出失败，没有生成 ${label} 文件。`,
            };
            return;
          }
          const stats = report.output;
          const lines = [
            `标题 ${stats.headings} · 表格 ${stats.tables} · 图片 ${stats.images}`,
            numbered.changed ? `编号 ${numbered.numbered} 个标题` : '未加编号',
            numbered.alreadyNumbered > 0 ? `跳过已编号 ${numbered.alreadyNumbered} 个` : '',
            report.source.pageBreaks > 0 ? `分页符 ${report.source.pageBreaks} 处` : '',
          ].filter(Boolean);
          outcome = { ok: true, lines, problems: report.warnings };
        } catch (error) {
          outcome = {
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
      void vscode.window.showInformationMessage(`MDMan: ${label} 导出已中止。`);
      return;
    }
    if (!outcome.ok) {
      void vscode.window.showErrorMessage(`MDMan: ${label} 导出失败 — ${outcome.failure ?? '未知原因'}`);
      return;
    }
    await announceExport({
      output,
      lines: outcome.lines,
      problems: outcome.problems,
      detailTitle: `${label} 导出待确认项`,
    });
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('mdman.export.html', (target?: vscode.Uri | vscode.TextDocument) =>
      exportWeb('html', target)
    ),
    vscode.commands.registerCommand('mdman.export.epub', (target?: vscode.Uri | vscode.TextDocument) =>
      exportWeb('epub', target)
    )
  );
}
