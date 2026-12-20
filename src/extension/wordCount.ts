/**
 * Word-count status bar item for the active MDMan rich-editor tab.
 *
 * The renderer counts words / characters (and the selection's counts) and
 * reports them throttled via `stats` messages. The host adds the file's line
 * count from the TextDocument - the only side that knows the Markdown source
 * lines - and owns the status bar item.
 *
 * Visibility follows the focused tab: switching to a plain text editor or any
 * other file hides the item, switching back to a retained webview shows the
 * last reported counts immediately (no waiting for the next keystroke).
 */
import * as vscode from 'vscode';
import {
  countLines,
  formatCountDetail,
  formatCountTooltip,
  formatStatusBarText,
  type CountSnapshot,
  type DocumentCounts,
} from '../shared/textStats';
import { activeCustomEditorUri } from './activeDocument';

export class WordCountStatus implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly stats = new Map<string, DocumentCounts>();
  private readonly disposables: vscode.Disposable[] = [];
  private activeKey: string | undefined;
  private snapshot: CountSnapshot | undefined;

  constructor(private readonly viewType: string) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.item.name = 'MDMan 字数统计';
    this.item.command = 'mdman.wordCountDetails';
    this.disposables.push(
      this.item,
      vscode.window.tabGroups.onDidChangeTabs(() => this.syncActive()),
      vscode.window.tabGroups.onDidChangeTabGroups(() => this.syncActive()),
      vscode.window.onDidChangeActiveTextEditor(() => this.syncActive()),
      vscode.workspace.onDidChangeTextDocument(event => {
        if (event.contentChanges.length === 0) return;
        if (event.document.uri.toString() === this.activeKey) this.render();
      })
    );
    this.syncActive();
  }

  /** The renderer reported fresh counts for `document`. */
  update(document: vscode.TextDocument, stats: DocumentCounts): void {
    const key = document.uri.toString();
    this.stats.set(key, {
      words: stats.words,
      characters: stats.characters,
      selection: stats.selection,
    });
    if (key === this.activeKey) this.render();
    // The tab-change event normally tells us which tab is active first; if a
    // report beats it (activation order, restored webview), resolve it now
    // rather than dropping the first update.
    else if (this.activeKey === undefined) this.syncActive();
  }

  /** A closed document's stale counts must not resurface if it is reopened. */
  forget(uri: vscode.Uri): void {
    const key = uri.toString();
    this.stats.delete(key);
    if (this.activeKey !== key) return;
    this.activeKey = undefined;
    this.snapshot = undefined;
    this.item.hide();
  }

  /** Snapshot currently shown in the status bar (for the details popup). */
  current(): CountSnapshot | undefined {
    return this.snapshot;
  }

  dispose(): void {
    for (const disposable of this.disposables.splice(0)) disposable.dispose();
    this.item.dispose();
  }

  private syncActive(): void {
    const key = activeCustomEditorUri(this.viewType)?.toString();
    this.activeKey = key;
    if (!key) {
      this.snapshot = undefined;
      this.item.hide();
      return;
    }
    this.render();
  }

  private render(): void {
    if (!this.activeKey) return;
    const stats = this.stats.get(this.activeKey);
    if (!stats) {
      this.snapshot = undefined;
      this.item.hide();
      return;
    }
    const document = vscode.workspace.textDocuments.find(
      candidate => candidate.uri.toString() === this.activeKey
    );
    const lines = document ? countLines(document.getText()) : 0;
    this.snapshot = {
      words: stats.words,
      characters: stats.characters,
      lines,
      selection: stats.selection,
    };
    this.item.text = formatStatusBarText(this.snapshot);
    this.item.tooltip = formatCountTooltip(this.snapshot);
    this.item.show();
  }

  /** Text shown by the status bar item's click command. */
  detailText(): string | undefined {
    return this.snapshot ? formatCountDetail(this.snapshot) : undefined;
  }
}
