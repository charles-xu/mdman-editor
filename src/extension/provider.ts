/** CustomTextEditorProvider: the TextDocument is authoritative, webview proposes, edits go through WorkspaceEdit. */
import * as vscode from 'vscode';
import * as path from 'node:path';
import { EditCoordinator, QueuedTask } from './sync/coordinator';
import { BlankLineMode, shouldSuppressWriteback, stripExtraBlankLines } from './sync/astEquivalent';
import { stitchPreservingUneditedBlocks } from './sync/blockStitch';
import { detectInlineHtmlLoss, summarizeLoss } from './sync/lossGuard';
import { computeMinimalTextReplacement } from './sync/minimalEdit';
import { renderWebviewHtml } from './html';
import { openWithOs } from './openExternal';
import { findHeadingByFragment } from './anchors';
import { SourcePaneSync } from './sourcePane';
import { defaultImageName, saveImage } from './assets';
import { loadReviewState, reviewFile } from './reviewStore';
import { handleReviewAction, isReviewActionMessage } from './reviewHost';
import type {
  Diagnostics,
  EditMessage,
  EditorOptions,
  ExportDialogMessage,
  HostRequestMessage,
  HostToWebview,
  SelfTestCase,
  StatsMessage,
  WebviewToHost,
} from '../shared/protocol';

type KeyResult = { label: string; after: string; selected: string; prevented: boolean[]; missing: string[]; present: string[] };
import { isEditMessage, PROTOCOL_VERSION } from '../shared/protocol';

export interface MermaidSelfTestReport {
  results: Array<{ source: string; ok: boolean; svgLength: number; error?: string }>;
  nodeView?: { inserted: boolean; previews: number; svgs: number; errors: number; text: string; log?: string; docText?: string };
}

interface ViewState {
  panel: vscode.WebviewPanel;
  /** The TextDocument this view renders. */
  document: vscode.TextDocument;
  generation: string;
  ready: boolean;
  documentVersion: number;
  errors: string[];
  suppressed: number;
  rewrittenBlocks: number;
  /** 待宿主回应的请求（save.flush / 三类自测），按 requestId 定位。 */
  pending: Map<string, (value: unknown) => void>;
  /** Last text this view proposed for write-back, used as an echo guard. */
  lastProposed?: string;
  /** Last text the host pushed via sync/init; avoids rebuilding on tab switch. */
  lastSynced?: string;
  echoSkips: number;
  /** Whether the renderer is currently asked to report its viewport line. */
  watching?: boolean;
  /** File bytes last handed to the renderer as the block -> line map basis. */
  lastBasis?: string;
}

const docKey = (uri: vscode.Uri): string => uri.toString();

/** lastAppliedSource sentinel: write came from restoring a closed pane's buffer. */
const RESTORE_ECHO_SOURCE = 'restore-revert-buffer';

/** 窗格关闭后这段时间内的回滚到磁盘视为关闭提示的「不保存」。 */
const PANE_CLOSE_REVERT_WINDOW_MS = 2000;

/** Explicit non-goal: remote (SSH/WSL/Codespaces) and virtual workspaces. */
export const SUPPORTED_SCHEMES = new Set(['file', 'untitled']);

function refusalHtml(message: string): string {
  const safe = message.replace(
    /[&<>"]/g,
    char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char
  );
  return `<!doctype html><html><body style="font-family:var(--vscode-font-family);padding:2rem;line-height:1.7">${safe}</body></html>`;
}

/** Line-ending-insensitive equality; the renderer always proposes LF text. */
function sameText(a: string | undefined, b: string): boolean {
  if (a === undefined) return false;
  if (a === b) return true;
  if (!a.includes('\r') && !b.includes('\r')) return false;
  return a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');
}

/** Refuse to render a document and offer opening it in the text editor. */
function refuseInTextEditor(panel: vscode.WebviewPanel, uri: vscode.Uri, message: string): void {
  panel.webview.html = refusalHtml(message);
  void vscode.window.showWarningMessage(message, '在文本编辑器中打开').then(choice => {
    if (choice === '在文本编辑器中打开') {
      void vscode.commands.executeCommand('vscode.openWith', uri, 'default');
    }
  });
}

export function createId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
}

/** Hooks for what the host does with the renderer's reported viewport line. */
export interface ViewportHooks {
  /** Something outside the provider also follows the viewport (the outline). */
  additionalFollower?: () => boolean;
  /** The viewport moved to `fileLine` (1-based) in `document`. */
  onViewportLine?: (document: vscode.TextDocument, fileLine: number) => void;
  /** 渲染层按文档切换了标题自动编号，或恢复了上次的覆盖值。 */
  onHeadingNumbering?: (document: vscode.TextDocument, enabled: boolean) => void;
  /** 渲染层上报字数统计（全文与选中范围的字数/字符数）。 */
  onStats?: (document: vscode.TextDocument, stats: StatsMessage) => void;
  /** Review threads changed; refresh the sidebar. */
}

export class MarkdownLiveEditorProvider implements vscode.CustomTextEditorProvider {
  static readonly viewType = 'mdman.editor';

  private readonly views = new Map<string, Set<ViewState>>();
  private readonly coordinators = new Map<string, EditCoordinator>();
  /** 源码窗格的跟随同步（见 sourcePane.ts）。 */
  private readonly sourcePanes: SourcePaneSync<ViewState>;
  /** Content we just wrote into the document from a webview edit. */
  private readonly lastApplied = new Map<string, string>();
  /** Which view produced `lastApplied`, so it is not re-fed its own echo. */
  private readonly lastAppliedSource = new Map<string, string>();
  /** Newest bytes the renderer is known to hold, for restoring a reverted buffer. */
  private readonly lastGoodText = new Map<string, string>();
  /** 最近关闭过窗格的文档：关闭提示选「不保存」造成的回滚只在这个短窗口内还原。 */
  private readonly paneClosedAt = new Map<string, number>();
  /** 由 `Ctrl+/` 主动关闭源码窗格的文档：回滚还原保持静默，不弹「不保存被撤销」提示。 */
  private readonly silentPaneCloseAt = new Map<string, number>();
  /** 正在还原回滚缓冲区的文档：并发触发时只应用一次 WorkspaceEdit。 */
  private readonly restoring = new Set<string>();
  /** Panels refused because their scheme is unsupported. */
  private readonly unsupported = new Map<string, vscode.WebviewPanel>();
  /** Sidecars already warned about, so one corrupt file is reported once per session. */
  private readonly warnedSidecars = new Set<string>();
  /** Set by registerDocxCommands: drives the in-webview export dialog. */
  private exportDialog?: (
    document: vscode.TextDocument,
    post: (message: HostToWebview) => void,
    message: ExportDialogMessage
  ) => Promise<void> | void;

