/** Pure helpers for provider document state and revert detection. */
import * as vscode from 'vscode';
import { detectInlineHtmlLoss, summarizeLoss } from './sync/lossGuard';

export const PANE_CLOSE_REVERT_WINDOW_MS = 2000;

export function paneCountFor(document: vscode.TextDocument): number {
  const uri = document.uri.toString();
  return vscode.window.tabGroups.all.reduce(
    (count, group) =>
      count +
      group.tabs.filter(tab => (tab.input as { uri?: vscode.Uri } | undefined)?.uri?.toString() === uri).length,
    0
  );
}

export function hasRecentClose(map: Map<string, number>, key: string, now = Date.now()): boolean {
  const at = map.get(key);
  return at !== undefined && now - at <= PANE_CLOSE_REVERT_WINDOW_MS;
}

export function shouldRestoreAfterRevert(
  document: vscode.TextDocument,
  key: string,
  paneClosedAt: Map<string, number>
): boolean {
  const panes = paneCountFor(document);
  if (panes < 1) return false;
  return panes >= 2 || hasRecentClose(paneClosedAt, key);
}

export function sameText(a: string | undefined, b: string): boolean {
  if (a === undefined) return false;
  if (a === b) return true;
  if (!a.includes('\r') && !b.includes('\r')) return false;
  return a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');
}

export function isRevertPending(
  document: vscode.TextDocument,
  key: string,
  state: {
    restoring: Set<string>;
    lastGoodText: Map<string, string>;
    paneClosedAt: Map<string, number>;
  }
): boolean {
  if (state.restoring.has(key)) return true;
  if (document.isDirty) return false;
  if (!shouldRestoreAfterRevert(document, key, state.paneClosedAt)) return false;
  const known = state.lastGoodText.get(key);
  return known !== undefined && !sameText(known, document.getText());
}

export async function diskText(document: vscode.TextDocument): Promise<string | undefined> {
  try {
    const bytes = await vscode.workspace.fs.readFile(document.uri);
    return new TextDecoder().decode(bytes);
  } catch {
    return undefined;
  }
}

export function lossReport(text: string) {
  const report = detectInlineHtmlLoss(text);
  return { ...report, summary: summarizeLoss(report) };
}
