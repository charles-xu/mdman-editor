/** Replace a document's full text through a single WorkspaceEdit. */
import * as vscode from 'vscode';

export async function replaceDocumentText(document: vscode.TextDocument, next: string): Promise<boolean> {
  const edit = new vscode.WorkspaceEdit();
  edit.replace(
    document.uri,
    new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)),
    next
  );
  return vscode.workspace.applyEdit(edit);
}
