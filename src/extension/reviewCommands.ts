/** Sidebar actions for review threads. */
import * as vscode from 'vscode';
import type { ReviewThreadDto } from '../shared/protocol';
import { activeMarkdownDocument } from './activeDocument';
import { deleteThread, loadReview, replyThread, reviewFile, setThreadResolved } from './reviewStore';

interface ReviewBridge {
  postReviewSync(uri: vscode.Uri): void;
  revealReview(uri: vscode.Uri, id: string): boolean;
}

function fileFor(document: vscode.TextDocument): string {
  return reviewFile(document.uri.fsPath);
}

export function registerReviewCommands(bridge: ReviewBridge): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand('mdman.review.open', async (thread?: ReviewThreadDto) => {
      const document = activeMarkdownDocument();
      if (!document || !thread) return;
      if (bridge.revealReview(document.uri, thread.id)) return;
      const line = thread.anchor.line ?? 0;
      const editor = await vscode.window.showTextDocument(document, {
        selection: new vscode.Selection(
          new vscode.Position(Math.max(0, line), 0),
          new vscode.Position(Math.max(0, line), 0)
        ),
        preview: false,
      });
      editor.revealRange(new vscode.Range(Math.max(0, line), 0, Math.max(0, line), 0), vscode.TextEditorRevealType.InCenter);
    }),
    vscode.commands.registerCommand('mdman.review.reply', async (thread?: ReviewThreadDto) => {
      const document = activeMarkdownDocument();
      if (!document || !thread) return;
      const body = await vscode.window.showInputBox({
        prompt: `回复「${thread.anchor.quote.slice(0, 30)}」`,
        placeHolder: '输入回复内容',
        ignoreFocusOut: true,
      });
      if (!body?.trim()) return;
      replyThread(fileFor(document), thread.id, body);
      bridge.postReviewSync(document.uri);
    }),
    vscode.commands.registerCommand('mdman.review.resolve', async (thread?: ReviewThreadDto) => {
      const document = activeMarkdownDocument();
      if (!document || !thread) return;
      setThreadResolved(fileFor(document), thread.id, thread.status !== 'resolved');
      bridge.postReviewSync(document.uri);
    }),
    vscode.commands.registerCommand('mdman.review.delete', async (thread?: ReviewThreadDto) => {
      const document = activeMarkdownDocument();
      if (!document || !thread) return;
      const answer = await vscode.window.showWarningMessage(
        'MDMan: 删除这条批注？',
        { modal: true },
        '删除'
      );
      if (answer !== '删除') return;
      deleteThread(fileFor(document), thread.id);
      bridge.postReviewSync(document.uri);
    }),
    vscode.commands.registerCommand('mdman.review.exportReport', async () => {
      const document = activeMarkdownDocument();
      if (!document) return;
      const threads = loadReview(fileFor(document));
      if (threads.length === 0) {
        void vscode.window.showInformationMessage('MDMan: 当前文档没有批注。');
        return;
      }
      const lines = [`# 评审批注 · ${document.uri.fsPath.split(/[\\/]/).pop() ?? ''}`, ''];
      for (const thread of threads) {
        lines.push(`## ${thread.status === 'open' ? '未解决' : '已解决'} · ${thread.anchor.quote || '（整块）'}`);
        lines.push('');
        for (const comment of thread.comments) {
          lines.push(`- **${comment.author}** (${comment.createdAt}): ${comment.body}`);
        }
        lines.push('');
      }
      const doc = await vscode.workspace.openTextDocument({ content: lines.join('\n'), language: 'markdown' });
      await vscode.window.showTextDocument(doc);
    }),
  ];
}