  /** Push sidecar review threads to every ready view of this document. */
  postReviewSync(uri: vscode.Uri): void {
    const set = this.views.get(docKey(uri));
    if (!set) return;
    const document = [...set][0]?.document;
    if (!document) return;
    const file = reviewFile(uri.fsPath);
    const state = loadReviewState(file);
    if (state.error && !this.warnedSidecars.has(file)) {
      this.warnedSidecars.add(file);
      void vscode.window.showWarningMessage(`MDMan: ${state.error}`);
    }
    for (const view of set) {
      if (view.ready) this.post(view, { type: 'review.sync', threads: state.threads });
    }
  }


  revealReview(uri: vscode.Uri, id: string): boolean {
    const set = this.views.get(docKey(uri));
    if (!set) return false;
    let delivered = false;
    for (const view of set) {
      if (view.ready) {
        this.post(view, { type: 'review.reveal', id });
        delivered = true;
      }
    }
    return delivered;
  }

  setExportDialogHandler(
    handler: (
      document: vscode.TextDocument,
      post: (message: HostToWebview) => void,
      message: ExportDialogMessage
    ) => Promise<void> | void
  ): void {
    this.exportDialog = handler;
  }

  /** Push a message to this document's ready rich view; false when none exists. */
  postToLiveView(uri: vscode.Uri, message: HostToWebview): boolean {
    const set = this.views.get(docKey(uri));
    if (!set) return false;
    for (const view of set) {
      if (view.ready) {
        this.post(view, message);
        return true;
      }
    }
    return false;
  }
  /** Is there a ready rich view for this document right now? */
  hasLiveView(uri: vscode.Uri): boolean {
    const set = this.views.get(docKey(uri));
    return Boolean(set && [...set].some(view => view.ready));
  }

