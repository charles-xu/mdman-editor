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
  unescapeHeadingText,
  type Heading,
  type HeadingNode,
} from './sync/headings';
import { computeNumbers, headingNumberLabel, cleanHeadingDisplay } from '../shared/headingNumbers';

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
  private readonly items = new Map<number, HeadingItem>();
  private readonly parents = new Map<number, HeadingItem | undefined>();
  /** Display label per heading line, numbering applied when the setting is on. */
  private labels = new Map<number, string>();

  /**
   * @param isNumberingEnabled 按文档回答「这个文档要不要显示标题编号」：
   * 宿主把 `mdman.headingNumbering` 与工具栏按文件覆盖合起来再传进来。
   * 注入而不是在模块里读配置，`node --test` 才能直接驱动大纲树。
   */
  constructor(
    private readonly isNumberingEnabled: (document: vscode.TextDocument) => boolean = () => false
  ) {}

  /**
   * Point the panel at `document`.
   *
   * Re-firing the change event when nothing changed is not free: VS Code
   * re-reads the tree and the selection is rebuilt with it. The outline is now
   * refreshed on every scroll frame (see `mdman.viewportLine`), so the
   * unchanged case must be a silent no-op or the highlight would flicker for
   * the whole time the user scrolls.
   */
  refresh(document?: vscode.TextDocument): void {
    const next = document ?? this.document;
    const sameDocument = next === this.document;
    const numbered = next ? this.isNumberingEnabled(next) : false;
    if (
      sameDocument &&
      next &&
      this.treeCache?.text === next.getText() &&
      this.treeCache.numbered === numbered
    ) {
      return;
    }
    if (next) this.document = next;
    this.treeCache = undefined;
    this.changeEmitter.fire(undefined);
  }

  /**
   * 标题编号设置变了：丢掉缓存并通知树重画。
   *
   * 单独一个方法而不是靠 `refresh()`：设置变化时文档文本没变，`refresh()`
   * 的「没变就别动」会把它当成空操作；这里必须强制重建标签。
   */
  refreshNumbering(): void {
    this.treeCache = undefined;
    this.labels.clear();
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
