/** Import text-based PDF files into Markdown with the bundled pipeline. */
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  batchPdfAssetsDirForImport,
  batchPdfImportOutputPath,
  buildPdfToMarkdownArgs,
  classifyPdfImportFailure,
  defaultPdfImportOutputPath,
  listPdfFiles,
  parsePdfImportReport,
} from './pdfCore';
import { assetsDirForImport } from './docxCore';
import { readSettings } from './docxTemplates';
import { scriptsDirFor } from './docxPipeline';
import { runScript } from './docxRun';
import { openWithOs } from './openExternal';

const MARKDOWN_EXT = /\.(md|markdown|mdtxt|mdown|mkd|mdx|rmd)$/i;

function requirePdf2MdScript(scriptsDir: string): boolean {
  if (fs.existsSync(path.join(scriptsDir, 'pdf2md.mjs'))) return true;
  void vscode.window.showErrorMessage(
    `MDMan: 当前管线里没有 pdf2md.mjs（${scriptsDir}）。请改用扩展自带的初始管线，或更新自定义管线。`
  );
  return false;
}

async function pickPdfSource(target?: vscode.Uri): Promise<string | null> {
  if (target && target.scheme === 'file' && /\.pdf$/i.test(target.fsPath)) return target.fsPath;
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    openLabel: '选择要导入的 PDF 文档',
    filters: { 'PDF 文档': ['pdf'] },
  });
  return picked && picked.length > 0 ? picked[0].fsPath : null;
}

async function openImportedMarkdown(outputUri: vscode.Uri): Promise<void> {
  try {
    await vscode.commands.executeCommand('vscode.openWith', outputUri, 'mdman.editor');
  } catch {
    try {
      await vscode.commands.executeCommand('vscode.open', outputUri);
    } catch {
      // Notification still tells the user where the file is.
    }
  }
}

export async function importPdfToMarkdown(
  context: vscode.ExtensionContext,
  target?: vscode.Uri
): Promise<void> {
  const sourcePdf = await pickPdfSource(target);
  if (!sourcePdf) return;

  const sourceUri = vscode.Uri.file(sourcePdf);
  const settings = readSettings(sourceUri, context.extensionUri, context.globalStorageUri);
  const scriptsDir = scriptsDirFor(settings);
  if (!scriptsDir) {
    void vscode.window.showErrorMessage(
      'MDMan: 无法导入 PDF — 内置管线缺失。请重装扩展。'
    );
    return;
  }
  if (!requirePdf2MdScript(scriptsDir)) return;

  const saved = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(defaultPdfImportOutputPath(sourcePdf)),
    filters: { 'Markdown': ['md'] },
    saveLabel: '导入为 Markdown',
  });
  if (!saved) return;
  const outputPath = MARKDOWN_EXT.test(saved.fsPath) ? saved.fsPath : `${saved.fsPath}.md`;
  const outputUri = vscode.Uri.file(outputPath);
  const workspaceFolder =
    vscode.workspace.getWorkspaceFolder(outputUri) ??
    vscode.workspace.getWorkspaceFolder(sourceUri);
  const workspaceRoot = workspaceFolder?.uri.fsPath ?? null;
  const imageFolder = vscode.workspace
    .getConfiguration('mdman', sourceUri)
    .get<string>('imageFolder', 'assets');
  const assetsDir = assetsDirForImport(outputPath, workspaceRoot, imageFolder);

  let result;
  try {
    result = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `正在从 ${path.basename(sourcePdf)} 导入 Markdown…`,
        cancellable: false,
      },
      () => runScript(buildPdfToMarkdownArgs({
        scriptsDir,
        sourcePdf,
        outputMarkdown: outputPath,
        assetsDir,
      }))
    );
  } catch (error) {
    void vscode.window.showErrorMessage(
      `MDMan: 从 PDF 导入失败 — ${error instanceof Error ? error.message : String(error)}`
    );
    return;
  }

  if (result.exitCode !== 0 || !fs.existsSync(outputPath)) {
    const detail = (result.stderr || result.stdout)
      .trim()
      .replace(/^PDF_[A-Z_]+:\s*/gm, '')
      .slice(0, 600);
    const classified = classifyPdfImportFailure(result.stdout, result.stderr, result.exitCode);
    const suffix = classified.reason
      ? ''
      : classified.kind === 'encrypted' || classified.kind === 'protected'
        ? '（PDF 受密码或权限保护，无法导入；请先解除保护另存后再导入）'
        : classified.kind === 'scanned'
          ? '（PDF 没有可提取的文字层，可能是扫描/影印件；请先 OCR 后再导入）'
          : classified.kind === 'unreadable'
            ? '（PDF 可能已损坏或不是标准 PDF；请检查文件）'
            : '';
    void vscode.window.showErrorMessage(
      `MDMan: 从 PDF 导入失败${detail ? ` — ${detail}` : '，没有生成 Markdown 文件。'}${suffix}`
    );
    return;
  }

  await openImportedMarkdown(outputUri);
  const warnings = parsePdfImportReport(result.stdout).warnings;
  if (warnings.length > 0) {
    void vscode.window.showWarningMessage(
      `MDMan: 已导入 Markdown → ${outputPath}\n${warnings.join('\n')}`
    );
  } else {
    void vscode.window.showInformationMessage(`MDMan: 已导入 Markdown → ${outputPath}`);
  }
}

