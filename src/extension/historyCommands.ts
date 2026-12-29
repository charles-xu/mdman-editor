/** Commands to compare and restore snapshots captured before external updates. */
import * as vscode from 'vscode';
import * as path from 'node:path';
import { activeMarkdownDocument } from './activeDocument';
import { historyRoot, listSnapshots, readSnapshot } from './historyStore';
import { topLevelBlocks } from './sync/blockStitch';
import { replaceDocumentText } from './documentEdit';

function rootFor(document: vscode.TextDocument): string {
  return historyRoot(document.uri.fsPath);
}

function latestSnapshot(document: vscode.TextDocument): { path: string; content: string } | null {
  const latest = listSnapshots(rootFor(document))[0];
  if (!latest) return null;
  const content = readSnapshot(latest.path);
  return content === null ? null : { path: latest.path, content };
}

async function restoreSnapshot(document: vscode.TextDocument, content: string, flush: (uri: vscode.Uri) => Promise<void>, message: string): Promise<void> {
  const answer = await vscode.window.showWarningMessage(message, { modal: true }, '恢复');
  if (answer !== '恢复') return;
  await flush(document.uri);
  await replaceDocumentText(document, content);
  void vscode.window.showInformationMessage('MDMan: 已恢复快照。');
}

export function registerHistoryCommands(flush: (uri: vscode.Uri) => Promise<void>): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand('mdman.history.diff', async () => {
      const document = activeMarkdownDocument();
      if (!document) {
        void vscode.window.showWarningMessage('MDMan: 当前没有活动的 Markdown 文档。');
        return;
      }
      const snapshot = latestSnapshot(document);
      if (!snapshot) {
        void vscode.window.showInformationMessage('MDMan: 还没有外部改动前的快照。');
        return;
      }
      const left = vscode.Uri.file(snapshot.path);
      await vscode.commands.executeCommand('vscode.diff', left, document.uri, `外部改动前 ↔ ${path.basename(document.uri.fsPath)}`);
    }),
    vscode.commands.registerCommand('mdman.history.list', async () => {
      const document = activeMarkdownDocument();
      if (!document) {
        void vscode.window.showWarningMessage('MDMan: 当前没有活动的 Markdown 文档。');
        return;
      }
      const snapshots = listSnapshots(rootFor(document));
      if (snapshots.length === 0) {
        void vscode.window.showInformationMessage('MDMan: 还没有外部改动前的快照。');
        return;
      }
      const picked = await vscode.window.showQuickPick(
        snapshots.map((item, index) => ({
          label: `${index === 0 ? '最新' : `#${index + 1}`} · ${new Date(item.time).toLocaleString()}`,
          description: `${item.size} 字节`,
          path: item.path,
        })),
        { placeHolder: '选择要查看/恢复的外部改动前快照', ignoreFocusOut: true }
      );
      if (!picked) return;
      const action = await vscode.window.showQuickPick(
        [
          { label: '查看与当前文档的差异', action: 'diff' as const },
          { label: '恢复此快照', action: 'restore' as const },
        ],
        { placeHolder: '要做什么？', ignoreFocusOut: true }
      );
      if (!action) return;
      if (action.action === 'diff') {
        await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(picked.path), document.uri, `快照 ↔ ${path.basename(document.uri.fsPath)}`);
        return;
      }
      const content = readSnapshot(picked.path);
      if (content === null) {
        void vscode.window.showErrorMessage('MDMan: 快照文件无法读取。');
        return;
      }
      await restoreSnapshot(document, content, flush, 'MDMan: 恢复此快照？当前内容会被覆盖。');
    }),
    vscode.commands.registerCommand('mdman.history.blocks', async () => {
      const document = activeMarkdownDocument();
      if (!document) {
        void vscode.window.showWarningMessage('MDMan: 当前没有活动的 Markdown 文档。');
        return;
      }
      const snapshot = latestSnapshot(document);
      if (!snapshot) {
        void vscode.window.showInformationMessage('MDMan: 还没有外部改动前的快照。');
        return;
      }
      await flush(document.uri);
      const current = document.getText();
      const oldBlocks = topLevelBlocks(snapshot.content);
      const newBlocks = topLevelBlocks(current);
      if (oldBlocks.length !== newBlocks.length) {
        void vscode.window.showInformationMessage('MDMan: 快照与当前文档块数量不同，请使用整篇快照恢复。');
        return;
      }
      const changed = newBlocks
        .map((block, index) => ({ index, block, old: oldBlocks[index] }))
        .filter(item => item.block.text !== item.old.text);
      if (changed.length === 0) {
        void vscode.window.showInformationMessage('MDMan: 当前文档与快照没有块级差异。');
        return;
      }
      const picked = await vscode.window.showQuickPick(
        changed.map(item => ({
          label: `第 ${item.index + 1} 块`,
          description: item.block.text.replace(/\s+/g, ' ').slice(0, 60) || '（空块）',
          detail: `旧：${item.old.text.replace(/\s+/g, ' ').slice(0, 80)}`,
          index: item.index,
          picked: false,
        })),
        { canPickMany: true, placeHolder: '选择要恢复为快照旧内容的块（其余块保留当前内容）', ignoreFocusOut: true }
      );
      if (!picked || picked.length === 0) return;
      const nextLines = current.split('\n');
      for (const item of [...picked].sort((a, b) => b.index - a.index)) {
        const block = newBlocks[item.index];
        nextLines.splice(block.start, block.end - block.start, ...oldBlocks[item.index].text.split('\n'));
      }
      await replaceDocumentText(document, nextLines.join('\n'));
      void vscode.window.showInformationMessage(`MDMan: 已按块恢复 ${picked.length} 个块。`);
    }),
    vscode.commands.registerCommand('mdman.history.restore', async () => {
      const document = activeMarkdownDocument();
      if (!document) {
        void vscode.window.showWarningMessage('MDMan: 当前没有活动的 Markdown 文档。');
        return;
      }
      const snapshot = latestSnapshot(document);
      if (!snapshot) {
        void vscode.window.showInformationMessage('MDMan: 还没有可恢复的快照。');
        return;
      }
      await restoreSnapshot(document, snapshot.content, flush, 'MDMan: 恢复上次外部改动前的快照？当前内容会被覆盖。');
    }),
  ];
}
