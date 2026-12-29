/**
 * Shared "the export finished" notification + open-in-OS helper.
 *
 * Both the DOCX dialog export and the HTML / EPUB command exports end the same
 * way: the file exists on disk, and the user must be told where it went (a
 * silent success is indistinguishable from a silent failure). The notification
 * is awaited only after any modal dialog has closed.
 */
import * as vscode from 'vscode';
import { openWithOs } from './openExternal';

/**
 * Open the exported file with whatever application owns its extension.
 *
 * `vscode.env.openExternal(fileUri)` CANNOT be used for local files: its shell
 * call is detached, resolves true regardless of failure, and Electron receives
 * a percent-encoded URI. Local files go through `openWithOs` with the plain
 * path; Linux uses xdg-open / gio open, macOS uses open. 非 file scheme 才交给
 * `vscode.env.openExternal`，本地文件绝不经它（会把盘符冒号编码成 %3A）。
 */
export async function openOutputFile(target: vscode.Uri): Promise<void> {
  if (await openWithOs(target.fsPath)) return;
  if (target.scheme !== 'file') {
    try {
      if (await vscode.env.openExternal(target)) return;
    } catch {
      // fall through to reveal
    }
  }
  await vscode.commands.executeCommand('revealFileInOS', target);
  void vscode.window.showWarningMessage(
    `MDMan: 无法调用系统默认程序打开 ${target.fsPath}，已在文件管理器中定位。\n` +
      '如果系统里装了能打开此类文件的程序，请在系统设置里把该扩展名关联给它。'
  );
}

export interface ExportAnnouncement {
  output: vscode.Uri;
  lines: string[];
  problems: string[];
  /** Heading used in the "查看明细" document title, e.g. `DOCX 导出待确认项`. */
  detailTitle?: string;
}

/** Tell the user the file exists and where it went. */
export async function announceExport(notice: ExportAnnouncement): Promise<void> {
  const { output, lines, problems, detailTitle = '导出待确认项' } = notice;
  const location = output.fsPath;

  if (problems.length > 0) {
    const choice = await vscode.window.showWarningMessage(
      `MDMan: 已导出到 ${location},但有 ${problems.length} 项需要确认。`,
      '查看明细',
      '打开文件',
      '显示位置'
    );
    if (choice === '查看明细') {
      const doc = await vscode.workspace.openTextDocument({
        content: `# ${detailTitle}\n\n输出:${location}\n\n${problems.map(item => `- ${item}`).join('\n')}\n`,
        language: 'markdown',
      });
      await vscode.window.showTextDocument(doc);
    }
    if (choice === '打开文件') await openOutputFile(output);
    if (choice === '显示位置') await vscode.commands.executeCommand('revealFileInOS', output);
    return;
  }

  const choice = await vscode.window.showInformationMessage(
    `MDMan: 已导出 → ${location}${lines.length ? `\n${lines.join(' · ')}` : ''}`,
    '打开文件',
    '显示位置',
    '复制路径'
  );
  if (choice === '打开文件') await openOutputFile(output);
  if (choice === '显示位置') await vscode.commands.executeCommand('revealFileInOS', output);
  if (choice === '复制路径') {
    await vscode.env.clipboard.writeText(location);
    void vscode.window.showInformationMessage('已复制输出路径。');
  }
}
