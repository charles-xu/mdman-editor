/**
 * CustomTextEditorProvider that owns the "do not rewrite what you did not edit"
 * contract.
 *
 * Authority split (the part most Typora-lookalikes get wrong):
 *   - the editable Markdown source is always the VS Code TextDocument;
 *   - the webview only PROPOSES serializations;
 *   - every mutation goes through `WorkspaceEdit`, so save / dirty / Git stay native.
 */
import * as vscode from 'vscode';
import * as path from 'node:path';
import { EditCoordinator, QueuedTask } from './sync/coordinator';
import { BlankLineMode, shouldSuppressWriteback, stripExtraBlankLines } from './sync/astEquivalent';
import { stitchPreservingUneditedBlocks } from './sync/blockStitch';
import { detectInlineHtmlLoss, summarizeLoss } from './sync/lossGuard';
import { computeMinimalTextReplacement } from './sync/minimalEdit';
import { renderWebviewHtml } from './html';
import { openWithOs } from './openExternal';
import { defaultImageName, saveImage } from './assets';
import type {
  Diagnostics,
  EditMessage,
  EditorOptions,
  ExportDialogMessage,
  HostRequestMessage,
  HostToWebview,
  SelfTestCase,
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
  /**
   * The TextDocument this view renders. Kept so a view can name its document
   * outside the message handler (e.g. when recording the bytes it holds).
   */
  document: vscode.TextDocument;
  generation: string;
  ready: boolean;
  documentVersion: number;
  errors: string[];
  suppressed: number;
  rewrittenBlocks: number;
  selfTest?: Array<{ input: string; blocks: string[]; markdown: string; error?: string }>;
  selfTestWaiters: Array<(results: unknown[]) => void>;
  /**
   * The exact text this view last proposed for write-back. Compared against the
   * document before any `sync` is sent to it: a document-level echo guard can
   * miss when VS Code fires the change event while the document is mid-update,
   * and that miss rebuilds the renderer under the caret.
   */
  lastProposed?: string;
  /**
   * The last text the host pushed to this view through `sync` / `init`. A
   * hidden, retained webview misses messages, so on becoming visible the panel
   * compares the document against this before re-sending anything; without it
   * every tab switch would rebuild the document (and reset the caret) for no
   * reason.
   */
  lastSynced?: string;
  echoSkips: number;
  keysSelfTest?: KeyResult[];
  keysWaiters: Array<(results: KeyResult[]) => void>;
  mermaidSelfTest?: {
    results: Array<{ source: string; ok: boolean; svgLength: number; error?: string }>;
    nodeView?: { inserted: boolean; previews: number; svgs: number; errors: number; text: string };
  };
  mermaidWaiters: Array<(results: unknown) => void>;
  /** The raw source editor this view opened beside itself, if still open. */
  sourcePane?: vscode.TextEditor;
  sourcePaneListener?: vscode.Disposable;
  /** Follows the raw pane's own scrolling (the other direction of the sync). */
  sourceScrollListener?: vscode.Disposable;
  /**
   * Last 1-based FILE line the renderer reported (its viewport top), after the
   * front-matter offset was added. Kept in file lines because that is what the
   * source pane and the outline both speak; converting at the message boundary
   * once is what keeps three panes from each doing their own arithmetic.
   */
  sourceLine?: number;
  /**
   * When we last moved the source pane ourselves.
   *
   * The two panes follow each other, so our own reveal comes back as a
   * visible-range event that looks EXACTLY like the user scrolling the pane -
   * there is no field on the event that says who caused it. Matching the reply
   * by line number looked precise and failed on the two cases that matter:
   *
   *   - VS Code scrolls smoothly, so one `revealRange` fires a burst of
   *     intermediate visible-range events before it settles, and only the last
   *     one names the line we asked for;
   *   - near the end of the document the pane CANNOT put the line at the top,
   *     so the honest reply names a different line entirely.
   *
   * Both were read as "the user scrolled the pane", and the host then pushed the
   * rich view back the other way. Two panes pushing each other is what the user
   * sees as the source pane stuttering.
   *
   * So: while we are the ones moving the pane, we are deaf to it. The timestamp
   * is refreshed on every reveal, so one window covers a whole scroll gesture.
   */
  paneDrivingAt?: number;
  /** The file line we last put the pane on, so we never re-reveal the same one. */
  paneOnLine?: number;
  /** Coalesces a burst of reveal requests into one (see `schedulePaneReveal`). */
  paneRevealTimer?: NodeJS.Timeout;
  panePendingLine?: number;
  /** Whether the renderer is currently asked to report its viewport line. */
  watching?: boolean;
  /**
   * Resolves a pending `save.flush` request. Keyed by requestId so a late
   * answer to a timed-out request cannot resolve a newer one.
   */
  flushWaiters: Map<string, () => void>;
  /**
   * The file bytes last handed to the renderer as its block -> line map basis.
   * Deduplicates: a suppressed write-back keeps the bytes, and a typing burst
   * often settles on text we already sent - re-sending the whole document for
   * nothing is the cost `watching` exists to avoid.
   */
  lastBasis?: string;
}

const docKey = (uri: vscode.Uri): string => uri.toString();

/**
 * `lastAppliedSource` 的哨兵值：这次写入来自「关闭窗格时还原缓冲区」，
 * 不属于任何视图。真实视图的 generation 形如 `gen-xxxxxxxx-xxxx`，不会与它相撞。
 */
const RESTORE_ECHO_SOURCE = 'restore-revert-buffer';

