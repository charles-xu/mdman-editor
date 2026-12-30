/** CustomTextEditorProvider: the TextDocument is authoritative, webview proposes, edits go through WorkspaceEdit. */
import * as vscode from 'vscode';
import * as path from 'node:path';
import { EditCoordinator, QueuedTask } from './sync/coordinator';
import { BlankLineMode, shouldSuppressWriteback, stripExtraBlankLines } from './sync/astEquivalent';
import { stitchPreservingUneditedBlocks } from './sync/blockStitch';
import { computeMinimalTextReplacement } from './sync/minimalEdit';
import { renderWebviewHtml } from './html';
import { SourcePaneSync } from './sourcePane';
import { handleHostRequest as runHostRequest } from './hostRequests';
import { handleImagePaste as runImagePaste, openLink as runOpenLink } from './documentActions';
import { diskText as readDiskText, hasRecentClose, isRevertPending as isRevertPendingHelper, lossReport as buildLossReport, sameText, shouldRestoreAfterRevert as shouldRestoreRevert } from './providerHelpers';
import { handleDocumentChange, handleDocumentSaved } from './documentChange';
import { diagnosticsFromViews, openLintInViews, resourceBase, revealHeadingInViews, revealLineInViews } from './providerCommands';
import { askRendererFlush, runKeysSelfTest as runKeys, runMermaidSelfTest as runMermaid, runTypingSelfTest as runTyping, settleView } from './viewRequest';
import { flushDocument, openSourceFor as openSourceForDocument, refreshViewportWatch as refreshWatch, updateViewportWatch as updateWatch } from './providerNavigation';
import { loadReviewState, reviewFile } from './reviewStore';
import { handleReviewAction, isReviewActionMessage } from './reviewHost';
import type {
  Diagnostics,
  EditMessage,
  EditorOptions,
  ExportDialogMessage,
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

export interface ViewState {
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

/** Explicit non-goal: remote (SSH/WSL/Codespaces) and virtual workspaces. */
export const SUPPORTED_SCHEMES = new Set(['file', 'untitled']);

function refusalHtml(message: string): string {
  const safe = message.replace(
    /[&<>"]/g,
    char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char
  );
  return `<!doctype html><html><body style="font-family:var(--vscode-font-family);padding:2rem;line-height:1.7">${safe}</body></html>`;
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
                resourceBase: resourceBase(view.panel.webview, document),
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
          resourceBase: resourceBase(panel.webview, document),
          loss: buildLossReport(initialText),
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
        settleView(view, message.requestId, undefined);
        return;
      }
      if (isEditMessage(message)) {
        await this.acceptEdit(document, view, coordinator, message);
        return;
      }
      if (message.type === 'image.paste') {
        await runImagePaste({
          document,
          view,
          post: (target, payload) => this.post(target, payload),
          options: () => this.options(),
          webview: view.panel.webview,
        }, message.requestId, message.name, message.dataBase64);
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
        await runHostRequest({
          document,
          view,
          post: (target, payload) => this.post(target, payload),
          options: () => this.options(),
          sourcePanes: {
            toggle: (doc, line, target) => this.sourcePanes.toggle(doc, line, target),
            lineOf: target => this.sourcePanes.lineOf(target),
          },
          webview: view.panel.webview,
        }, message);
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
        settleView(view, message.requestId, message.results);
        return;
      }
      if (message.type === 'selftest.mermaid.result') {
        settleView(view, message.requestId, { results: message.results, nodeView: message.nodeView });
        return;
      }
      if (message.type === 'selftest.typing.result') {
        settleView(view, message.requestId, message.results);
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
      if (isRevertPendingHelper(document, key, {
        restoring: this.restoring,
        lastGoodText: this.lastGoodText,
        paneClosedAt: this.paneClosedAt,
      })) return;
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
    handleDocumentChange({
      getViews: key => this.views.get(key),
      hasRecentPaneClose: key => hasRecentClose(this.paneClosedAt, key),
      shouldRestoreAfterRevert: (document, key) => shouldRestoreRevert(document, key, this.paneClosedAt),
      restoreRevertedBuffer: document => this.restoreRevertedBuffer(document),
      getApplied: key => this.lastApplied.get(key),
      getAppliedSource: key => this.lastAppliedSource.get(key),
      setLastGoodText: (key, text) => { this.lastGoodText.set(key, text); },
      deleteApplied: key => { this.lastApplied.delete(key); this.lastAppliedSource.delete(key); },
      pushSync: (view, text, version, source) => this.pushSync(view, text, version, source),
    }, event);
  }

  /** Undo a "Don't Save" revert that took the buffer away from another pane. */
  private async restoreRevertedBuffer(document: vscode.TextDocument): Promise<boolean> {
    if (document.isClosed) return false;
    if (document.uri.scheme !== 'file') return false;
    const key = docKey(document.uri);
    if (!shouldRestoreRevert(document, key, this.paneClosedAt)) return false;
    const known = this.lastGoodText.get(key);
    if (known === undefined) return false;
    const current = document.getText();
    if (sameText(known, current)) return false;
    // 已有一次还原在进行：告诉调用方「这是回滚，别推旧文本」，由进行中的那次完成还原。
    if (this.restoring.has(key)) return true;
    const onDisk = await readDiskText(document);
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
      const silent = hasRecentClose(this.silentPaneCloseAt, key);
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

  private async onDocumentSaved(document: vscode.TextDocument): Promise<void> {
    await handleDocumentSaved({
      getViews: key => this.views.get(key),
      getCoordinator: key => this.coordinators.get(key),
      setLastGoodText: (key, text) => { this.lastGoodText.set(key, text); },
      options: () => this.options(),
      post: (view, message) => this.post(view, message),
      resourceBase: view => resourceBase(view.panel.webview, view.document),
    }, document);
  }

  // --------------------------------------------------------------- messages

  private async openLink(document: vscode.TextDocument, href: string): Promise<void> {
    await runOpenLink({
      document,
      hasLiveView: uri => this.hasLiveView(uri),
      ensureLiveView: uri => this.ensureLiveView(uri),
      revealHeading: (uri, heading) => this.revealHeading(uri, heading),
    }, href);
  }

  /** Tell the renderer whether anything is following its viewport. */
  private updateViewportWatch(document: vscode.TextDocument, view: ViewState): void {
    updateWatch(
      document,
      view,
      { isOpen: target => this.sourcePanes.isOpen(target) },
      this.hooks,
      (target, content) => this.pushBasis(target, content),
      (target, message) => this.post(target, message)
    );
  }

  /** Re-evaluate the watch flag for every live view. */
  refreshViewportWatch(): void {
    refreshWatch(
      this.views,
      { isOpen: target => this.sourcePanes.isOpen(target) },
      this.hooks,
      (target, content) => this.pushBasis(target, content),
      (target, message) => this.post(target, message)
    );
  }

  /** Command-palette entry: open the raw source beside the rich view. */
  async openSourceFor(uri: vscode.Uri): Promise<boolean> {
    const document = vscode.workspace.textDocuments.find(
      candidate => candidate.uri.toString() === uri.toString()
    );
    return openSourceForDocument(document, this.views.get(docKey(uri)), this.sourcePanes);
  }

  /** Drain queued write-backs for a document before export reads the file. */
  async flush(uri: vscode.Uri): Promise<void> {
    const key = docKey(uri);
    await flushDocument(
      () => this.askRendererFlush(uri),
      this.coordinators.get(key)
    );
  }

  /** Ask every visible ready view to flush queued edits, bounded by a timeout. */
  private askRendererFlush(uri: vscode.Uri): Promise<void> {
    return askRendererFlush(
      this.views.get(docKey(uri)),
      (view, message) => this.post(view, message),
      createId
    );
  }

  /** Fire real keydown events in the live webview and report the outcome. */
  async runKeysSelfTest(uri: vscode.Uri, cases: SelfTestCase[]): Promise<KeyResult[]> {
    return runKeys(this.views.get(docKey(uri)), cases, (view, payload) => this.post(view, payload), createId) as Promise<KeyResult[]>;
  }

  /** Render diagrams in the real webview and report whether mermaid works there. */
  async runMermaidSelfTest(uri: vscode.Uri, sources: string[]): Promise<MermaidSelfTestReport> {
    const results = await runMermaid(this.views.get(docKey(uri)), sources, (view, payload) => this.post(view, payload), createId);
    return { results };
  }

  /** Drive the renderer's typing self-test and wait for it. */
  async runTypingSelfTest(uri: vscode.Uri, sequences: string[]): Promise<unknown[]> {
    return runTyping(this.views.get(docKey(uri)), sequences, (view, payload) => this.post(view, payload), createId);
  }

  /** Open the document health panel in an active rich view. */
  openLint(uri: vscode.Uri): boolean {
    return openLintInViews(this.views.get(docKey(uri)), (view, message) => this.post(view, message));
  }

  /** Scroll an open rich view to a source line (figure/table index). */
  revealLine(uri: vscode.Uri, line: number): boolean {
    return revealLineInViews(this.views.get(docKey(uri)), (view, message) => this.post(view, message), line);
  }

  revealHeading(uri: vscode.Uri, heading: { text: string; level: number; line: number }): boolean {
    return revealHeadingInViews(this.views.get(docKey(uri)), (view, message) => this.post(view, message), heading);
  }

  /** 请求某文档的视图执行拼写快捷修复（Ctrl+. 走命令广播）。 */
  quickFixSpelling(uri: vscode.Uri): boolean {
    return this.postToLiveView(uri, { type: 'quickFixSpelling' });
  }

  /** Test/diagnostic seam: what the renderer actually did. */
  diagnosticsFor(uri: vscode.Uri): Diagnostics | undefined {
    return diagnosticsFromViews(this.views.get(docKey(uri)), MarkdownLiveEditorProvider.viewType);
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