  /** Open `uri` in the live editor and wait until a view can host the dialog. */
  async ensureLiveView(uri: vscode.Uri, timeoutMs = 8000): Promise<boolean> {
    if (this.hasLiveView(uri)) return true;
    try {
      await vscode.commands.executeCommand('vscode.openWith', uri, MarkdownLiveEditorProvider.viewType);
    } catch {
      return false;
    }
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.hasLiveView(uri)) return true;
      await new Promise(resolve => setTimeout(resolve, 120));
    }
    return false;
  }

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly logger?: vscode.OutputChannel,
    private readonly hooks: ViewportHooks = {}
  ) {
    this.sourcePanes = new SourcePaneSync<ViewState>({
      post: (view, message) => this.post(view, message),
      onViewportLine: (document, fileLine) => this.hooks.onViewportLine?.(document, fileLine),
      updateWatch: (document, view) => this.updateViewportWatch(document, view),
      onPaneClosed: (document, _view, reason) => {
        const key = docKey(document.uri);
        this.paneClosedAt.set(key, Date.now());
        if (reason === 'toggle') this.silentPaneCloseAt.set(key, Date.now());
        void this.restoreRevertedBuffer(document);
      },
    });
    context.subscriptions.push(
      vscode.window.tabGroups.onDidChangeTabs(event => {
        for (const tab of event?.closed ?? []) {
          const uri = (tab.input as { uri?: vscode.Uri } | undefined)?.uri;
          if (!uri) continue;
          const key = docKey(uri);
          if (this.views.has(key)) this.paneClosedAt.set(key, Date.now());
        }
      }),
      vscode.workspace.onDidCloseTextDocument(document => {
        const key = docKey(document.uri);
        this.lastGoodText.delete(key);
        this.paneClosedAt.delete(key);
        this.silentPaneCloseAt.delete(key);
        this.restoring.delete(key);
      }),
      vscode.workspace.onDidChangeTextDocument(event => this.onDocumentChanged(event)),
      vscode.workspace.onDidSaveTextDocument(document => this.onDocumentSaved(document)),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (!event.affectsConfiguration('mdman')) return;
        for (const [key, set] of this.views.entries()) {
          const document = vscode.workspace.textDocuments.find(doc => docKey(doc.uri) === key);
          for (const view of set) {
            if (view.ready && document) {
              this.post(view, {
                type: 'options',
                options: this.options(),
                resourceBase: this.resourceBase(view.panel.webview, document),
              });
            }
          }
        }
      })
    );
  }

  resolveCustomTextEditor(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    _token: vscode.CancellationToken
  ): void {
    const key = docKey(document.uri);

    // The selector is broad (`*`) because VS Code's customEditor selectors only
    // understand filenamePattern - there is no way to match on languageId. So
    // the language check happens here: a file the user has marked as Markdown
    // opens regardless of extension, and anything else is refused with a reason
    // instead of half-rendering.
    const allowedLanguages = vscode.workspace
      .getConfiguration('mdman')
      .get<string[]>('markdownLanguages', ['markdown']);
    if (!allowedLanguages.includes(document.languageId)) {
      const message =
        `MDMan: “${path.basename(document.uri.fsPath)}” 的语言模式是 ${document.languageId}，不是 Markdown。` +
        ` 若确实想用它编辑这类文件，把 ${document.languageId} 加进设置 mdman.markdownLanguages。`;
      refuseInTextEditor(panel, document.uri, message);
      return;
    }

    // Remote and virtual workspaces are an explicit non-goal. The selector
    // already hides this editor for those schemes, but "Open With…" can still be
    // forced, and a half-working editor is worse than a refusal: images, exports
    // and raw-HTML round-tripping all assume a real local file.
    if (!SUPPORTED_SCHEMES.has(document.uri.scheme)) {
      const message =
        `MDMan 不支持 ${document.uri.scheme}: 文档（仅支持本地文件）。` +
        '远程 / 虚拟工作区是明确的不支持项：图片落盘、导出与 HTML 块都依赖真实文件系统。';
      this.unsupported.set(key, panel);
      panel.onDidDispose(() => this.unsupported.delete(key));
      refuseInTextEditor(panel, document.uri, message);
      return;
    }
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, 'dist'),
        vscode.Uri.joinPath(this.context.extensionUri, 'media'),
        vscode.Uri.joinPath(this.context.extensionUri, 'resources'),
        // Image display needs the document's own directory and the workspace root.
        vscode.Uri.joinPath(document.uri, '..'),
        ...(vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri),
      ],
    };
    const allowRemoteImages = vscode.workspace
      .getConfiguration('mdman')
      .get<boolean>('image.allowRemote', false);
    panel.webview.html = renderWebviewHtml(panel.webview, this.context.extensionUri, allowRemoteImages);

    const view: ViewState = {
      panel,
      document,
      generation: createId('view'),
      ready: false,
      documentVersion: document.version,
      errors: [],
      suppressed: 0,
      rewrittenBlocks: 0,
      echoSkips: 0,
      pending: new Map(),
    };
    if (!this.views.has(key)) this.views.set(key, new Set());
    this.views.get(key)!.add(view);

    const coordinator = this.coordinatorFor(key);

    panel.webview.onDidReceiveMessage(async (message: WebviewToHost) => {
      if (message.type === 'ready') {
        view.ready = true;
        const initialText = document.getText();
        view.lastSynced = initialText;
        view.lastBasis = initialText;
        this.rememberGoodText(view, initialText);
        this.post(view, {
          type: 'init',
          protocolVersion: PROTOCOL_VERSION,
          content: initialText,
          documentVersion: document.version,
          viewGeneration: view.generation,
          options: this.options(),
          resourceBase: this.resourceBase(panel.webview, document),
          loss: this.lossReport(document, initialText),
        });
        // A source pane can outlive this webview (tab switch destroys and
        // rebuilds the renderer). Re-arm the viewport reporting for the new
        // renderer, or it would stay silent until the next Ctrl+/.
        this.updateViewportWatch(document, view);
        this.postReviewSync(document.uri);
        return;
      }
      if (message.type === 'save.request') {
        // The renderer owns Ctrl+S: flush first, then let VS Code save normally,
        // so the dirty indicator and any format-on-save stay native.
        await coordinator.flush();
        await vscode.commands.executeCommand('workbench.action.files.save');
        return;
      }
      if (message.type === 'save.flushed') {
        this.settle(view, message.requestId, undefined);
        return;
      }
      if (isEditMessage(message)) {
        await this.acceptEdit(document, view, coordinator, message);
        return;
      }
      if (message.type === 'image.paste') {
        await this.handleImagePaste(document, view, message.requestId, message.name, message.dataBase64);
        return;
      }
      if (isReviewActionMessage(message)) {
        await handleReviewAction(
          document,
          message,
          uri => this.postReviewSync(uri),
          line => this.logger?.appendLine(line)
        );
        return;
      }
      if (message.type === 'link.open') {
        await this.openLink(document, message.href);
        return;
      }
      if (message.type === 'source.open') {
        await this.sourcePanes.open(document, message.line, view);
        return;
      }
      if (message.type === 'viewport.line') {
        this.sourcePanes.onViewportLine(document, view, message.line);
        return;
      }
      if (message.type === 'headingNumbering.set') {
        this.hooks.onHeadingNumbering?.(document, message.enabled);
        return;
      }
      if (message.type === 'shortcuts.set') {
        await vscode.workspace
          .getConfiguration('mdman')
          .update('shortcuts', message.shortcuts, vscode.ConfigurationTarget.Global);
        return;
      }
      if (message.type === 'stats') {
        this.hooks.onStats?.(document, message);
        return;
      }
      if (message.type === 'log') {
        const line = `[${message.level}] ${message.message}`.slice(0, 500);
        view.errors.push(line);
        if (view.errors.length > 20) view.errors.shift();
        // 落进「输出」面板：错误只在 toast 里一闪而过，用户关掉就没了。
        this.logger?.appendLine(line);
        if (message.level === 'error') {
          // 引导用户去「输出 ⇄ MDMan」看完整错误，方便反馈。
          const showLog = '查看错误日志';
          void vscode.window.showErrorMessage(`MDMan: ${message.message}`, showLog).then(choice => {
            if (choice === showLog) this.logger?.show(true);
          });
        }
        return;
      }
      /** Route renderer-initiated host actions (link/image dialogs, exports, source toggle). */
      if (message.type === 'host.request') {
        await this.handleHostRequest(document, view, message);
        return;
      }
      if (message.type === 'lint.checkPaths') {
        const base = path.dirname(document.uri.fsPath);
        const missing: string[] = [];
        for (const rel of message.paths) {
          const target = path.resolve(base, rel);
          try {
            await vscode.workspace.fs.stat(vscode.Uri.file(target));
          } catch {
            missing.push(rel);
          }
        }
        this.post(view, { type: 'lint.paths', requestId: message.requestId, missing });
        return;
      }
      if (message.type === 'export.dialog') {
        await this.exportDialog?.(document, m => this.post(view, m), message);
        return;
      }
      if (message.type === 'selftest.keys.result') {
        this.settle(view, message.requestId, message.results);
        return;
      }
      if (message.type === 'selftest.mermaid.result') {
        this.settle(view, message.requestId, { results: message.results, nodeView: message.nodeView });
        return;
      }
      if (message.type === 'selftest.typing.result') {
        this.settle(view, message.requestId, message.results);
      }
    });
    /** Hidden webviews miss messages; re-sync content when the panel becomes visible. */
    panel.onDidChangeViewState(event => {
      if (!event.webviewPanel.visible || !view.ready) return;
      const text = document.getText();
      if (sameText(view.lastProposed, text) || sameText(view.lastSynced, text)) return;
      // Our own echo: `lastApplied` still matches the file, so the renderer is
      // what produced it and must not be rebuilt (that resets the caret).
      if (this.lastApplied.get(key) === text) return;
      // 关闭提示的回滚正在还原：磁盘旧文本不能先推给渲染层，否则渲染层被刷回旧内容。
      if (this.isRevertPending(document, key)) return;
      this.pushSync(view, text, document.version, 'external');
    });

    panel.onDidDispose(() => {
      this.sourcePanes.release(view);
      const set = this.views.get(key);
      set?.delete(view);
      if (set && set.size === 0) {
        this.views.delete(key);
        this.coordinators.delete(key);
        this.lastApplied.delete(key);
        this.lastAppliedSource.delete(key);
        // lastGoodText 留给「关闭一个窗格、另一个页签还在」的回滚还原；
        // 文档真正关闭时由 onDidCloseTextDocument 清理。
      }
      // The rich view and the raw source pane are two TABS onto ONE
      // TextDocument. VS Code's "save before closing?" is per tab and is
      // decided from `isDirty` BEFORE this handler runs, so it cannot be
      // suppressed from here - and it should not be: closing the LAST pane has
      // to keep asking. What must not happen is its worst answer wiping the
      // pane that stays open; that is handled where a revert becomes visible,
      // in `onDocumentChanged`. See `restoreRevertedBuffer`.
    });
  }

  // ------------------------------------------------------------------ edits

  private async acceptEdit(
    document: vscode.TextDocument,
    view: ViewState,
    coordinator: EditCoordinator,
    message: EditMessage
  ): Promise<void> {
    const key = docKey(document.uri);
    const mode: BlankLineMode = this.options().blankLines;

    const task: QueuedTask = {
      kind: message.editReason === 'save-policy' ? 'explicit' : 'typing',
      generation: message.viewGeneration,
      baseVersion: message.baseDocumentVersion,
      run: async () => {
        const current = document.getText();
        const raw = mode === 'normalize' ? stripExtraBlankLines(message.content) : message.content;
        view.lastProposed = message.content;
        // Preserve mode: rebuild the serialization on top of the current bytes so
        // an untouched block keeps its exact source, including its blank lines.
        const stitched = mode === 'normalize' ? null : stitchPreservingUneditedBlocks(current, raw);
        const incoming = stitched && !stitched.fellBack ? stitched.text : raw;
        if (stitched && !stitched.fellBack) view.rewrittenBlocks += stitched.changed.length;

        // 块级 stitch 已确认没有块改动时：内容相同就是原样（抑制），不同则只是空行布局
        // 变化（保留模式不抑制），不必再做整篇 markdown-it 渲染比较。
        const cleanStitch = stitched !== null && !stitched.fellBack && stitched.changed.length === 0;
        const suppress = cleanStitch ? incoming === current : shouldSuppressWriteback(incoming, current, mode);
        if (suppress) {
          // Cosmetic round-trip: keep the original bytes, and make sure the echo
          // guard does not later read the untouched file as an external change.
          this.lastApplied.set(key, current);
          this.lastAppliedSource.set(key, view.generation);
          view.suppressed += 1;
          view.documentVersion = document.version;
          this.pushBasis(view, current);
          this.post(view, {
            type: 'edit.ack',
            protocolVersion: PROTOCOL_VERSION,
            editId: message.editId,
            accepted: true,
            suppressed: true,
            documentVersion: document.version,
          });
          return true;
        }

        const applied = await this.writeThrough(document, incoming, current, view);
        if (applied) {
          view.documentVersion = document.version;
          view.rewrittenBlocks += stitched && !stitched.fellBack ? 0 : 1;
          // The echo guard was already written inside writeThrough, BEFORE
          // applyEdit. Re-reading the document here is only to keep the cached
          // bytes exact after a minimal-range replacement.
          this.lastApplied.set(key, document.getText());
          this.rememberGoodText(view, document.getText());
        }
        if (!applied) {
          this.lastApplied.delete(key);
          this.lastAppliedSource.delete(key);
        }
        // The originating view needs the file's new bytes for its block -> line
        // map. `pushSync` carries the same text but also REBUILDS the document,
        // which is the one thing this path must not do mid-typing - hence a
        // separate message. Sent before the ack so the map is already fresh when
        // the renderer's next scroll frame reports a line.
        if (applied) this.pushBasis(view, document.getText());
        for (const sibling of this.views.get(key) ?? []) {
          if (sibling.generation === view.generation) {
            this.post(sibling, {
              type: 'edit.ack',
              protocolVersion: PROTOCOL_VERSION,
              editId: message.editId,
              accepted: applied,
              suppressed: false,
              documentVersion: document.version,
            });
          } else if (applied && sibling.ready) {
            this.pushSync(sibling, document.getText(), document.version, 'replay');
          }
        }
        return applied;
      },
    };

    const ok = await coordinator.enqueue(task);
    if (!ok) {
      this.post(view, {
        type: 'edit.ack',
        protocolVersion: PROTOCOL_VERSION,
        editId: message.editId,
        accepted: false,
        suppressed: false,
        documentVersion: document.version,
      });
    }
  }

  private async writeThrough(
    document: vscode.TextDocument,
    incoming: string,
    current: string,
    view: ViewState
  ): Promise<boolean> {
    const key = docKey(document.uri);
    // Declare the echo BEFORE applying. `onDidChangeTextDocument` fires while
    // `applyEdit` is still running; a guard written after it returns cannot see
    // that event, so the originating view gets its own content pushed back,
    // `setContent` rebuilds the document, and every NodeView (mermaid, table,
    // image) is destroyed and recreated mid-edit. That single mistake explains
    // blank diagrams, jumping carets and typing that seems to be eaten.
    this.lastApplied.set(key, incoming);
    this.lastAppliedSource.set(key, view.generation);

    const threshold = this.options().minimalEditThreshold;
    const edit = new vscode.WorkspaceEdit();

    if (Math.max(current.length, incoming.length) >= threshold) {
      const replacement = computeMinimalTextReplacement(current, incoming);
      if (replacement) {
        edit.replace(
          document.uri,
          new vscode.Range(
            document.positionAt(replacement.startOffset),
            document.positionAt(replacement.endOffset)
          ),
          replacement.text
        );
      }
    } else {
      edit.replace(
        document.uri,
        new vscode.Range(document.positionAt(0), document.positionAt(current.length)),
        incoming
      );
    }

    if (edit.size === 0) return true;
    return vscode.workspace.applyEdit(edit);
  }
  // ------------------------------------------------------------ host events

  private onDocumentChanged(event: vscode.TextDocumentChangeEvent): void {
    const key = docKey(event.document.uri);
    const views = this.views.get(key) ?? new Set<ViewState>();
    // 富文本视图关掉后源码页签可能还在：最近刚关过窗格时仍要处理它的回滚还原。
    if (views.size === 0 && !this.hasRecentPaneClose(key)) return;
    // Pure dirty-state transitions (save / autosave) carry no content change.
    // A close-prompt revert can arrive either way; it is recognised by
    // `handleContentChange` comparing against the last GOOD text, so nothing
    // needs deciding here.
    if (event.contentChanges.length === 0) {
      if (!event.document.isDirty) void this.restoreRevertedBuffer(event.document);
      return;
    }

    void this.handleContentChange(event, views);
  }

  /** Route one content change: distinguish a close-prompt revert from a real external edit. */
  private async handleContentChange(
    event: vscode.TextDocumentChangeEvent,
    views: Set<ViewState>
  ): Promise<void> {
    /** 先判断是不是「关窗格选不保存」造成的回滚，再决定是否刷新基线。 */
    const key = docKey(event.document.uri);
    if (!event.document.isDirty && this.shouldRestoreAfterRevert(event.document, key)) {
      // restoreRevertedBuffer 返回 true 表示已识别为关闭提示回滚（含另一条事件正在还原）：
      // 此时绝不能刷新基线或把磁盘旧文本推给渲染层，否则编辑区会被刷回旧内容。
      const handled = await this.restoreRevertedBuffer(event.document);
      if (handled) return;
    }

    const text = event.document.getText();
    // Every content change on a document we show is the newest known state,
    // whoever made it (this pane, the raw pane, an agent).
    const applied = this.lastApplied.get(key);
    const echo = applied !== undefined && applied === text;
    this.lastGoodText.set(key, text);
    if (echo) {
      // Echo of our own write-through. Sibling views still need the content,
      // the originating one must not be rebuilt (that is what resets the caret).
      const source = this.lastAppliedSource.get(key);
      for (const view of views) {
        if (view.ready && view.generation !== source && !sameText(view.lastProposed, text)) {
          this.pushSync(view, text, event.document.version, 'external');
        } else if (sameText(view.lastProposed, text)) {
          view.echoSkips += 1;
        }
      }
      return;
    }

    this.lastApplied.delete(key);
    this.lastAppliedSource.delete(key);
    for (const view of views) {
      if (!view.ready) continue;
      // Per-view echo check, independent of event timing.
      if (view.lastProposed !== undefined && sameText(view.lastProposed, text)) {
        view.echoSkips += 1;
        continue;
      }
      this.pushSync(view, text, event.document.version, 'external');
    }
  }

  /** How many tabs show this document right now. */
  private paneCountFor(document: vscode.TextDocument): number {
    const uri = document.uri.toString();
    return vscode.window.tabGroups.all.reduce(
      (count, group) =>
        count +
        group.tabs.filter(tab => (tab.input as { uri?: vscode.Uri } | undefined)?.uri?.toString() === uri).length,
      0
    );
  }

  private hasRecentPaneClose(key: string): boolean {
    const at = this.paneClosedAt.get(key);
    return at !== undefined && Date.now() - at <= PANE_CLOSE_REVERT_WINDOW_MS;
  }

  private hasRecentSilentPaneClose(key: string): boolean {
    const at = this.silentPaneCloseAt.get(key);
    return at !== undefined && Date.now() - at <= PANE_CLOSE_REVERT_WINDOW_MS;
  }

  /** 是否把这次「缓冲区回到磁盘」当成关闭提示的「不保存」并还原。 */
  private shouldRestoreAfterRevert(document: vscode.TextDocument, key: string): boolean {
    const panes = this.paneCountFor(document);
    if (panes < 1) return false;
    return panes >= 2 || this.hasRecentPaneClose(key);
  }

  /** 回滚还原是否正在进行（或已识别为关闭提示回滚、等待还原）。 */
  private isRevertPending(document: vscode.TextDocument, key: string): boolean {
    if (this.restoring.has(key)) return true;
    if (document.isDirty) return false;
    if (!this.shouldRestoreAfterRevert(document, key)) return false;
    const known = this.lastGoodText.get(key);
    return known !== undefined && !sameText(known, document.getText());
  }

  /** Undo a "Don't Save" revert that took the buffer away from another pane. */
  private async restoreRevertedBuffer(document: vscode.TextDocument): Promise<boolean> {
    if (document.isClosed) return false;
    if (document.uri.scheme !== 'file') return false;
    const key = docKey(document.uri);
    if (!this.shouldRestoreAfterRevert(document, key)) return false;
    const known = this.lastGoodText.get(key);
    if (known === undefined) return false;
    const current = document.getText();
    if (sameText(known, current)) return false;
    // 已有一次还原在进行：告诉调用方「这是回滚，别推旧文本」，由进行中的那次完成还原。
    if (this.restoring.has(key)) return true;
    const onDisk = await this.diskText(document);
    if (onDisk === undefined || !sameText(onDisk, current)) return false;
    if (this.restoring.has(key)) return true;
    this.restoring.add(key);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      document.uri,
      new vscode.Range(document.positionAt(0), document.positionAt(current.length)),
      known
    );
    try {
      /** 先写 echo guard，再 applyEdit，避免还原被当成外部修改再次推送。 */
      this.lastApplied.set(key, known);
      this.lastAppliedSource.set(key, RESTORE_ECHO_SOURCE);
      await vscode.workspace.applyEdit(edit);
      const silent = this.hasRecentSilentPaneClose(key);
      this.paneClosedAt.delete(key);
      this.silentPaneCloseAt.delete(key);
      this.logger?.appendLine(
        '[close] 关闭一个窗格时共享缓冲区被回滚，已恢复另一个窗格的内容（仍未保存）'
      );
      if (!silent) {
        void vscode.window.showInformationMessage(
          'MDMan: 关闭窗格时的「不保存」被撤销——另一个窗格还在编辑这份文档，内容已恢复且仍未保存。'
        );
      }
      return true;
    } catch {
      // Nothing more to do; the remaining pane shows the reverted text and the
      // user's next save would write it. Say nothing rather than nag: the
      // reverted state is visible.
      return false;
    } finally {
      this.restoring.delete(key);
    }
  }

  /** The document's bytes on disk, or undefined when they cannot be read. */
  private async diskText(document: vscode.TextDocument): Promise<string | undefined> {
    try {
      const bytes = await vscode.workspace.fs.readFile(document.uri);
      return new TextDecoder().decode(bytes);
    } catch {
      return undefined;
    }
  }

  private async onDocumentSaved(document: vscode.TextDocument): Promise<void> {
    const key = docKey(document.uri);
    // A save is the new baseline: if the buffer is reverted later, coming back
    // to this text is the correct restore.
    this.lastGoodText.set(key, document.getText());
    const coordinator = this.coordinators.get(key);
    if (!coordinator) return;
    await coordinator.flush();
    for (const view of this.views.get(key) ?? []) {
      if (view.ready) {
        this.post(view, {
          type: 'options',
          options: this.options(),
          resourceBase: this.resourceBase(view.panel.webview, document),
        });
      }
    }
  }

  // --------------------------------------------------------------- messages

  private async handleImagePaste(
    document: vscode.TextDocument,
    view: ViewState,
    requestId: string,
    name: string,
    dataBase64: string
  ): Promise<void> {
    try {
      // The renderer is the only source of these bytes, but an unbounded
      // base64 string would be decoded into memory before anything checks it.
      // 32 MB of base64 (~24 MB of image) is far above any real screenshot.
      const MAX_BASE64 = 32 * 1024 * 1024;
      if (typeof dataBase64 !== 'string' || dataBase64.length > MAX_BASE64) {
        throw new Error('图片过大或数据无效');
      }
      const bytes = Uint8Array.from(Buffer.from(dataBase64, 'base64'));
      const saved = await saveImage(
        document.uri,
        bytes,
        name || defaultImageName('image/png'),
        this.options().imageFolder
      );
      this.post(view, {
        type: 'image.saved',
        requestId,
        path: saved.path,
        previewUri: view.panel.webview.asWebviewUri(saved.uri).toString(true),
      });
    } catch (error) {
      this.post(view, {
        type: 'image.saved',
        requestId,
        path: null,
        previewUri: null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async openLink(document: vscode.TextDocument, href: string): Promise<void> {
    // http(s)/mailto 交给系统浏览器，这是 openExternal 的正确用法。
    // `file:` 不走它——VS Code 主进程里 shell.openExternal 是 detach 的
    // （调用方拿不到失败，失败只以「An error occurred opening an external
    // program」模态框出现），而且传进去的是百分号编码 URI，Windows 上打不开。
    // 本地文件交给 `openWithOs`（rundll32 + 纯路径），形状依据见 openExternal.ts。
    if (/^(https?|mailto):/i.test(href)) {
      await vscode.env.openExternal(vscode.Uri.parse(href));
      return;
    }
    // A document can contain any URL scheme, and handing an unknown one to
    // `vscode.open` / the OS is how a link like `ms-msdt:` or a custom protocol
    // handler becomes code execution. Only http(s), mailto and local files are
    // links this editor understands; anything else is left to the user.
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^file:/i.test(href)) {
      void vscode.window.showWarningMessage(
        `MDMan: 不打开该协议链接（${href.slice(0, 40)}${href.length > 40 ? '…' : ''}）`
      );
      return;
    }
    const hash = href.indexOf('#');
    const fragment = hash >= 0 ? href.slice(hash + 1) : '';
    const pathPart = (hash >= 0 ? href.slice(0, hash) : href).split('?')[0];
    if (!pathPart && fragment) {
      this.revealAnchor(document, fragment);
      return;
    }
    const target = vscode.Uri.joinPath(document.uri, '..', pathPart);
    if (/^file:/i.test(href)) {
      await openWithOs(target.fsPath);
      return;
    }
    if (fragment && /\.(?:md|mdtxt|markdown)$/i.test(target.fsPath)) {
      try {
        const targetDocument = await vscode.workspace.openTextDocument(target);
        if (!this.hasLiveView(target)) {
          await vscode.commands.executeCommand('vscode.openWith', target, MarkdownLiveEditorProvider.viewType);
        }
        await this.ensureLiveView(target);
        this.revealAnchor(targetDocument, fragment);
      } catch {
        void vscode.window.showWarningMessage(`MDMan: cannot open ${href}`);
      }
      return;
    }
    try {
      await vscode.commands.executeCommand('vscode.open', target);
    } catch {
      void vscode.window.showWarningMessage(`MDMan: cannot open ${href}`);
    }
  }

  private revealAnchor(document: vscode.TextDocument, fragment: string): boolean {
    const heading = findHeadingByFragment(document.getText(), fragment);
    if (!heading) {
      void vscode.window.showWarningMessage(`MDMan: 找不到锚点 #${fragment}`);
      return false;
    }
    return this.revealHeading(document.uri, heading);
  }

  /** Inline HTML the rich view cannot keep. Computed host-side so the webview stays dependency-light. */
  private lossReport(document: vscode.TextDocument, text = document.getText()) {
    const report = detectInlineHtmlLoss(text);
    return { ...report, summary: summarizeLoss(report) };
  }

  /** Things only the host can do, requested by an editor shortcut. */
  private async handleHostRequest(
    document: vscode.TextDocument,
    view: ViewState,
    message: HostRequestMessage
  ): Promise<void> {
    switch (message.request) {
      case 'insertImage': {
        const picked = await vscode.window.showOpenDialog({
          canSelectFiles: true,
          canSelectFolders: false,
          canSelectMany: false,
          openLabel: '插入图片',
          filters: { 图片: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'] },
        });
        if (!picked || picked.length === 0) return;
        try {
          const bytes = await vscode.workspace.fs.readFile(picked[0]);
          const name = picked[0].path.split(/[\\/]/).pop() ?? 'image';
          const saved = await saveImage(document.uri, bytes, name, this.options().imageFolder);
          this.post(view, {
            type: 'image.saved',
            requestId: 'dialog',
            path: saved.path,
            previewUri: view.panel.webview.asWebviewUri(saved.uri).toString(true),
          });
        } catch (error) {
          void vscode.window.showErrorMessage(
            `MDMan: 无法插入图片 (${error instanceof Error ? error.message : String(error)})`
          );
        }
        return;
      }
      case 'toggleSourceMode':
        await this.sourcePanes.toggle(document, message.line ?? this.sourcePanes.lineOf(view), view);
        return;
      case 'toggleSidebar':
        await vscode.commands.executeCommand('workbench.action.toggleSidebarVisibility');
        return;
      case 'docx.exportDialog':
        await vscode.commands.executeCommand('mdman.docx.export', document.uri);
        return;
      case 'docx.exportAgain':
        await vscode.commands.executeCommand('mdman.docx.exportAgain', document.uri);
        return;
      case 'export.html':
        await vscode.commands.executeCommand('mdman.export.html', document.uri);
        return;
      case 'export.epub':
        await vscode.commands.executeCommand('mdman.export.epub', document.uri);
        return;
      case 'export.pdf':
        await vscode.commands.executeCommand('mdman.export.pdf', document.uri);
        return;
      case 'exportCsv': {
        const csv = message.csv ?? '';
        if (!csv) return;
        const base = document.uri.path.split('/').pop()?.replace(/\.[^.]+$/, '') || 'table';
        const target = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.joinPath(document.uri, '..', `${base}.csv`),
          filters: { CSV: ['csv'] },
          saveLabel: '导出 CSV',
        });
        if (!target) return;
        try {
          await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(csv + '\n'));
        } catch (error) {
          void vscode.window.showErrorMessage(
            `MDMan: 无法导出 CSV (${error instanceof Error ? error.message : String(error)})`
          );
        }
        return;
      }
      case 'diagnostics':
        await vscode.commands.executeCommand('mdman.diagnostics');
        return;
      default:
        return;
    }
  }

  /** Tell the renderer whether anything is following its viewport. */
  private updateViewportWatch(document: vscode.TextDocument, view: ViewState): void {
    if (!view.ready) return;
    const watch = this.sourcePanes.isOpen(view) || (this.hooks.additionalFollower?.() ?? false);
    if (view.watching === watch) return;
    view.watching = watch;
    // BASIS FIRST. Turning the watch on makes the renderer report immediately,
    // and a report computed against the old basis would be a wrong line at the
    // exact moment the user asked for alignment.
    if (watch) this.pushBasis(view, document.getText());
    this.post(view, { type: 'viewport.watch', watch });
  }

  /** Re-evaluate the watch flag for every live view. */
  refreshViewportWatch(): void {
    for (const [key, set] of this.views) {
      const document = vscode.workspace.textDocuments.find(doc => docKey(doc.uri) === key);
      if (!document) continue;
      for (const view of set) this.updateViewportWatch(document, view);
    }
  }

  /** Command-palette entry: open the raw source beside the rich view. */
  async openSourceFor(uri: vscode.Uri): Promise<boolean> {
    const document = vscode.workspace.textDocuments.find(
      candidate => candidate.uri.toString() === uri.toString()
    );
    const views = this.views.get(docKey(uri));
    const view = views ? [...views].find(candidate => candidate.ready) : undefined;
    if (!document || !view) return false;
    await this.sourcePanes.open(document, this.sourcePanes.lineOf(view), view);
    return true;
  }

  /** Drain queued write-backs for a document before export reads the file. */
  async flush(uri: vscode.Uri): Promise<void> {
    // Renderer-side work comes FIRST. `coordinator.flush()` waits for edits
    // that were already SENT; a debounce timer still ticking inside the webview
    // has not sent anything yet, so draining the queue alone would hand the
    // caller a document that is about to change. This is the "one document, two
    // panes" contract: before the host saves on behalf of either pane (close of
    // one, export, VS Code's save), both halves must be quiet.
    await this.askRendererFlush(uri);
    const coordinator = this.coordinators.get(docKey(uri));
    if (coordinator) await coordinator.flush();
  }

  /** Ask every visible ready view to flush queued edits, bounded by a timeout. */
  private askRendererFlush(uri: vscode.Uri): Promise<void> {
    // Only VISIBLE views: a hidden webview cannot receive messages, so waiting
    // on one would just burn the timeout. Nothing is lost by skipping it - a
    // view that became hidden flushed its own keystrokes on `blur` /
    // `visibilitychange` (see main.ts), so it holds nothing unsent.
    const views = [...(this.views.get(docKey(uri)) ?? [])].filter(
      view => view.ready && view.panel.visible
    );
    if (views.length === 0) return Promise.resolve();
    return Promise.all(
      views.map(view =>
        // Bounded: a wedged renderer must not deadlock a save. One second is
        // several times the debounce, so a healthy webview always wins.
        this.request(view, 'flush', requestId => ({ type: 'save.flush', requestId }), 1000, () => undefined)
      )
    ).then(() => undefined);
  }

  /** Resolve the pending request for `requestId`; late answers are ignored. */
  private settle(view: ViewState, requestId: string, value: unknown): void {
    const done = view.pending.get(requestId);
    if (!done) return;
    view.pending.delete(requestId);
    done(value);
  }

  /** Post a request to one view; resolve with its answer or fallback on timeout. */
  private request<T>(
    view: ViewState,
    prefix: string,
    message: (requestId: string) => HostToWebview,
    timeoutMs: number,
    fallback: () => T
  ): Promise<T> {
    const requestId = createId(prefix);
    return new Promise<T>(resolve => {
      const timer = setTimeout(() => {
        view.pending.delete(requestId);
        resolve(fallback());
      }, timeoutMs);
      view.pending.set(requestId, value => {
        clearTimeout(timer);
        resolve(value as T);
      });
      this.post(view, message(requestId));
    });
  }

  /** Fire real keydown events in the live webview and report the outcome. */
  async runKeysSelfTest(
    uri: vscode.Uri,
    cases: SelfTestCase[]
  ): Promise<KeyResult[]> {
    return this.runSelfTest<KeyResult[]>(
      uri,
      'selftest-keys',
      requestId => ({ type: 'selftest.keys', requestId, cases }),
      25000,
      () => []
    );
  }

  /** Render diagrams in the real webview and report whether mermaid works there. */
  async runMermaidSelfTest(uri: vscode.Uri, sources: string[]): Promise<MermaidSelfTestReport> {
    return this.runSelfTest<MermaidSelfTestReport>(
      uri,
      'selftest-mermaid',
      requestId => ({ type: 'selftest.mermaid', requestId, sources }),
      25000,
      () => ({ results: [] })
    );
  }

  /** Drive the renderer's typing self-test and wait for it. */
  async runTypingSelfTest(uri: vscode.Uri, sequences: string[]): Promise<unknown[]> {
    return this.runSelfTest<unknown[]>(
      uri,
      'selftest',
      requestId => ({ type: 'selftest.typing', requestId, sequences }),
      20000,
      () => []
    );
  }

  /** The one shape all three self-tests have: find a ready view and post the request. */
  private runSelfTest<T>(
    uri: vscode.Uri,
    prefix: string,
    message: (requestId: string) => HostToWebview,
    timeoutMs: number,
    fallback: () => T
  ): Promise<T> {
    const views = this.views.get(docKey(uri));
    const view = views ? [...views][0] : undefined;
    if (!view || !view.ready) throw new Error('no ready MDMan view for this document');
    return this.request(view, prefix, message, timeoutMs, fallback);
  }

  /** Scroll an open rich view to a heading chosen in the outline tree. */
  /** Open the document health panel in an active rich view. */
  openLint(uri: vscode.Uri): boolean {
    const views = this.views.get(docKey(uri));
    if (!views || views.size === 0) return false;
    let delivered = false;
    for (const view of views) {
      if (!view.ready) continue;
      this.post(view, { type: 'lint.open' });
      delivered = true;
    }
    return delivered;
  }

  /** Scroll an open rich view to a source line (figure/table index).
   * `line` is the 0-based source line from the index; the renderer speaks
   * 1-based FILE lines, so convert here and ask for the jump highlight. */
  revealLine(uri: vscode.Uri, line: number): boolean {
    const views = this.views.get(docKey(uri));
    if (!views || views.size === 0) return false;
    let delivered = false;
    for (const view of views) {
      if (!view.ready) continue;
      this.post(view, { type: 'reveal.line', line: line + 1, highlight: true });
      delivered = true;
    }
    return delivered;
  }

  revealHeading(uri: vscode.Uri, heading: { text: string; level: number; line: number }): boolean {
    const views = this.views.get(docKey(uri));
    if (!views || views.size === 0) return false;
    let delivered = false;
    for (const view of views) {
      if (!view.ready) continue;
      this.post(view, {
        type: 'reveal.heading',
        text: heading.text,
        level: heading.level,
        line: heading.line,
      });
      delivered = true;
    }
    return delivered;
  }

  /** 请求某文档的视图执行拼写快捷修复（Ctrl+. 走命令广播）。 */
  quickFixSpelling(uri: vscode.Uri): boolean {
    return this.postToLiveView(uri, { type: 'quickFixSpelling' });
  }

  /** Directory that relative image sources resolve against, as a webview URI. */
  private resourceBase(webview: vscode.Webview, document: vscode.TextDocument): string {
    const dir = vscode.Uri.joinPath(document.uri, '..');
    return `${webview.asWebviewUri(dir).toString(true)}/`;
  }

  /** Test/diagnostic seam: what the renderer actually did. */
  diagnosticsFor(uri: vscode.Uri): Diagnostics | undefined {
    const views = this.views.get(docKey(uri));
    if (!views || views.size === 0) return undefined;
    const view = [...views][0];
    return {
      viewType: MarkdownLiveEditorProvider.viewType,
      ready: view.ready,
      documentVersion: view.documentVersion,
      htmlBytes: view.panel.webview.html.length,
      errors: view.errors.slice(),
      suppressed: view.suppressed,
      rewrittenBlocks: view.rewrittenBlocks,
      echoSkips: view.echoSkips,
    };
  }

  private post(view: ViewState, message: HostToWebview): void {
    void view.panel.webview.postMessage(message);
  }

  /** Push document text to one view and remember that we did. */
  private pushSync(
    view: ViewState,
    text: string,
    version: number,
    source: 'external' | 'replay'
  ): void {
    view.lastSynced = text;
    this.rememberGoodText(view, text);
    // This content reaches the renderer as `sync`, which rebuilds the document
    // AND the map basis from it - so it is the basis now, and a later
    // `pushBasis` of the same bytes would be a wasted whole-document message.
    view.lastBasis = text;
    this.post(view, { type: 'sync', content: text, documentVersion: version, source });
  }

  /** Remember the newest bytes the renderer is known to hold. */
  private rememberGoodText(view: ViewState, text: string): void {
    const key = docKey(view.document.uri);
    this.lastGoodText.set(key, text);
  }

  /** Hand the renderer the file's bytes for its block -> source-line map without rebuilding the document. */
  private pushBasis(view: ViewState, content: string): void {
    this.rememberGoodText(view, content);
    if (!view.ready || !view.watching) return;
    // The same text again is the common case (a suppressed write-back keeps the
    // bytes, and a burst often settles on content we already sent). Sending the
    // whole document per keystroke burst for nothing is exactly the kind of cost
    // this flag exists to avoid.
    if (view.lastBasis === content) return;
    view.lastBasis = content;
    this.post(view, { type: 'anchor.basis', content });
  }

  private coordinatorFor(key: string): EditCoordinator {
    let coordinator = this.coordinators.get(key);
    if (!coordinator) {
      coordinator = new EditCoordinator();
      this.coordinators.set(key, coordinator);
    }
    return coordinator;
  }

  private options(): EditorOptions & { minimalEditThreshold: number } {
    const cfg = vscode.workspace.getConfiguration('mdman');
    return {
      blankLines: cfg.get<EditorOptions['blankLines']>('blankLines', 'preserve'),
      imageFolder: cfg.get<string>('imageFolder', 'assets'),
      mermaidTheme: cfg.get<string>('mermaid.theme', 'redux-color'),
      mermaidLook: cfg.get<EditorOptions['mermaidLook']>('mermaid.look', 'neo'),
      fontFamily: cfg.get<string>('fontFamily', ''),
      fontSize: cfg.get<number>('fontSize', 0),
      lineHeight: cfg.get<number>('lineHeight', 0),
      paragraphSpacing: cfg.get<number>('paragraphSpacing', 0),
      headingNumbering: cfg.get<EditorOptions['headingNumbering']>('headingNumbering', 'off'),
      autoPair: cfg.get<boolean>('autoPair', true),
      shortcuts: cfg.get<Record<string, string>>('shortcuts', {}),
      spellWords: cfg.get<string[]>('spell.words', []),
      spellFlag: cfg.get<string[]>('spell.flag', []),
      minimalEditThreshold: cfg.get<number>('minimalEditThreshold', 32768),
    };
  }
}
