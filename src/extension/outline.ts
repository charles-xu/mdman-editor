/** Outline: a VS Code tree view fed from the TextDocument, not from the renderer. */
import * as vscode from 'vscode';
import {
  buildHeadingTree,
  extractHeadings,
  unescapeHeadingText,
  type Heading,
  type HeadingNode,
} from './sync/headings';
import { computeNumbers, headingNumberLabel, cleanHeadingDisplay } from '../shared/headingNumbers';
import { cacheGet, cacheSet } from './sidebarCache';

export type { Heading, HeadingNode };
export { buildHeadingTree, extractHeadings, headingNodeAtLine, unescapeHeadingText } from './sync/headings';

/*
 * 标题项不带图标：层级由 VS Code 大纲树自己的缩进与折叠箭头表达，不再用 iconPath。
 */

class HeadingItem extends vscode.TreeItem {
  /**
   * Not `readonly`: a REUSED item is re-pointed at the rebuilt node, whose
   * `children` array is what `getChildren` will walk next.
   */
  node: HeadingNode;
  /** What the tree currently shows (without the `#` tooltip prefix). */
  private labelText: string;

  constructor(node: HeadingNode, labelText: string) {
    // `unescapeHeadingText` + numbering: the tree shows what a READER sees
    // (`1. 范围`, `# 号`), not the CommonMark escapes the source needs
    // (`1\. 范围`) - otherwise the same heading reads two different ways in
    // one window. `heading.text` stays raw, because `[toc]` slugs and the
    // numbering check are about the file's bytes. See `sync/headings.ts`.
    super(
      labelText || '（空标题）',
      node.children.length > 0
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.None
    );
    this.node = node;
    this.labelText = labelText;
    // Stable across refreshes so the selection survives a rebuild. Without it
    // VS Code treats every rebuilt item as a different element.
    this.id = `mdman.heading.${node.heading.line}`;
    // Tooltip同样用显示文本：提示里出现 `1\. 范围` 与树上不一致，等于把刚修掉
    // 的那个别扭又搬到了悬停里。
    this.tooltip = `${'#'.repeat(node.heading.level)} ${labelText}`;
    this.contextValue = 'mdmanHeading';
    this.command = {
      command: 'mdman.revealHeading',
      title: '跳转到标题',
      // 参数仍然是**原始行**：宿主按行号定位，渲染层的 `normalizeForAnchor`
      // 会把转义与转义后的字符一并抹平，两条路都能对上。
      arguments: [node.heading],
    };
  }

  /** Same heading, same place: reuse the item so the selection survives. */
  matches(node: HeadingNode): boolean {
    return (
      this.node.heading.line === node.heading.line &&
      this.node.heading.level === node.heading.level &&
      this.node.heading.text === node.heading.text
    );
  }

  /**
   * Re-point a reused item at the rebuilt node. The label is refreshed too:
   * auto-numbering can change for a heading whose own line did not move (an
   * inserted chapter above it renumbers everything below).
   */
  update(node: HeadingNode, labelText: string): void {
    this.node = node;
    // Children can appear/disappear without this heading's own line/level/text
    // changing (a following heading changes level). Reused items must refresh
    // the tree's collapse affordance too, or a stale dropdown arrow remains.
    this.collapsibleState = node.children.length > 0
      ? vscode.TreeItemCollapsibleState.Expanded
      : vscode.TreeItemCollapsibleState.None;
    if (labelText === this.labelText) return;
    this.labelText = labelText;
    this.label = labelText || '（空标题）';
    this.tooltip = `${'#'.repeat(node.heading.level)} ${labelText}`;
  }
}

export class OutlineProvider implements vscode.TreeDataProvider<HeadingItem> {
  private readonly changeEmitter = new vscode.EventEmitter<HeadingItem | undefined>();
  readonly onDidChangeTreeData = this.changeEmitter.event;

  private document: vscode.TextDocument | undefined;
  private treeCache: { text: string; numbered: boolean; roots: HeadingNode[] } | undefined;
  /** One item per heading line, shared by `getChildren` and `reveal`. */
  private items = new Map<number, HeadingItem>();
  private parents = new Map<number, HeadingItem | undefined>();
  /** Display label per heading line, numbering applied when the setting is on. */
  private labels = new Map<number, string>();
  private readonly cache = new Map<string, {
    text: string;
    numbered: boolean;
    roots: HeadingNode[];
    items: Map<number, HeadingItem>;
    parents: Map<number, HeadingItem | undefined>;
    labels: Map<number, string>;
  }>();

  /**
   * @param isNumberingEnabled 按文档回答「这个文档要不要显示标题编号」：
   * 宿主把 `mdman.headingNumbering` 与工具栏按文件覆盖合起来再传进来。
   * 注入而不是在模块里读配置，`node --test` 才能直接驱动大纲树。
   */
  constructor(
    private readonly isNumberingEnabled: (document: vscode.TextDocument) => boolean = () => false
  ) {}

