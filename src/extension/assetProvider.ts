/** Sidebar tree for image / attachment references in the active Markdown document. */
import * as vscode from 'vscode';
import * as path from 'node:path';
import { extractAssetRefs, type AssetRef, type AssetStatus } from './assetIndex';

const STATUS_LABEL: Record<AssetStatus, string> = {
  local: '本地',
  remote: '远程',
  data: '内嵌',
  anchor: '锚点',
  missing: '缺失',
};

export class AssetItem extends vscode.TreeItem {
  readonly ref: AssetRef;

  constructor(ref: AssetRef) {
    const name = ref.alt || path.basename(ref.target.split(/[?#]/)[0] || ref.target) || '资源';
    super(`${ref.kind === 'image' ? '图' : '附件'} · ${name}`);
    this.ref = ref;
    this.id = `mdman.asset.${ref.line}.${ref.destStart}`;
    this.description = STATUS_LABEL[ref.status];
    this.tooltip = `${ref.target}\n${STATUS_LABEL[ref.status]} · 第 ${ref.line + 1} 行`;
    this.contextValue = `mdmanAsset.${ref.status}`;
    this.command = {
      command: 'mdman.asset.open',
      title: '定位资源',
      arguments: [ref],
    };
  }
}

export class AssetProvider implements vscode.TreeDataProvider<AssetItem> {
  private readonly changeEmitter = new vscode.EventEmitter<AssetItem | undefined>();
  readonly onDidChangeTreeData = this.changeEmitter.event;
  private document: vscode.TextDocument | undefined;
  private cache: { text: string; items: AssetItem[] } | undefined;

  refresh(document?: vscode.TextDocument): void {
    const next = document ?? this.document;
    if (next) this.document = next;
    this.cache = undefined;
    this.changeEmitter.fire(undefined);
  }

  clear(): void {
    if (!this.document) return;
    this.document = undefined;
    this.cache = undefined;
    this.changeEmitter.fire(undefined);
  }

  isShowing(document: vscode.TextDocument): boolean {
    return this.document !== undefined && this.document.uri.toString() === document.uri.toString();
  }

  getTreeItem(element: AssetItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: AssetItem): AssetItem[] {
    if (element || !this.document) return [];
    const text = this.document.getText();
    if (this.cache?.text === text) return this.cache.items;
    const dir = path.dirname(this.document.uri.fsPath);
    const items = extractAssetRefs(text, dir).map(ref => new AssetItem(ref));
    this.cache = { text, items };
    return items;
  }
}
