/**
 * Outline: a VS Code tree view fed from the TextDocument, not from the renderer.
 *
 * The host already owns the authoritative source, so parsing it here costs one
 * markdown pass and can never disagree with what is on disk. Asking the webview
 * for its headings would add a round trip and a second truth.
 *
 * The panel is NESTED by heading level. Returning `[]` for every element - the
 * first version - made all headings siblings, which is useless on a real spec
 * document with 40 headings.
 *
 * Identity: `HeadingItem`s are CACHED and reused for as long as a heading line
 * still exists. `TreeView.reveal` works on object identity, so handing out a
 * fresh item per `getChildren` call would make the highlight silently do
 * nothing - and `getParent` (which reveal needs to walk up to the root) would
 * have no way to answer at all.
 */
import * as vscode from 'vscode';
import {
  buildHeadingTree,
  extractHeadings,
  headingNodeAtLine,
  slugify,
  unescapeHeadingText,
  type Heading,
  type HeadingNode,
} from './sync/headings';

export type { Heading, HeadingNode };
export { buildHeadingTree, extractHeadings, headingNodeAtLine, unescapeHeadingText } from './sync/headings';

/*
 * 标题项**不带图标**（用户 2026-12-08 明确要求：「大纲里的图标也去掉吧，清爽些」）。
 *
 * 曾经每级一个 codicon（symbol-enum / symbol-key / …），本意是「不靠缩进也能看出层级」，
 * 但 VS Code 的大纲树本来就有缩进与折叠箭头，图标只是把文字挤窄、每行更吵。层级信息
 * 已经由缩进表达，再加六种形状彼此之间也没有可读的映射关系（谁会记得 symbol-operator
 * 是三级？）。所以删掉，不要再用 `iconPath`——留着它等于这个决定没做。
 */

class HeadingItem extends vscode.TreeItem {
  /**
   * Not `readonly`: a REUSED item is re-pointed at the rebuilt node, whose
   * `children` array is what `getChildren` will walk next.
   */
  node: HeadingNode;

  constructor(node: HeadingNode) {
    // `unescapeHeadingText`: the tree shows what a READER sees (`1. 范围`, `# 号`),
    // not the CommonMark escapes the source needs (`1\. 范围`) - otherwise the
    // same heading reads two different ways in one window. `heading.text` stays
    // raw, because `[toc]` slugs and the numbering check are about the file's
    // bytes. See `sync/headings.ts`.
    super(
      unescapeHeadingText(node.heading.text) || '（空标题）',
      node.children.length > 0
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.None
    );
    this.node = node;
    // Stable across refreshes so the selection survives a rebuild. Without it
    // VS Code treats every rebuilt item as a different element.
    this.id = `mdLive.heading.${node.heading.line}`;
    // Tooltip同样用显示文本：提示里出现 `1\. 范围` 与树上不一致，等于把刚修掉
    // 的那个别扭又搬到了悬停里。
    this.tooltip = `${'#'.repeat(node.heading.level)} ${unescapeHeadingText(node.heading.text)}`;
    this.contextValue = 'mdLiveHeading';
    this.command = {
      command: 'mdLive.revealHeading',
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
}

export class OutlineProvider implements vscode.TreeDataProvider<HeadingItem> {
  private readonly changeEmitter = new vscode.EventEmitter<HeadingItem | undefined>();
  readonly onDidChangeTreeData = this.changeEmitter.event;

  private document: vscode.TextDocument | undefined;
  private treeCache: { text: string; roots: HeadingNode[] } | undefined;
  /** One item per heading line, shared by `getChildren` and `reveal`. */
  private readonly items = new Map<number, HeadingItem>();
  private readonly parents = new Map<number, HeadingItem | undefined>();

  /**
   * Point the panel at `document`.
   *
   * Re-firing the change event when nothing changed is not free: VS Code
   * re-reads the tree and the selection is rebuilt with it. The outline is now
   * refreshed on every scroll frame (see `mdLive.viewportLine`), so the
   * unchanged case must be a silent no-op or the highlight would flicker for
   * the whole time the user scrolls.
   */
  refresh(document?: vscode.TextDocument): void {
    const next = document ?? this.document;
    const sameDocument = next === this.document;
    if (sameDocument && next && this.treeCache?.text === next.getText()) return;
    if (next) this.document = next;
    this.treeCache = undefined;
    this.changeEmitter.fire(undefined);
  }

  /** 面板当前指向的文档是不是 `document`。 */
  isShowing(document: vscode.TextDocument): boolean {
    return this.document !== undefined && this.document.uri.toString() === document.uri.toString();
  }

  /**
   * 清空面板，不再指向任何文档。
   *
   * 与 `refresh()` 的区别：`refresh(undefined)` 会**保留**当前文档（那是滚动时
   * 「没有新文档就别动」的意思），文档关闭后不能用它——面板会继续显示一个已经
   * 不存在的文件的大纲，点进去也跳不动。
   *
   * 单独一个方法而不是给 `refresh` 加开关：两者语义相反，开关会让调用点看不出
   * 意图，而这里正是需要一眼分清的地方。
   */
  clear(): void {
    if (!this.document) return;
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
    const text = this.document?.getText() ?? '';
    if (this.treeCache?.text === text) return this.treeCache.roots;
    const roots = buildHeadingTree(extractHeadings(text));
    this.treeCache = { text, roots };
    this.index(roots);
    return roots;
  }

  /**
   * Rebuild the item cache and the parent links in one pre-order pass.
   *
   * An item is REUSED when its heading still exists at the same line, same
   * level and same text. That is what makes the highlight survive an edit
   * elsewhere in the document: VS Code tracks the tree selection by element
   * identity, so handing back a fresh item for an unchanged heading would clear
   * the selection and `reveal` would have to re-take it - a visible flicker on
   * every keystroke.
   */
  private index(roots: HeadingNode[]): void {
    const previous = new Map(this.items);
    this.items.clear();
    this.parents.clear();
    const walk = (nodes: HeadingNode[], up: HeadingItem | undefined): void => {
      for (const node of nodes) {
        const before = previous.get(node.heading.line);
        let item: HeadingItem;
        if (before && before.matches(node)) {
          // Re-point the reused item at the rebuilt node: its `children`
          // array is what `getChildren` walks next.
          before.node = node;
          item = before;
        } else {
          item = new HeadingItem(node);
        }
        this.items.set(node.heading.line, item);
        this.parents.set(node.heading.line, up);
        walk(node.children, item);
      }
    };
    walk(roots, undefined);
  }

  private itemFor(node: HeadingNode): HeadingItem {
    const existing = this.items.get(node.heading.line);
    if (existing) return existing;
    // A node the index pass has not seen: only reachable if a caller built a
    // tree of its own, which no caller does. Cheap to be correct anyway.
    const item = new HeadingItem(node);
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
