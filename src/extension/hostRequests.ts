/** Host-side handlers for renderer-initiated host requests (image insert, exports, CSV, diagnostics). */
import * as vscode from 'vscode';
import type { HostRequestMessage, HostToWebview } from '../shared/protocol';
import { saveImage } from './assets';

export interface HostRequestContext<V> {
  document: vscode.TextDocument;
  view: V;
  post: (view: V, message: HostToWebview) => void;
  options: () => { imageFolder: string };
  sourcePanes: {
    toggle(document: vscode.TextDocument, line: number | undefined, view: V): Promise<void>;
    lineOf(view: V): number | undefined;
  };
  webview: vscode.Webview;
}

export async function handleHostRequest<V>(ctx: HostRequestContext<V>, message: HostRequestMessage): Promise<void> {
  const { document, view } = ctx;
  switch (message.request) {
    case 'insertImage': {
      const picked = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        openLabel: '插入图片',
        filters: { 图片: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'] },
      });
      if (!picked || picked.length === 0) return;
      try {
        const bytes = await vscode.workspace.fs.readFile(picked[0]);
        const name = picked[0].path.split(/[\\/]/).pop() ?? 'image';
        const saved = await saveImage(document.uri, bytes, name, ctx.options().imageFolder);
        ctx.post(view, {
          type: 'image.saved',
          requestId: 'dialog',
          path: saved.path,
          previewUri: ctx.webview.asWebviewUri(saved.uri).toString(true),
        });
      } catch (error) {
        void vscode.window.showErrorMessage(
          `MDMan: 无法插入图片 (${error instanceof Error ? error.message : String(error)})`
        );
      }
      return;
    }
    case 'toggleSourceMode':
      await ctx.sourcePanes.toggle(document, message.line ?? ctx.sourcePanes.lineOf(view), view);
      return;
    case 'toggleSidebar':
      await vscode.commands.executeCommand('workbench.action.toggleSidebarVisibility');
      return;
    case 'docx.exportDialog':
      await vscode.commands.executeCommand('mdman.docx.export', document.uri);
      return;
    case 'docx.exportAgain':
      await vscode.commands.executeCommand('mdman.docx.exportAgain', document.uri);
      return;
    case 'export.html':
      await vscode.commands.executeCommand('mdman.export.html', document.uri);
      return;
    case 'export.epub':
      await vscode.commands.executeCommand('mdman.export.epub', document.uri);
      return;
    case 'export.pdf':
      await vscode.commands.executeCommand('mdman.export.pdf', document.uri);
      return;
    case 'exportCsv': {
      const csv = message.csv ?? '';
      if (!csv) return;
      const base = document.uri.path.split('/').pop()?.replace(/\.[^.]+$/, '') || 'table';
      const target = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.joinPath(document.uri, '..', `${base}.csv`),
        filters: { CSV: ['csv'] },
        saveLabel: '导出 CSV',
      });
      if (!target) return;
      try {
        await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(csv + '\n'));
      } catch (error) {
        void vscode.window.showErrorMessage(
          `MDMan: 无法导出 CSV (${error instanceof Error ? error.message : String(error)})`
        );
      }
      return;
    }
    case 'diagnostics':
      await vscode.commands.executeCommand('mdman.diagnostics');
      return;
    default:
      return;
  }
}