/**
 * How long after we move the source pane we keep ignoring its scroll events.
 *
 * Long enough to outlast VS Code's smooth-scroll animation and the burst of
 * intermediate events it fires, short enough that handing control back to the
 * user feels immediate - and a real scroll is a stream of events, so even
 * losing the first one to this window costs nothing.
 */
const PANE_DRIVE_WINDOW_MS = 300;

/**
 * Shortest gap between two reveals of the source pane.
 *
 * The renderer reports once per animation frame, so a fast scroll asks for ~60
 * reveals a second and VS Code repaints the pane for each one - it visibly
 * stutters behind. The pane only has to LOOK like it is following, and the rich
 * view keeps reporting, so intermediate lines are dropped: the first request
 * goes through immediately and the rest coalesce into one trailing reveal of
 * whatever line is newest when the gap closes.
 */
const PANE_REVEAL_MIN_INTERVAL_MS = 60;

/**
 * Explicit non-goal: remote (SSH / WSL / Codespaces) and virtual workspaces.
 * `untitled` is allowed because a fresh buffer has no remote filesystem to fail
 * on. See `capabilities` in package.json and the README section.
 */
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
  return a !== undefined && a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');
}

/**
 * Refuse to render a document, and offer the one action that is useful.
 *
 * The action is not decoration: the user reached this editor through "Open With…"
 * or a stale association, so telling them to open it in the text editor is
 * exactly the escape hatch they need. Both refusal branches (unsupported
 * language, unsupported scheme) end this way; only the message differs.
 */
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

/**
 * What the host does with the renderer's reported viewport line besides moving
 * the source pane.
 *
 * The tree view lives in `index.ts` (the provider must not know about it), and
 * it needs two things: to be told the line, and to say whether it is listening.
 * The second matters because reporting costs a message per animation frame
 * while scrolling - with the sidebar hidden there is nothing to report to.
 */
export interface ViewportHooks {
  /** Something outside the provider also follows the viewport (the outline). */
  additionalFollower?: () => boolean;
  /** The viewport moved to `fileLine` (1-based) in `document`. */
  onViewportLine?: (document: vscode.TextDocument, fileLine: number) => void;
}

export class MarkdownLiveEditorProvider implements vscode.CustomTextEditorProvider {
  static readonly viewType = 'mdLive.editor';

  private readonly views = new Map<string, Set<ViewState>>();
  private readonly coordinators = new Map<string, EditCoordinator>();
  /** Content we just wrote into the document from a webview edit. */
  private readonly lastApplied = new Map<string, string>();
  /** Which view produced `lastApplied`, so it is not re-fed its own echo. */
  private readonly lastAppliedSource = new Map<string, string>();
  /**
   * The newest bytes the renderer is known to hold, per document.
   *
   * One job: if VS Code reverts the shared buffer because the user answered
   * "Don't Save" while closing ONE of two panes, these are the bytes to put
   * back so the pane that stays open keeps its content. Refreshed on `init`,
   * `sync`, `anchor.basis`, every acknowledged write-back, every save and every
   * ordinary content change. See `restoreRevertedBuffer`.
   */
  private readonly lastGoodText = new Map<string, string>();
  /** Panels refused because their scheme is unsupported. */
  private readonly unsupported = new Map<string, vscode.WebviewPanel>();
  /** Set by registerDocxCommands: drives the in-webview export dialog. */
  private exportDialog?: (
    document: vscode.TextDocument,
    post: (message: HostToWebview) => void,
    message: ExportDialogMessage
  ) => Promise<void> | void;

  setExportDialogHandler(
    handler: (
      document: vscode.TextDocument,
      post: (message: HostToWebview) => void,
      message: ExportDialogMessage
    ) => Promise<void> | void
  ): void {
    this.exportDialog = handler;
  }

  /**
   * Push a message to this document's ready rich view.
   *
   * Returns false when there is none, which is how the export command decides
   * between the in-editor dialog and the QuickPick fallback.
   */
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

  /**
   * Open `uri` in the live editor and wait until a view can host the dialog.
   *
   * Export has exactly one UI. Right-clicking an unopened file in the explorer
   * therefore opens it first, instead of falling back to a different wizard.
   */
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
    context.subscriptions.push(
      vscode.workspace.onDidChangeTextDocument(event => this.onDocumentChanged(event)),
      vscode.workspace.onDidSaveTextDocument(document => this.onDocumentSaved(document)),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (!event.affectsConfiguration('mdLive')) return;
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
      .getConfiguration('mdLive')
      .get<string[]>('markdownLanguages', ['markdown']);
    if (!allowedLanguages.includes(document.languageId)) {
      const message =
        `Markdown Live: “${path.basename(document.uri.fsPath)}” 的语言模式是 ${document.languageId}，不是 Markdown。` +
        ` 若确实想用它编辑这类文件，把 ${document.languageId} 加进设置 mdLive.markdownLanguages。`;
      refuseInTextEditor(panel, document.uri, message);
      return;
    }

    // Remote and virtual workspaces are an explicit non-goal. The selector
    // already hides this editor for those schemes, but "Open With…" can still be
    // forced, and a half-working editor is worse than a refusal: images, exports
    // and raw-HTML round-tripping all assume a real local file.
    if (!SUPPORTED_SCHEMES.has(document.uri.scheme)) {
      const message =
        `Markdown Live 不支持 ${document.uri.scheme}: 文档（仅支持本地文件）。` +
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
        // Image display needs the document's own directory and the workspace root.
        vscode.Uri.joinPath(document.uri, '..'),
        ...(vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri),
      ],
    };
    panel.webview.html = renderWebviewHtml(panel.webview, this.context.extensionUri);