interface BatchPdfImportItem {
  source: string;
  relative: string;
  output: string;
}

interface BatchPdfImportResult extends BatchPdfImportItem {
  ok: boolean;
  error?: string;
  warning?: string;
  failureKind?: 'encrypted' | 'protected' | 'scanned' | 'unreadable' | 'empty' | 'other';
}

async function pickFolder(title: string): Promise<string | null> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: title,
  });
  return picked && picked.length > 0 ? picked[0].fsPath : null;
}

export async function importPdfFolderToMarkdown(context: vscode.ExtensionContext): Promise<void> {
  const sourceDir = await pickFolder('选择要批量导入的 PDF 所在目录');
  if (!sourceDir) return;

  const scope = await vscode.window.showQuickPick(
    [
      { label: '包含子目录', description: '递归转换所有子目录里的 .pdf', recursive: true },
      { label: '仅当前目录', description: '不进入子目录', recursive: false },
    ],
    { placeHolder: '是否包含子目录？', ignoreFocusOut: true }
  );
  if (!scope) return;

  const destinationDir = await pickFolder('选择 Markdown 导出到哪个目录');
  if (!destinationDir) return;

  const destinationUri = vscode.Uri.file(destinationDir);
  const settings = readSettings(destinationUri, context.extensionUri, context.globalStorageUri);
  const scriptsDir = scriptsDirFor(settings);
  if (!scriptsDir) {
    void vscode.window.showErrorMessage('MDMan: 无法批量导入 PDF — 内置管线缺失。请重装扩展。');
    return;
  }
  if (!requirePdf2MdScript(scriptsDir)) return;

  const pdfFiles = listPdfFiles(sourceDir, {
    recursive: scope.recursive,
    excludeDir: destinationDir,
  });
  if (pdfFiles.length === 0) {
    void vscode.window.showInformationMessage(
      `MDMan: ${sourceDir} 里没有找到 .pdf 文件${scope.recursive ? '（已包含子目录）' : ''}。`
    );
    return;
  }

  const plan: BatchPdfImportItem[] = pdfFiles.map(relative => ({
    source: path.join(sourceDir, ...relative.split('/')),
    relative,
    output: batchPdfImportOutputPath(destinationDir, relative),
  }));

  const conflicts = plan.filter(item => fs.existsSync(item.output));
  let skipExisting = false;
  if (conflicts.length > 0) {
    const answer = await vscode.window.showWarningMessage(
      `目的地已有 ${conflicts.length} 个同名 Markdown（本批共 ${plan.length} 份 PDF），怎么处理？`,
      { modal: true },
      '覆盖',
      '跳过已存在'
    );
    if (!answer) return;
    skipExisting = answer === '跳过已存在';
  }
  const pending = skipExisting ? plan.filter(item => !fs.existsSync(item.output)) : plan;
  if (pending.length === 0) {
    void vscode.window.showInformationMessage(
      'MDMan: 目的地已存在全部同名 Markdown，没有需要导入的文件。'
    );
    return;
  }

  const workspaceFolder =
    vscode.workspace.getWorkspaceFolder(destinationUri) ??
    vscode.workspace.getWorkspaceFolder(vscode.Uri.file(sourceDir));
  const workspaceRoot = workspaceFolder?.uri.fsPath ?? null;
  const imageFolder = vscode.workspace
    .getConfiguration('mdman', destinationUri)
    .get<string>('imageFolder', 'assets');
  const results: BatchPdfImportResult[] = [];
  let cancelled = false;
  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `正在批量导入 ${pending.length} 份 PDF…`,
      cancellable: true,
    },
    async (progress, token) => {
      let currentKill: (() => void) | null = null;
      token?.onCancellationRequested?.(() => currentKill?.());
      for (let i = 0; i < pending.length; i += 1) {
        if (token?.isCancellationRequested) { cancelled = true; break; }
        const item = pending[i];
        progress.report({ message: `(${i + 1}/${pending.length}) ${path.basename(item.source)}` });
        const assetsDir = batchPdfAssetsDirForImport(item.output, item.relative, workspaceRoot, imageFolder);
        const result = await runScript(
          buildPdfToMarkdownArgs({
            scriptsDir,
            sourcePdf: item.source,
            outputMarkdown: item.output,
            assetsDir,
          }),
          undefined,
          kill => { currentKill = kill; }
        );
        currentKill = null;
        if (token?.isCancellationRequested) { cancelled = true; break; }
        if (result.exitCode !== 0 || !fs.existsSync(item.output)) {
          const detail = (result.stderr || result.stdout)
            .trim()
            .replace(/^PDF_[A-Z_]+:\s*/gm, '')
            .split(/\r?\n/)
            .slice(-4)
            .join('\n')
            .slice(0, 400);
          const classified = classifyPdfImportFailure(result.stdout, result.stderr, result.exitCode);
          results.push({
            ...item,
            ok: false,
            error: detail || `退出码 ${result.exitCode}`,
            failureKind: classified.kind,
          });
        } else {
          const warnings = parsePdfImportReport(result.stdout).warnings;
          results.push({ ...item, ok: true, warning: warnings.join(' ') });
        }
      }
    }
  );

  const converted = results.filter(item => item.ok);
  const failed = results.filter(item => !item.ok);
  const skipped = plan.length - pending.length;
  const unprocessed = pending.length - results.length;

  const summary = [
    `成功 ${converted.length} 份`,
    failed.length ? `失败 ${failed.length} 份` : '',
    skipped ? `跳过已存在 ${skipped} 份` : '',
    cancelled ? `已中止（剩余 ${unprocessed} 份未处理）` : '',
  ].filter(Boolean).join('，');

  if (converted.length === 0 && failed.length === 0) {
    void vscode.window.showInformationMessage('MDMan: 批量导入已取消，未写入任何文件。');
    return;
  }

  const detailLines: string[] = [`输出目录：${destinationDir}`];
  if (failed.length) {
    const kindLabel: Record<string, string> = {
      encrypted: '加密/密码保护',
      protected: '权限保护',
      scanned: '扫描/影印',
      unreadable: '无法读取',
      empty: '空文档',
      other: '失败',
    };
    detailLines.push(
      '',
      '## 失败',
      ...failed.map(item => `- ${item.relative}${item.failureKind ? ` [${kindLabel[item.failureKind] || item.failureKind}]` : ''}：${(item.error || '').split('\n')[0]}`)
    );
  }
  if (skipped) detailLines.push('', `## 跳过已存在（${skipped}）`);
  detailLines.push(
    '',
    `## 已导入（${converted.length}）`,
    ...converted.map(item => `- ${item.relative} → ${item.output}${item.warning ? `（${item.warning}）` : ''}`)
  );

  if (failed.length > 0) {
    const choice = await vscode.window.showWarningMessage(
      `MDMan: 批量导入完成 —— ${summary}`,
      '查看明细',
      '打开输出目录'
    );
    if (choice === '查看明细') {
      const doc = await vscode.workspace.openTextDocument({
        content: `# 批量导入明细\n\n${detailLines.join('\n')}\n`,
        language: 'markdown',
      });
      await vscode.window.showTextDocument(doc);
    }
    if (choice === '打开输出目录') await openWithOs(destinationDir);
    return;
  }

  const choice = await vscode.window.showInformationMessage(
    `MDMan: 批量导入完成 —— ${summary} → ${destinationDir}`,
    '打开输出目录'
  );
  if (choice === '打开输出目录') await openWithOs(destinationDir);
}

export function registerPdfCommands(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('mdman.pdf.importMarkdown', (target?: vscode.Uri) =>
      importPdfToMarkdown(context, target)
    ),
    vscode.commands.registerCommand('mdman.pdf.importFolder', () =>
      importPdfFolderToMarkdown(context)
    )
  );
}
