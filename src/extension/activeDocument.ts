/**
 * Which document is the user looking at? One answer for every host-side caller.
 *
 * `window.activeTextEditor` is undefined whenever a custom editor is the active
 * tab (measured), so the tab group has to be asked first. Four modules used to
 * walk `tabGroups` with slightly different rules - the export command, the
 * outline, the word-count status bar and the provider's pane counting - which is
 * exactly how split groups end up disagreeing about the active file. Keep the
 * traversal here.
 */
import * as vscode from 'vscode';

/** The focused tab: active tab of the focused group, falling back to any active tab. */
export function activeTab(): vscode.Tab | undefined {
  const groups = vscode.window.tabGroups.all;
  const group =
    groups.find(candidate => candidate.isActive) ??
    groups.find(candidate => candidate.tabs.some(tab => tab.isActive)) ??
    groups[0];
  return group?.tabs.find(candidate => candidate.isActive);
}

/**
 * URI of the active tab, whichever kind of editor it is; falls back to the
 * active text editor for a plain editor whose tab input carries no URI.
 */
export function activeTabUri(): vscode.Uri | undefined {
  const input = activeTab()?.input as { uri?: vscode.Uri } | undefined;
  return input?.uri ?? vscode.window.activeTextEditor?.document.uri;
}

/** Open TextDocument for `uri`, if VS Code currently holds one. */
export function openDocumentFor(uri: vscode.Uri | undefined): vscode.TextDocument | undefined {
  if (!uri) return undefined;
  const key = uri.toString();
  return vscode.workspace.textDocuments.find(candidate => candidate.uri.toString() === key);
}

/** The active tab's URI when that tab is a custom editor of `viewType`. */
export function activeCustomEditorUri(viewType: string): vscode.Uri | undefined {
  // Structural check on `input` (TabInputCustom carries viewType + uri) keeps
  // this independent of the runtime class, which test stubs do not have.
  const input = activeTab()?.input as { viewType?: string; uri?: vscode.Uri } | undefined;
  return input?.viewType === viewType ? input.uri : undefined;
}

/** The active document, only when it is Markdown. */
export function activeMarkdownDocument(): vscode.TextDocument | undefined {
  const document = openDocumentFor(activeTabUri());
  if (!document) return undefined;
  return document.languageId === 'markdown' || /\.(md|markdown)$/i.test(document.fileName)
    ? document
    : undefined;
}

/**
 * Resolve a command's target document:
 * explicit argument -> active tab -> active text editor.
 */
export function resolveDocument(
  explicit?: vscode.Uri | vscode.TextDocument
): vscode.TextDocument | null {
  if (explicit && 'uri' in explicit) return explicit as vscode.TextDocument;
  const uri = (explicit as vscode.Uri | undefined) ?? activeTabUri();
  return openDocumentFor(uri) ?? null;
}