    const view: ViewState = {
      panel,
      document,
      generation: createId('view'),
      ready: false,
      documentVersion: document.version,
      errors: [],
      suppressed: 0,
      rewrittenBlocks: 0,
      selfTestWaiters: [],
      mermaidWaiters: [],
      keysWaiters: [],
      echoSkips: 0,
      flushWaiters: new Map(),
    };
    if (!this.views.has(key)) this.views.set(key, new Set());
    this.views.get(key)!.add(view);

    const coordinator = this.coordinatorFor(key);

    panel.webview.onDidReceiveMessage(async (message: WebviewToHost) => {
      if (message.type === 'ready') {
        view.ready = true;
        view.lastSynced = document.getText();
        view.lastBasis = document.getText();
        this.rememberGoodText(view, document.getText());
        this.post(view, {
          type: 'init',
          protocolVersion: PROTOCOL_VERSION,
          content: document.getText(),
          documentVersion: document.version,
          viewGeneration: view.generation,
          options: this.options(),
          resourceBase: this.resourceBase(panel.webview, document),
          loss: this.lossReport(document),
        });
        // A source pane can outlive this webview (tab switch destroys and
        // rebuilds the renderer). Re-arm the viewport reporting for the new
        // renderer, or it would stay silent until the next Ctrl+/.
        this.updateViewportWatch(document, view);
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
        const done = view.flushWaiters.get(message.requestId);
        if (done) {
          view.flushWaiters.delete(message.requestId);
          done();
        }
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
      if (message.type === 'link.open') {
        await this.openLink(document, message.href);
        return;
      }
      if (message.type === 'source.open') {
        await this.openSource(document, message.line, view);
        return;
      }
      if (message.type === 'viewport.line') {
        this.onViewportLine(document, view, message.line);
        return;
      }
      if (message.type === 'log') {
        const line = `[${message.level}] ${message.message}`.slice(0, 500);
        view.errors.push(line);
        if (view.errors.length > 20) view.errors.shift();
        // 落进「输出」面板：错误只在 toast 里一闪而过，用户关掉就没了。
        this.logger?.appendLine(line);
        if (message.level === 'error') {
          // 引导用户去「输出 ⇄ Markdown Live」看完整错误，方便反馈。
          const showLog = '查看错误日志';
          void vscode.window.showErrorMessage(`Markdown Live: ${message.message}`, showLog).then(choice => {
            if (choice === showLog) this.logger?.show(true);
          });
        }
        return;
      }
      /**
       * `host.request` had no dispatch branch at all: the renderer posted it and
       * the message fell through, so Ctrl+K, shortcut image insert and the
       * right-click export entries would all have done nothing. Route it here.
       */
      if (message.type === 'host.request') {
        await this.handleHostRequest(document, view, message);
        return;
      }
      if (message.type === 'export.dialog') {
        await this.exportDialog?.(document, m => this.post(view, m), message);
        return;
      }
      if (message.type === 'selftest.keys.result') {
        view.keysSelfTest = message.results;
        for (const waiter of view.keysWaiters.splice(0)) waiter(message.results);
      }
      if (message.type === 'selftest.mermaid.result') {
        view.mermaidSelfTest = { results: message.results, nodeView: message.nodeView };
        for (const waiter of view.mermaidWaiters.splice(0)) waiter(view.mermaidSelfTest);
      }
      if (message.type === 'selftest.typing.result') {
        view.selfTest = message.results;
        for (const waiter of view.selfTestWaiters.splice(0)) waiter(message.results);
      }
    });
    /**
     * A hidden webview with `retainContextWhenHidden` does not receive
     * messages. Content that changed while this tab was in the background (a
     * Git checkout, an agent editing the file, format-on-save from the raw
     * pane) therefore never reached the renderer. Re-send it when the panel
     * becomes visible again - unless it already holds that exact text, which
     * is the common case and costs nothing.
     */
    panel.onDidChangeViewState(event => {
      if (!event.webviewPanel.visible || !view.ready) return;
      const text = document.getText();
      if (sameText(view.lastProposed, text) || sameText(view.lastSynced, text)) return;
      // Our own echo: `lastApplied` still matches the file, so the renderer is
      // what produced it and must not be rebuilt (that resets the caret).
      if (this.lastApplied.get(key) === text) return;
      this.pushSync(view, text, document.version, 'external');
    });

    panel.onDidDispose(() => {
      view.sourcePane = undefined;
      this.cancelPaneReveal(view);
      view.sourcePaneListener?.dispose();
      view.sourceScrollListener?.dispose();
      const set = this.views.get(key);
      set?.delete(view);
      if (set && set.size === 0) {
        this.views.delete(key);
        this.coordinators.delete(key);
        this.lastApplied.delete(key);
        this.lastAppliedSource.delete(key);
        this.lastGoodText.delete(key);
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

        if (shouldSuppressWriteback(incoming, current, mode)) {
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
    const views = this.views.get(key);
    if (!views || views.size === 0) return;
    // Pure dirty-state transitions (save / autosave) carry no content change.
    // A close-prompt revert can arrive either way; it is recognised by
    // `handleContentChange` comparing against the last GOOD text, so nothing
    // needs deciding here.
    if (event.contentChanges.length === 0) {
      if (!event.document.isDirty) void this.restoreRevertedBuffer(event.document, views);
      return;
    }

    void this.handleContentChange(event, views);
  }

  /**
   * Route one content change.
   *
   * Two events look identical from here and must not be mixed up:
   *
   *  - a **close-prompt revert**: the buffer goes back to the bytes on disk and
   *    becomes clean; with another pane still showing the document, that is
   *    content the user is still looking at, so it has to come back;
   *  - a **user undo that lands on the saved state**: also clean, also equal to
   *    disk - but that is the user's own decision and must be respected.
   *
   * The discriminator is the OTHER pane: a revert is only undone when another
   * tab for the same document still exists. A lone pane has no "other pane" to
   * protect, so an undo there is never touched (and closing that pane gets the
   * native prompt, which is the behaviour asked for).
   */
  private async handleContentChange(
    event: vscode.TextDocumentChangeEvent,
    views: Set<ViewState>
  ): Promise<void> {
    /**
     * 先判断这是不是「关窗格选不保存」造成的回滚，**再**决定要不要刷新基线。
     *
     * 原来的顺序反了：第 717 行无条件用 `event.document.getText()` 覆盖
     * `lastGoodText`，而回滚后那个文本正是磁盘上的旧内容。于是：
     *   1. 回滚 → `lastGoodText` 被写成磁盘内容；
     *   2. `restoreRevertedBuffer` 拿「已知 = 磁盘」去比对，判定「没有东西要还原」，
     *      直接返回；
     *   3. 用户的修改**静默丢失**，富文本区还收到一次 sync（用户看到的「刷新了一下」）。
     *
     * 所以先认回滚，认出来就直接还原缓冲区并推回原内容，不做任何同步。
     */
    const key = docKey(event.document.uri);
    if (!event.document.isDirty && this.paneCountFor(event.document) >= 2) {
      const known = this.lastGoodText.get(key);
      const current = event.document.getText();
      if (known !== undefined && !sameText(known, current)) {
        const onDisk = await this.diskText(event.document);
        // 当前缓冲区正好等于磁盘 = 这是回滚，不是用户自己撤销到保存点。
        if (onDisk !== undefined && sameText(onDisk, current)) {
          await this.restoreRevertedBuffer(event.document, views);
          if (event.document.isDirty) return;
        }
      }
    }

    const text = event.document.getText();
    // Every content change on a document we show is the newest known state,
    // whoever made it (this pane, the raw pane, an agent).
    this.lastGoodText.set(key, text);
    const applied = this.lastApplied.get(key);
    if (applied !== undefined && applied === text) {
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

  /**
   * Undo a "Don't Save" that took the buffer away from another pane.
   *
   * Closing one of two panes on the same TextDocument still asks VS Code's
   * save question (the panes are different editor types, so the native
   * "opened elsewhere" suppression does not apply - measured in 1.150), and
   * "Don't Save" calls `revert()` on the SHARED buffer: the pane that stays
   * open loses what it was showing. The answer cannot be intercepted, but the
   * result can be put back.
   *
   * The content to put back comes from `lastGoodText`: the bytes the rich view
   * last acknowledged as its own (`init` / `sync` / `anchor.basis`), refreshed
   * on every save. When the reverted buffer equals disk that is exactly the
   * text the user would otherwise lose.
   *
   * Gated on another pane still existing. When this was the last pane, the
   * revert IS the user's decision and must be left alone - and closing that
   * last pane will correctly ask again, because re-applying the text makes the
   * buffer dirty.
   */
  private async restoreRevertedBuffer(
    document: vscode.TextDocument,
    views: Set<ViewState>
  ): Promise<void> {
    if (document.isClosed) return;
    if (document.uri.scheme !== 'file') return;
    // Another TAB must still show this document. Counting tabs (not editors)
    // is what keeps the last close honest: with one tab left, "Don't Save" is
    // a decision about the file and must be respected.
    if (this.paneCountFor(document) < 2) return;
    const key = docKey(document.uri);
    const known = this.lastGoodText.get(key);
    if (known === undefined) return;
    const current = document.getText();
    if (sameText(known, current)) return;
    const onDisk = await this.diskText(document);
    if (onDisk === undefined || !sameText(onDisk, current)) return;
    if (![...views].some(view => view.ready)) return;
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      document.uri,
      new vscode.Range(document.positionAt(0), document.positionAt(current.length)),
      known
    );
    try {
      /**
       * 先写 echo guard，再 applyEdit。
       *
       * `applyEdit` 会同步发出 content change 事件。没有 guard 时，`handleContentChange`
       * 会把这次还原当成「外部修改」再推一遍 sync 给 webview——而 webview 里本来就是
       * 这段内容（我们要还原的正是它持有的版本）。那次多余的 sync 就是用户看到的
       * 「内容刷新了一下」，也是 mermaid 有时闪一下语法的来源。
       *
       * guard 的语义与 `writeThrough` 里一致：`lastApplied` 记「这份文本是我们自己写进去
       * 的」，来源标成一个不会等于任何真实视图 generation 的值，于是所有视图都走
       * 「echo 跳过」分支。真实 generation 的格式是 `gen-…`，这个标记不会撞上。
       */
      this.lastApplied.set(key, known);
      this.lastAppliedSource.set(key, RESTORE_ECHO_SOURCE);
      await vscode.workspace.applyEdit(edit);
      this.logger?.appendLine(
        '[close] 关闭一个窗格时共享缓冲区被回滚，已恢复另一个窗格的内容（仍未保存）'
      );
      void vscode.window.showInformationMessage(
        'Markdown Live: 关闭窗格时的「不保存」被撤销——另一个窗格还在编辑这份文档，内容已恢复且仍未保存。'
      );
    } catch {
      // Nothing more to do; the remaining pane shows the reverted text and the
      // user's next save would write it. Say nothing rather than nag: the
      // reverted state is visible.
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
        `Markdown Live: 不打开该协议链接（${href.slice(0, 40)}${href.length > 40 ? '…' : ''}）`
      );
      return;
    }
    const target = vscode.Uri.joinPath(document.uri, '..', href.split('#')[0].split('?')[0]);
    if (/^file:/i.test(href)) {
      await openWithOs(target.fsPath);
      return;
    }
    try {
      await vscode.commands.executeCommand('vscode.open', target);
    } catch {
      void vscode.window.showWarningMessage(`Markdown Live: cannot open ${href}`);
    }
  }

  /** Inline HTML the rich view cannot keep. Computed host-side so the webview stays dependency-light. */
  private lossReport(document: vscode.TextDocument) {
    const report = detectInlineHtmlLoss(document.getText());
    return { ...report, summary: summarizeLoss(report) };
  }

  /**
   * Things only the host can do, requested by a Typora-style shortcut.
   * The webview cannot show a native input box or a file dialog.
   */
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
            `Markdown Live: 无法插入图片 (${error instanceof Error ? error.message : String(error)})`
          );
        }
        return;
      }
      case 'toggleSourceMode':
        await this.openSource(document, message.line ?? view.sourceLine, view);
        return;
      case 'focusOutline':
        await vscode.commands.executeCommand('mdLive.outline.focus');
        return;
      case 'toggleSidebar':
        await vscode.commands.executeCommand('workbench.action.toggleSidebarVisibility');
        return;
      case 'docx.exportDialog':
        await vscode.commands.executeCommand('mdLive.docx.export', document.uri);
        return;
      case 'docx.exportAgain':
        await vscode.commands.executeCommand('mdLive.docx.exportAgain', document.uri);
        return;
      case 'diagnostics':
        await vscode.commands.executeCommand('mdLive.diagnostics');
        return;
      default:
        return;
    }
  }

  /**
   * The renderer reported the block at the top of its viewport, as a FILE line.
   *
   * This is the single input the whole three-pane alignment hangs off: it moves
   * the raw source pane, and it tells the outline which chapter the user is in.
   *
   * File lines on the wire, both directions. The renderer is the only side that
   * splits the front matter off before parsing, so it is the only side that can
   * convert; the host speaking one convention everywhere is what keeps three
   * panes from each doing their own arithmetic.
   */
  private onViewportLine(document: vscode.TextDocument, view: ViewState, fileLine: number): void {
    if (!Number.isFinite(fileLine) || fileLine < 1) return;
    if (view.sourceLine === fileLine) return;
    view.sourceLine = fileLine;
    this.schedulePaneReveal(view, fileLine);
    this.hooks.onViewportLine?.(document, fileLine);
  }

  /**
   * Move the source pane, but no more often than `PANE_REVEAL_MIN_INTERVAL_MS`.
   *
   * The outline only re-reveals when the CHAPTER changes, so it looks smooth
   * while the pane - which was asked to follow every single line - stuttered
   * behind. The pane is a real VS Code editor: each `revealRange` repaints it,
   * and with the built-in smooth-scroll animation a new reveal arriving
   * mid-animation restarts it.
   *
   * Leading edge first (so the very first scroll is immediate), then one
   * trailing reveal of the newest line. Dropped intermediate lines cost nothing:
   * they were already overtaken by the time the pane could have drawn them.
   */
  private schedulePaneReveal(view: ViewState, line: number): void {
    if (!view.sourcePane || !view.ready) return;
    if (this.paneAlreadyOn(view, line)) return;
    const wait = view.paneDrivingAt === undefined
      ? 0
      : Math.max(0, PANE_REVEAL_MIN_INTERVAL_MS - (Date.now() - view.paneDrivingAt));
    if (wait === 0) {
      this.cancelPaneReveal(view);
      this.revealSourceInPane(view, line);
      return;
    }
    // A timer is already pending: just move the target. One reveal will happen.
    view.panePendingLine = line;
    if (view.paneRevealTimer) return;
    view.paneRevealTimer = setTimeout(() => {
      view.paneRevealTimer = undefined;
      const pending = view.panePendingLine;
      view.panePendingLine = undefined;
      if (pending !== undefined) this.revealSourceInPane(view, pending);
    }, wait);
  }

  /** A pending trailing reveal must not fire after the pane is gone. */
  private cancelPaneReveal(view: ViewState): void {
    if (view.paneRevealTimer) clearTimeout(view.paneRevealTimer);
    view.paneRevealTimer = undefined;
    view.panePendingLine = undefined;
  }

  /**
   * Tell the renderer whether anything is following its viewport.
   *
   * Called whenever the answer can change - a pane opened or closed, the
   * outline became visible or not - and is idempotent, because every caller
   * would otherwise need to track the previous state.
   */
  private updateViewportWatch(document: vscode.TextDocument, view: ViewState): void {
    if (!view.ready) return;
    const watch = Boolean(view.sourcePane) || (this.hooks.additionalFollower?.() ?? false);
    if (view.watching === watch) return;
    view.watching = watch;
    // BASIS FIRST. Turning the watch on makes the renderer report immediately,
    // and a report computed against the old basis would be a wrong line at the
    // exact moment the user asked for alignment.
    if (watch) this.pushBasis(view, document.getText());
    this.post(view, { type: 'viewport.watch', watch });
  }

  /**
   * Re-evaluate the watch flag for every live view.
   *
   * Public because the outline view's visibility is owned by `index.ts`, which
   * is the only place that knows when a follower appeared or went away.
   */
  refreshViewportWatch(): void {
    for (const [key, set] of this.views) {
      const document = vscode.workspace.textDocuments.find(doc => docKey(doc.uri) === key);
      if (!document) continue;
      for (const view of set) this.updateViewportWatch(document, view);
    }
  }

  /**
   * Typora's Source Code Mode equivalent: the same TextDocument, raw, beside
   * the rich view - **and scrolled to where the rich view is**.
   *
   * Opening at the top is the bug this replaces: the user then has to hunt for
   * the block they were reading. The renderer knows which block is at the top
   * of its viewport and translates it to a source line (there is no line map in
   * ProseMirror; see `webview/sourceAnchor.ts`), and passes it as `line`.
   * Afterwards every `viewport.line` moves the pane to the same line.
   */
  private async openSource(
    document: vscode.TextDocument,
    line: number | undefined,
    view: ViewState
  ): Promise<void> {
    const position = line && line > 1 ? new vscode.Position(line - 1, 0) : undefined;
    const selection = position ? new vscode.Selection(position, position) : undefined;
    // Re-opening (second Ctrl+/) with an existing pane: move the pane we have
    // rather than spawning another one in the next column. `Beside` refers to
    // the rich view itself, so a second call would keep walking right.
    let editor = this.sourcePaneOf(view, document);
    if (!editor) {
      // A `ViewColumn` that does not exist yet means "give me a new column",
      // which is what keeps every re-open from walking one column further
      // right. `Beside` would re-create on each call.
      const column = this.newSourceColumn();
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
    this.rememberSourcePane(view, editor);
    // Apply the renderer's line in BOTH cases. When the pane was just created,
    // `selection` placed the cursor there but VS Code does not guarantee that
    // the caret line is scrolled to the very top; when it already existed, only
    // this reveal moves it. Forced: the pane may hold a line we revealed before
    // it was re-shown, and the whole point here is to align it NOW.
    if (position) this.revealSourceInPane(view, position.line + 1, true);
  }

  /**
   * Command-palette entry (`Markdown Live: Open Raw Source Beside`). If a live
   * rich view exists it owns where to open; otherwise there is nothing to align
   * with and the plain-text pane opens at the top, which is correct.
   */
  async openSourceFor(uri: vscode.Uri): Promise<boolean> {
    const document = vscode.workspace.textDocuments.find(
      candidate => candidate.uri.toString() === uri.toString()
    );
    const views = this.views.get(docKey(uri));
    const view = views ? [...views].find(candidate => candidate.ready) : undefined;
    if (!document || !view) return false;
    await this.openSource(document, view.sourceLine, view);
    return true;
  }

  /**
   * The column to open the raw pane in: one past every column that is in use,
   * so a pane opened repeatedly lands in the SAME new column instead of walking
   * right. `ViewColumn.Beside` cannot express this - it re-creates a column on
   * each call.
   */
  private newSourceColumn(): vscode.ViewColumn {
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

  /**
   * A still-open raw editor for this document, if any.
   *
   * Visibility is checked by URI + view column, NOT by object identity: VS Code
   * hands out a new `TextEditor` object whenever the pane is re-shown (tab
   * switch, group focus), so identity would declare a live pane dead. Visibility
   * also stays true while THIS view is hidden - the source pane is in another
   * group - which is what keeps Ctrl+/ from opening a second one on return.
   */
  private sourcePaneOf(
    view: ViewState,
    document: vscode.TextDocument
  ): vscode.TextEditor | undefined {
    const uri = document.uri.toString();
    if (view.sourcePane) {
      const match = vscode.window.visibleTextEditors.find(
        candidate =>
          candidate.document.uri.toString() === uri &&
          candidate.viewColumn === view.sourcePane?.viewColumn
      );
      if (match) return match;
      view.sourcePane = undefined;
    }
    return undefined;
  }

  /**
   * Forget the pane once the user closes it, so scroll sync stops writing to a
   * dead editor and the next Ctrl+/ opens a fresh one instead of silently
   * revealing into nothing.
   */
  private rememberSourcePane(view: ViewState, editor: vscode.TextEditor): void {
    view.sourcePane = editor;
    const document = editor.document;
    this.updateViewportWatch(document, view);
    const uri = document.uri.toString();
    const listener = vscode.window.onDidChangeVisibleTextEditors(() => {
      // `visibleTextEditors` is only populated while OUR group is visible. When
      // the rich tab is backgrounded it still contains the OTHER group's
      // editors, so the pane is found by URI + column and never by object
      // identity (VS Code hands out a new TextEditor when a pane is re-shown).
      const pane = vscode.window.visibleTextEditors.find(
        candidate =>
          candidate.document.uri.toString() === uri &&
          candidate.viewColumn === view.sourcePane?.viewColumn
      );
      if (pane) {
        view.sourcePane = pane;
        return;
      }
      // Gone from every group: the user closed it. Stop following until Ctrl+/.
      view.sourcePane = undefined;
      view.paneDrivingAt = undefined;
      view.paneOnLine = undefined;
      this.cancelPaneReveal(view);
      view.sourcePaneListener?.dispose();
      view.sourcePaneListener = undefined;
      this.updateViewportWatch(document, view);
      // The raw pane is gone and the rich view stays. If the user answered the
      // close prompt with "Don't Save", the shared buffer has already been
      // reverted - `restoreRevertedBuffer` puts it back so the pane that is
      // still open keeps its content (and the save prompt returns on the last
      // close). Closing one pane never saves on its own.
      void this.restoreRevertedBuffer(document, new Set([view]));
    });
    view.sourcePaneListener?.dispose();
    view.sourcePaneListener = listener;

    /**
     * Follow the pane the other way: the user is reading the RAW text, so the
     * rich view has to catch up. This is the direction that was missing - two
     * panes each following the other means the pair only ever converges if
     * echoes are filtered, which `paneDrivingAt` does.
     */
    const scrollListener = vscode.window.onDidChangeTextEditorVisibleRanges(event => {
      if (event.textEditor.document.uri.toString() !== uri) return;
      if (event.textEditor.viewColumn !== view.sourcePane?.viewColumn) return;
      if (!view.ready) return;
      // We just moved this pane ourselves: everything it reports for the next
      // few frames is our own doing, not the user scrolling.
      if (this.paneIsDriven(view)) return;
      const first = event.visibleRanges[0];
      if (!first) return;
      const line = first.start.line + 1;
      // The pane has not moved since we last agreed on a line.
      if (view.sourceLine === line) return;
      this.onPaneScrolled(document, view, line);
    });
    // Both listeners die with the pane; the visible-editors one disposes itself
    // on close, this one is tied to the view's lifetime in `onDidDispose`.
    view.sourceScrollListener?.dispose();
    view.sourceScrollListener = scrollListener;
  }

  /**
   * Are we the ones moving the source pane right now?
   *
   * See `paneDrivingAt` for why line matching was replaced by this. Kept as a
   * method rather than an inline `Date.now() - x < W` so the rule has one name
   * and both callers cannot drift.
   */
  private paneIsDriven(view: ViewState): boolean {
    return view.paneDrivingAt !== undefined && Date.now() - view.paneDrivingAt < PANE_DRIVE_WINDOW_MS;
  }

  /**
   * The raw pane scrolled (the user's own scrolling - our own reveals never get
   * this far, see `paneIsDriven`). Pass its line straight through to the
   * renderer, which converts it and moves the rich view.
   *
   * `fileLine` is 1-based. No front-matter arithmetic is done on this side: the
   * renderer owns that number, and having the host guess at it is how the two
   * ends end up disagreeing.
   */
  private onPaneScrolled(
    document: vscode.TextDocument,
    view: ViewState,
    fileLine: number
  ): void {
    view.sourceLine = fileLine;
    this.post(view, { type: 'reveal.line', line: fileLine });
    this.hooks.onViewportLine?.(document, fileLine);
  }

  /**
   * Move the source pane to `line` (1-based), keeping it at the top.
   *
   * Push, not poll: `revealRange` is synchronous, so a burst of scroll events
   * costs one call per event with the newest line; older ones were already
   * overtaken and would be a wasted repaint. Never throws at the caller - a
   * stale editor object means the pane was replaced, and the next scroll
   * resolves a live one.
   */
  private revealSourceInPane(view: ViewState, line: number, force = false): void {
    const pane = view.sourcePane;
    if (!pane) return;
    if (!view.ready) return;
    if (!force && this.paneAlreadyOn(view, line)) return;
    const target = Math.max(0, Math.min(pane.document.lineCount - 1, line - 1));
    // Refreshed on EVERY reveal, so one window covers a whole scroll gesture
    // instead of one reveal: the echo of the last frame lands well inside it.
    view.paneDrivingAt = Date.now();
    view.paneOnLine = line;
    try {
      pane.revealRange(
        new vscode.Range(target, 0, target, 0),
        vscode.TextEditorRevealType.AtTop
      );
    } catch {
      // A stale editor object (the tab was replaced under us) throws.
    }
  }

  /**
   * Did we already put the pane on this exact line? Re-revealing the same line
   * every frame is a visible repaint for no movement - one of the two sources
   * of the stutter the user reported.
   *
   * Time-bounded as well as line-matched: a reveal that could not be honoured
   * (the line is too close to the end for `AtTop`) leaves the pane somewhere
   * else, and after a moment we should be willing to try again.
   */
  private paneAlreadyOn(view: ViewState, line: number): boolean {
    if (view.paneOnLine !== line) return false;
    return view.paneDrivingAt !== undefined && Date.now() - view.paneDrivingAt <= PANE_DRIVE_WINDOW_MS;
  }

  /**
   * Drain the queued write-backs for a document. Export reads the file from
   * disk, so an unflushed buffer would publish stale content.
   */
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

  /**
   * Ask every ready view for this document to push out what it holds, then wait
   * for the acknowledgements (bounded - a wedged renderer must not deadlock a
   * save).
   *
   * The renderer owns up to 400 ms of un-sent keystrokes (its debounce), and
   * those bytes exist nowhere else. Every host-side save decision - closing a
   * pane, switching tabs away, export - asks for them first.
   */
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
      views.map(
        view =>
          new Promise<void>(resolve => {
            const requestId = createId('flush');
            // Bounded: a wedged renderer must not deadlock a save. One second
            // is several times the debounce, so a healthy webview always wins.
            const timer = setTimeout(() => {
              view.flushWaiters.delete(requestId);
              resolve();
            }, 1000);
            view.flushWaiters.set(requestId, () => {
              clearTimeout(timer);
              resolve();
            });
            this.post(view, { type: 'save.flush', requestId });
          })
      )
    ).then(() => undefined);
  }

  /** Fire real keydown events in the live webview and report the outcome. */
  async runKeysSelfTest(
    uri: vscode.Uri,
    cases: SelfTestCase[]
  ): Promise<KeyResult[]> {
    return this.runSelfTest<KeyResult[]>(uri, {
      prefix: 'selftest-keys',
      message: requestId => ({ type: 'selftest.keys', requestId, cases }),
      waiters: view => view.keysWaiters,
      clear: view => { view.keysSelfTest = undefined; },
      read: view => view.keysSelfTest,
      fallback: () => [],
      timeoutMs: 25000,
    });
  }

  /** Render diagrams in the real webview and report whether mermaid works there. */
  async runMermaidSelfTest(uri: vscode.Uri, sources: string[]): Promise<MermaidSelfTestReport> {
    return this.runSelfTest<MermaidSelfTestReport>(uri, {
      prefix: 'selftest-mermaid',
      message: requestId => ({ type: 'selftest.mermaid', requestId, sources }),
      waiters: view => view.mermaidWaiters,
      clear: view => { view.mermaidSelfTest = undefined; },
      read: view => view.mermaidSelfTest,
      fallback: () => ({ results: [] }),
      timeoutMs: 25000,
    });
  }

  /**
   * Drive the renderer's typing self-test and wait for it. Input rules only
   * fire on the real DOM input pipeline, so this has to run in the webview.
   */
  async runTypingSelfTest(uri: vscode.Uri, sequences: string[]): Promise<unknown[]> {
    return this.runSelfTest<unknown[]>(uri, {
      prefix: 'selftest',
      message: requestId => ({ type: 'selftest.typing', requestId, sequences }),
      waiters: view => view.selfTestWaiters,
      clear: view => { view.selfTest = undefined; },
      read: view => view.selfTest,
      fallback: () => [],
      timeoutMs: 20000,
    });
  }

  /**
   * The one shape all three self-tests have: find a ready view, clear the slot
   * the answer will land in, post the request, and resolve either when the
   * renderer answers or when the fallback timeout fires.
   *
   * The timeout is not decoration - it is how a wedged renderer fails the
   * integration run instead of hanging it forever, so both paths must resolve
   * with the same type. `read` is called at timeout time (not captured), which
   * is why it is a getter rather than a value.
   */
  private runSelfTest<T>(
    uri: vscode.Uri,
    spec: {
      prefix: string;
      message: (requestId: string) => HostToWebview;
      waiters: (view: ViewState) => Array<(value: T) => void>;
      clear: (view: ViewState) => void;
      read: (view: ViewState) => T | undefined;
      fallback: () => T;
      timeoutMs: number;
    }
  ): Promise<T> {
    const views = this.views.get(docKey(uri));
    const view = views ? [...views][0] : undefined;
    if (!view || !view.ready) throw new Error('no ready Markdown Live view for this document');
    spec.clear(view);
    const requestId = createId(spec.prefix);
    const done = new Promise<T>(resolve => {
      spec.waiters(view).push(value => resolve(value as T));
      setTimeout(() => resolve(spec.read(view) ?? spec.fallback()), spec.timeoutMs);
    });
    this.post(view, spec.message(requestId));
    return done;
  }

  /** Scroll an open rich view to a heading chosen in the outline tree. */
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

  /**
   * 请求某文档的视图执行拼写快捷修复（Ctrl+. 被 VS Code 认领后走命令广播）。
   * 渲染层 keydown 收到 Ctrl+.、宿主命令收到 Ctrl+.，最终都汇到这一条路径。
   */
  quickFixSpelling(uri: vscode.Uri): boolean {
    return this.postToLiveView(uri, { type: 'quickFixSpelling' });
  }

  /** Directory that relative image sources resolve against, as a webview URI. */
  private resourceBase(webview: vscode.Webview, document: vscode.TextDocument): string {
    const dir = vscode.Uri.joinPath(document.uri, '..');
    return `${webview.asWebviewUri(dir).toString(true)}/`;
  }

  /**
   * Test/diagnostic seam: what the renderer actually did. Used by
   * `test/integration` and by the "Show Diagnostics" command.
   */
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

  /**
   * Push document text to one view and remember that we did.
   *
   * Every `sync` site needs the same two steps (post + `lastSynced`), and
   * forgetting the second is what makes a retained webview rebuild itself on
   * every tab switch. One helper keeps them from drifting apart.
   */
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

  /**
   * Remember the bytes the renderer is known to hold.
   *
   * `lastGoodText` answers one question only: "if the shared buffer is reverted
   * under us, what should come back?" Every point where the renderer is handed
   * content (`init`, `sync`, `anchor.basis`, a write-back it acknowledged, a
   * save) refreshes it. See `restoreRevertedBuffer`.
   */
  private rememberGoodText(view: ViewState, text: string): void {
    const key = docKey(view.document.uri);
    this.lastGoodText.set(key, text);
  }

  /**
   * Hand the renderer the file's bytes for its block -> source-line map, without
   * rebuilding its document.
   *
   * The map's answers travel to the host as FILE lines, so it must search the
   * file's own bytes; `editor.getMarkdown()` re-spaces tables and goes stale
   * against a file edited elsewhere. Measured drift on the serialization basis:
   * 13 lines on this repo's README, 110 on a 99-table spec.
   *
   * Only sent when there is something following the viewport: with no source
   * pane and no outline the map is never read, and the message would be pure
   * cost on every keystroke burst.
   */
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
    const cfg = vscode.workspace.getConfiguration('mdLive');
    return {
      blankLines: cfg.get<EditorOptions['blankLines']>('blankLines', 'preserve'),
      imageFolder: cfg.get<string>('imageFolder', 'assets'),
      mermaidTheme: cfg.get<string>('mermaid.theme', 'redux-color'),
      mermaidLook: cfg.get<EditorOptions['mermaidLook']>('mermaid.look', 'neo'),
      fontFamily: cfg.get<string>('fontFamily', ''),
      fontSize: cfg.get<number>('fontSize', 0),
      lineHeight: cfg.get<number>('lineHeight', 0),
      paragraphSpacing: cfg.get<number>('paragraphSpacing', 0),
      spellWords: cfg.get<string[]>('spell.words', []),
      spellFlag: cfg.get<string[]>('spell.flag', []),
      minimalEditThreshold: cfg.get<number>('minimalEditThreshold', 32768),
    };
  }
}
