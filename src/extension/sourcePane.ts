/**
 * 源码窗格同步：富文本视口行号 -> 源窗格位置；用户滚源窗格 -> 行号转给渲染层。
 */
import * as vscode from 'vscode';
import type { HostToWebview } from '../shared/protocol';

/**
 * 自己移动源窗格后，在这段时间内把回来的事件当成回声忽略；两个窗格互相跟随，
 * 事件本身不说明是谁引起的。
 */
const PANE_DRIVE_WINDOW_MS = 300;
/** 源窗格两次 reveal 的最小间隔（用户滚得快时合并）。 */
const PANE_REVEAL_MIN_INTERVAL_MS = 60;

interface PaneState {
  pane?: vscode.TextEditor;
  paneListener?: vscode.Disposable;
  scrollListener?: vscode.Disposable;
  /** 渲染层报告过的最后一行（1-based 文件行）。 */
  line?: number;
  drivingAt?: number;
  /** 我们最后把窗格放到的行，避免对同一行反复 reveal。 */
  onLine?: number;
  /** 把一串 reveal 请求合并成一次（见 `scheduleReveal`）。 */
  revealTimer?: NodeJS.Timeout;
  pendingLine?: number;
}

export interface SourcePaneHost<V> {
  post(view: V, message: HostToWebview): void;
  /** 新行号（富文本视口或源窗格任一侧）。 */
  onViewportLine(document: vscode.TextDocument, fileLine: number): void;
  /** 视图的「源窗格开着没有」可能变了，重新评估是否让渲染层上报视口。 */
  updateWatch(document: vscode.TextDocument, view: V): void;
  /** 源窗格被关掉了（视图还在）。`toggle` 表示由快捷键开关主动关闭。 */
  onPaneClosed(document: vscode.TextDocument, view: V, reason?: 'toggle'): void;
}

export class SourcePaneSync<V extends { ready: boolean }> {
  private readonly states = new WeakMap<V, PaneState>();

  constructor(private readonly host: SourcePaneHost<V>) {}

  private state(view: V): PaneState {
    let state = this.states.get(view);
    if (!state) {
      state = {};
      this.states.set(view, state);
    }
    return state;
  }

  /** 富文本视口 / 源窗格当前一致的行（1-based 文件行）。 */
  lineOf(view: V): number | undefined {
    return this.states.get(view)?.line;
  }

  /** 这个视图旁边现在有源窗格吗。 */
  isOpen(view: V): boolean {
    return Boolean(this.states.get(view)?.pane);
  }

  /** 视图销毁时释放监听与定时器。 */
  release(view: V): void {
    const state = this.states.get(view);
    if (!state) return;
    state.pane = undefined;
    this.cancelReveal(view);
    state.paneListener?.dispose();
    state.scrollListener?.dispose();
    state.paneListener = undefined;
    state.scrollListener = undefined;
  }

  /** 源窗格开着就关掉，关着就打开（`Ctrl+/` 开关语义）。 */
  async toggle(document: vscode.TextDocument, line: number | undefined, view: V): Promise<void> {
    const pane = this.paneOf(view, document);
    if (pane) {
      await this.closePane(document, view, pane);
      return;
    }
    await this.open(document, line, view);
  }

  private async closePane(document: vscode.TextDocument, view: V, pane: vscode.TextEditor): Promise<void> {
    const uri = document.uri.toString();
    const tab = vscode.window.tabGroups.all
      .find(group => group.viewColumn === pane.viewColumn)
      ?.tabs.find(candidate => (candidate.input as { uri?: vscode.Uri } | undefined)?.uri?.toString() === uri);
    if (!tab) return;
    // 先摘掉监听与状态，并在关页签前通知宿主：关闭可能立即触发共享缓冲区回滚，
    // 宿主需要在此之前就知道这是快捷键主动关闭，才能静默还原而不弹提示。
    this.forgetPane(view, document);
    this.host.onPaneClosed(document, view, 'toggle');
    try {
      await vscode.window.tabGroups.close(tab, true);
    } catch {
      // 页签可能已被其他操作关掉；状态已经清理，不再重试。
    }
  }

  /** 清理源窗格状态；返回是否确实清理了一个开着的窗格。 */
  private forgetPane(view: V, document: vscode.TextDocument): boolean {
    const state = this.state(view);
    if (!state.pane && !state.paneListener && !state.scrollListener) return false;
    state.pane = undefined;
    state.drivingAt = undefined;
    state.onLine = undefined;
    this.cancelReveal(view);
    state.paneListener?.dispose();
    state.scrollListener?.dispose();
    state.paneListener = undefined;
    state.scrollListener = undefined;
    this.host.updateWatch(document, view);
    return true;
  }

