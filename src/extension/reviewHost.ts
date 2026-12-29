/** Host-side review message handling and sidecar synchronization. */
import * as vscode from 'vscode';
import type { WebviewToHost } from '../shared/protocol';
import { addThread, deleteThread, editComment, loadReviewState, replyThread, reviewFile, setThreadResolved } from './reviewStore';

type ReviewActionMessage = Extract<WebviewToHost, { type: 'review.add' | 'review.reply' | 'review.resolve' | 'review.delete' | 'review.edit' }>;

export function isReviewActionMessage(message: WebviewToHost): message is ReviewActionMessage {
  return message.type === 'review.add'
    || message.type === 'review.reply'
    || message.type === 'review.resolve'
    || message.type === 'review.delete'
    || message.type === 'review.edit';
}

export async function handleReviewAction(
  document: vscode.TextDocument,
  message: ReviewActionMessage,
  postSync: (uri: vscode.Uri) => void,
  log: (line: string) => void
): Promise<void> {
  const file = reviewFile(document.uri.fsPath);
  try {
    if (message.type === 'review.add') {
      addThread(file, {
        quote: message.quote,
        blockIndex: message.blockIndex,
        line: message.line,
        prefix: message.prefix,
        suffix: message.suffix,
        body: message.body,
      });
    } else if (message.type === 'review.reply') {
      if (!message.body.trim()) return;
      replyThread(file, message.id, message.body);
    } else if (message.type === 'review.edit') {
      if (!message.body.trim()) return;
      editComment(file, message.threadId, message.commentId, message.body);
    } else if (message.type === 'review.resolve') {
      const thread = loadReviewState(file).threads.find(item => item.id === message.id);
      if (thread) setThreadResolved(file, message.id, thread.status !== 'resolved');
    } else {
      const answer = await vscode.window.showWarningMessage('MDMan: 删除这条批注？', { modal: true }, '删除');
      if (answer !== '删除') return;
      deleteThread(file, message.id);
    }
    postSync(document.uri);
  } catch (error) {
    log(`[review] ${message.type} failed: ${String(error)}`);
  }
}