  /** Point the panel at `document`; recent documents are restored from a bounded cache. */
  refresh(document?: vscode.TextDocument): void {
    const next = document ?? this.document;
    if (!next) return;
    const key = next.uri.toString();
    const numbered = this.isNumberingEnabled(next);
    const text = next.getText();
    const sameDocument = this.document?.uri.toString() === key;
    if (sameDocument && this.treeCache?.text === text && this.treeCache.numbered === numbered) {
      return;
    }
    this.document = next;
    const cached = cacheGet(this.cache, key);
    if (cached && cached.text === text && cached.numbered === numbered) {
      this.treeCache = { text, numbered, roots: cached.roots };
      this.items = cached.items;
      this.parents = cached.parents;
      this.labels = cached.labels;
    } else {
      this.treeCache = undefined;
      if (!sameDocument) {
        this.items = new Map();
        this.parents = new Map();
        this.labels = new Map();
      }
    }
    this.changeEmitter.fire(undefined);
  }

  /**
   * 标题编号设置变了：丢掉缓存并通知树重画。
   *
   * 单独一个方法而不是靠 `refresh()`：设置变化时文档文本没变，`refresh()`
   * 的「没变就别动」会把它当成空操作；这里必须强制重建标签。
   */
  refreshNumbering(): void {
    if (this.document) this.cache.delete(this.document.uri.toString());
    this.treeCache = undefined;
    this.labels.clear();
    this.changeEmitter.fire(undefined);
  }

  /** 面板当前指向的文档是不是 `document`。 */
  isShowing(document: vscode.TextDocument): boolean {
    return this.document !== undefined && this.document.uri.toString() === document.uri.toString();
  }

  /** 清空面板，不再指向任何文档。 */
  clear(): void {
    if (!this.document) return;
    this.cache.delete(this.document.uri.toString());
    this.document = undefined;
    this.treeCache = undefined;
    this.items.clear();
    this.parents.clear();
    this.changeEmitter.fire(undefined);
  }

  getTreeItem(element: HeadingItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: HeadingItem): HeadingItem[] {
    if (!this.document) return [];
    const nodes = element ? element.node.children : this.tree();
    return nodes.map(node => this.itemFor(node));
  }

  /**
   * Required by `TreeView.reveal`, which walks from the element up to the root
   * to build the path it has to expand.
   */
  getParent(element: HeadingItem): HeadingItem | undefined {
    return this.parents.get(element.node.heading.line);
  }

  private tree(): HeadingNode[] {
    const document = this.document;
    const text = document?.getText() ?? '';
    const numbered = document ? this.isNumberingEnabled(document) : false;
    if (this.treeCache?.text === text && this.treeCache.numbered === numbered) {
      return this.treeCache.roots;
    }
    const headings = extractHeadings(text);
    const numbers = numbered ? computeNumbers(headings) : headings.map(() => null);
    this.labels = new Map(
      headings.map((heading, index) => [
        heading.line,
        headingNumberLabel(cleanHeadingDisplay(unescapeHeadingText(heading.text)), numbers[index] ?? null),
      ])
    );
    const roots = buildHeadingTree(headings);
    this.treeCache = { text, numbered, roots };
    this.index(roots);
    if (document) {
      cacheSet(this.cache, document.uri.toString(), {
        text, numbered, roots, items: this.items, parents: this.parents, labels: this.labels,
      });
    }
    return roots;
  }

  /** Rebuild the item cache and parent links in one pre-order pass. */
  private index(roots: HeadingNode[]): void {
    const previous = new Map(this.items);
    this.items.clear();
    this.parents.clear();
    const walk = (nodes: HeadingNode[], up: HeadingItem | undefined): void => {
      for (const node of nodes) {
        const label = this.labelFor(node);
        const before = previous.get(node.heading.line);
        let item: HeadingItem;
        if (before && before.matches(node)) {
          // Re-point the reused item at the rebuilt node: its `children`
          // array is what `getChildren` walks next. The label is updated too
          // because numbering can change without this heading moving.
          before.update(node, label);
          item = before;
        } else {
          item = new HeadingItem(node, label);
        }
        this.items.set(node.heading.line, item);
        this.parents.set(node.heading.line, up);
        walk(node.children, item);
      }
    };
    walk(roots, undefined);
  }

  private labelFor(node: HeadingNode): string {
    return this.labels.get(node.heading.line) ?? cleanHeadingDisplay(unescapeHeadingText(node.heading.text));
  }

  private itemFor(node: HeadingNode): HeadingItem {
    const existing = this.items.get(node.heading.line);
    if (existing) return existing;
    // A node the index pass has not seen: only reachable if a caller built a
    // tree of its own, which no caller does. Cheap to be correct anyway.
    const item = new HeadingItem(node, this.labelFor(node));
    this.items.set(node.heading.line, item);
    return item;
  }

  /** Flat list, for the reveal command and for callers that only need titles. */
  headings(): Heading[] {
    return this.document ? extractHeadings(this.document.getText()) : [];
  }

  /** The nested form. */
  outlineTree(): HeadingNode[] {
    return this.tree();
  }

  /**
   * The item for a heading that starts on `line` (0-based source line), so the
   * caller can hand it to `TreeView.reveal`. Undefined when that line holds no
   * heading - reveal must then be skipped, not given a guess.
   */
  itemAtLine(line: number): HeadingItem | undefined {
    this.tree();
    return this.items.get(line);
  }
}