  /** 富文本视口报告了新的顶部行（1-based 文件行）。 */
  onViewportLine(document: vscode.TextDocument, view: V, fileLine: number): void {
    if (!Number.isFinite(fileLine) || fileLine < 1) return;
    const state = this.state(view);
    if (state.line === fileLine) return;
    state.line = fileLine;
    this.scheduleReveal(view, fileLine);
    this.host.onViewportLine(document, fileLine);
  }

  /** 移动源窗格，但不超过 PANE_REVEAL_MIN_INTERVAL_MS 一次，避免高频 reveal 卡顿。 */
  private scheduleReveal(view: V, line: number): void {
    const state = this.state(view);
    if (!state.pane || !view.ready) return;
    if (this.alreadyOn(view, line)) return;
    const wait = state.drivingAt === undefined
      ? 0
      : Math.max(0, PANE_REVEAL_MIN_INTERVAL_MS - (Date.now() - state.drivingAt));
    if (wait === 0) {
      this.cancelReveal(view);
      this.revealInPane(view, line);
      return;
    }
    // A timer is already pending: just move the target. One reveal will happen.
    state.pendingLine = line;
    if (state.revealTimer) return;
    state.revealTimer = setTimeout(() => {
      state.revealTimer = undefined;
      const pending = state.pendingLine;
      state.pendingLine = undefined;
      if (pending !== undefined) this.revealInPane(view, pending);
    }, wait);
  }

  /** A pending trailing reveal must not fire after the pane is gone. */
  private cancelReveal(view: V): void {
    const state = this.state(view);
    if (state.revealTimer) clearTimeout(state.revealTimer);
    state.revealTimer = undefined;
    state.pendingLine = undefined;
  }

  /** 打开（或重新对齐）源窗格并停在 line 指定的文件行。 */
  async open(document: vscode.TextDocument, line: number | undefined, view: V): Promise<void> {
    const position = line && line > 1 ? new vscode.Position(line - 1, 0) : undefined;
    const selection = position ? new vscode.Selection(position, position) : undefined;
    // Re-opening (second Ctrl+/) with an existing pane: move the pane we have
    // rather than spawning another one in the next column. `Beside` refers to
    // the rich view itself, so a second call would keep walking right.
    let editor = this.paneOf(view, document);
    if (!editor) {
      // A `ViewColumn` that does not exist yet means "give me a new column",
      // which is what keeps every re-open from walking one column further
      // right. `Beside` would re-create on each call.
      const column = this.newColumn();
      editor = await vscode.window.showTextDocument(document, {
        viewColumn: column,
        selection,
        // Never a preview tab: the next file opened would replace the pane the
        // rich view is syncing with. Focus stays in the rich view, which is
        // where the user just pressed the shortcut.
        preview: false,
        preserveFocus: true,
      });
    }
    if (!editor) return;
    this.rememberPane(view, editor);
    // Apply the renderer's line in BOTH cases. When the pane was just created,
    // `selection` placed the cursor there but VS Code does not guarantee that
    // the caret line is scrolled to the very top; when it already existed, only
    // this reveal moves it. Forced: the pane may hold a line we revealed before
    // it was re-shown, and the whole point here is to align it NOW.
    if (position) this.revealInPane(view, position.line + 1, true);
  }

  /** 打开源窗格所在的新列：所有已用列之外的一列。 */
  private newColumn(): vscode.ViewColumn {
    const used = new Set(vscode.window.tabGroups.all.map(group => group.viewColumn));
    for (const column of [
      vscode.ViewColumn.Two,
      vscode.ViewColumn.Three,
      vscode.ViewColumn.Four,
      vscode.ViewColumn.Five,
      vscode.ViewColumn.Six,
      vscode.ViewColumn.Seven,
      vscode.ViewColumn.Eight,
      vscode.ViewColumn.Nine,
    ]) {
      if (!used.has(column)) return column;
    }
    return vscode.ViewColumn.Beside;
  }

