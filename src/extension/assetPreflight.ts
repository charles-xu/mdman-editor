/** Warn before exporting a document that still has missing image/attachment refs. */
import * as vscode from 'vscode';
import * as path from 'node:path';
import { extractAssetRefs } from './assetIndex';

export async function confirmMissingAssets(document: vscode.TextDocument): Promise<boolean> {
  const refs = extractAssetRefs(document.getText(), path.dirname(document.uri.fsPath)).filter(ref => ref.status === 'missing');
  if (refs.length === 0) return true;
  const sample = refs.slice(0, 8).map(ref => `- 第 ${ref.line + 1} 行：${ref.target}`).join('\n');
  const more = refs.length > 8 ? `\n…另有 ${refs.length - 8} 处` : '';
  const answer = await vscode.window.showWarningMessage(
    `MDMan: 发现 ${refs.length} 个缺失的图片/附件引用：\n${sample}${more}\n继续导出可能导致缺图或导出失败。`,
    { modal: true },
    '继续导出',
    '取消'
  );
  return answer === '继续导出';
}