  /** A still-open raw editor for this document, if any. */
  private paneOf(view: V, document: vscode.TextDocument): vscode.TextEditor | undefined {
    const state = this.state(view);
    const uri = document.uri.toString();
    if (state.pane) {
      const match = vscode.window.visibleTextEditors.find(
        candidate =>
          candidate.document.uri.toString() === uri &&
          candidate.viewColumn === state.pane?.viewColumn
      );
      if (match) return match;
      state.pane = undefined;
    }
    return undefined;
  }

  /**
   * 记住源窗格并挂上两个监听：窗格被关掉、以及用户滚动窗格。
   */
  private rememberPane(view: V, editor: vscode.TextEditor): void {
    const state = this.state(view);
    state.pane = editor;
    const document = editor.document;
    this.host.updateWatch(document, view);
    const uri = document.uri.toString();
    const listener = vscode.window.onDidChangeVisibleTextEditors(() => {
      // `visibleTextEditors` is only populated while OUR group is visible. When
      // the rich tab is backgrounded it still contains the OTHER group's
      // editors, so the pane is found by URI + column and never by object
      // identity (VS Code hands out a new TextEditor when a pane is re-shown).
      const pane = vscode.window.visibleTextEditors.find(
        candidate =>
          candidate.document.uri.toString() === uri &&
          candidate.viewColumn === state.pane?.viewColumn
      );
      if (pane) {
        state.pane = pane;
        return;
      }
      // Gone from every group: the user closed it. Stop following until Ctrl+/.
      if (!this.forgetPane(view, document)) return;
      // The raw pane is gone and the rich view stays. If the user answered the
      // close prompt with "Don't Save", the shared buffer has already been
      // reverted - the host puts it back so the pane that is still open keeps
      // its content (and the save prompt returns on the last close). Closing
      // one pane never saves on its own.
      this.host.onPaneClosed(document, view);
    });
    state.paneListener?.dispose();
    state.paneListener = listener;

    /** Follow the pane the other way: user scrolls the raw text -> reveal in rich view. */
    const scrollListener = vscode.window.onDidChangeTextEditorVisibleRanges(event => {
      if (event.textEditor.document.uri.toString() !== uri) return;
      if (event.textEditor.viewColumn !== state.pane?.viewColumn) return;
      if (!view.ready) return;
      // We just moved this pane ourselves: everything it reports for the next
      // few frames is our own doing, not the user scrolling.
      if (this.isDriven(view)) return;
      const first = event.visibleRanges[0];
      if (!first) return;
      const line = first.start.line + 1;
      // The pane has not moved since we last agreed on a line.
      if (state.line === line) return;
      this.onPaneScrolled(document, view, line);
    });
    // Both listeners die with the pane; the visible-editors one disposes itself
    // on close, this one is tied to the view's lifetime in `onDidDispose`.
    state.scrollListener?.dispose();
    state.scrollListener = scrollListener;
  }

  /** Are we the ones moving the source pane right now? */
  private isDriven(view: V): boolean {
    const state = this.state(view);
    return state.drivingAt !== undefined && Date.now() - state.drivingAt < PANE_DRIVE_WINDOW_MS;
  }

  /** 源窗格被用户滚动了：把行号转给渲染层。 */
  private onPaneScrolled(document: vscode.TextDocument, view: V, fileLine: number): void {
    const state = this.state(view);
    state.line = fileLine;
    this.host.post(view, { type: 'reveal.line', line: fileLine });
    this.host.onViewportLine(document, fileLine);
  }

  /** Move the source pane to `line` (1-based), keeping it at the top. */
  private revealInPane(view: V, line: number, force = false): void {
    const state = this.state(view);
    const pane = state.pane;
    if (!pane) return;
    if (!view.ready) return;
    if (!force && this.alreadyOn(view, line)) return;
    const target = Math.max(0, Math.min(pane.document.lineCount - 1, line - 1));
    // Refreshed on EVERY reveal, so one window covers a whole scroll gesture
    // instead of one reveal: the echo of the last frame lands well inside it.
    state.drivingAt = Date.now();
    state.onLine = line;
    try {
      pane.revealRange(
        new vscode.Range(target, 0, target, 0),
        vscode.TextEditorRevealType.AtTop
      );
    } catch {
      // A stale editor object (the tab was replaced under us) throws.
    }
  }

  /** Skip re-revealing when the pane is already on this exact line. */
  private alreadyOn(view: V, line: number): boolean {
    const state = this.state(view);
    if (state.onLine !== line) return false;
    return state.drivingAt !== undefined && Date.now() - state.drivingAt <= PANE_DRIVE_WINDOW_MS;
  }
}
