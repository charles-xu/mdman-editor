import * as vscode from 'vscode';
import { MarkdownLiveEditorProvider, type MermaidSelfTestReport } from './provider';
import {
  OutlineProvider,
  extractHeadings,
  headingNodeAtLine,
  type Heading,
  type HeadingNode,
} from './outline';
import { FigureProvider } from './figures';
import type { SelfTestCase } from '../shared/protocol';
import { registerDocxCommands } from './docxCommands';
import { headingNumberingModeFor, setHeadingNumberingOverride } from './headingNumberingState';
import { WordCountStatus } from './wordCount';
import { activeMarkdownDocument, activeTabUri } from './activeDocument';

/** Shared log channel so renderer/host errors land in the Output panel. */
export function createLogChannel(): vscode.OutputChannel {
  return vscode.window.createOutputChannel('MDMan');
}

export function activate(context: vscode.ExtensionContext): {
  outlineHeadings: (uri: vscode.Uri) => Heading[];
  outlineTree: (uri: vscode.Uri) => HeadingNode[];
  diagnosticsFor: (uri: vscode.Uri) => unknown;
  runTypingSelfTest: (uri: vscode.Uri, sequences: string[]) => Promise<unknown[]>;
  runMermaidSelfTest: (uri: vscode.Uri, sources: string[]) => Promise<MermaidSelfTestReport>;
  runKeysSelfTest: (
    uri: vscode.Uri,
    cases: SelfTestCase[]
  ) => Promise<Array<{ label: string; after: string; selected: string; prevented: boolean[]; missing: string[]; present: string[] }>>;
} {
  // 共享「输出」通道：激活失败、webview 渲染错误、未捕获异常全部落在这里，
  // 用户在 视图 ⇄ 输出 ⇄ MDMan 里能直接看到，而不是只在被错过的 toast 里。
  const log = createLogChannel();
  context.subscriptions.push(log);

  function logError(tag: string, error: unknown): void {
    const msg = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
    log.appendLine(`[error] ${tag}: ${msg}`);
  }

  // provider/outline 由 activateInner 创建；激活期间的任何异常都写进输出通道，
  // 而不是让扩展宿主悄悄失败。
  try {
    return activateInner(context, log, logError).api;
  } catch (error) {
    logError('activate', error);
    void vscode.window.showErrorMessage(
      `MDMan 激活失败：${error instanceof Error ? error.message : String(error)}`
    );
    throw error;
  }
}

function buildApi(
  provider: MarkdownLiveEditorProvider,
  outline: OutlineProvider
): {
  outlineHeadings: (uri: vscode.Uri) => Heading[];
  outlineTree: (uri: vscode.Uri) => HeadingNode[];
  diagnosticsFor: (uri: vscode.Uri) => unknown;
  runTypingSelfTest: (uri: vscode.Uri, sequences: string[]) => Promise<unknown[]>;
  runMermaidSelfTest: (uri: vscode.Uri, sources: string[]) => Promise<MermaidSelfTestReport>;
  runKeysSelfTest: (
    uri: vscode.Uri,
    cases: SelfTestCase[]
  ) => Promise<Array<{ label: string; after: string; selected: string; prevented: boolean[]; missing: string[]; present: string[] }>>;
} {
  return {
    outlineHeadings: (uri: vscode.Uri) => {
      const document = vscode.workspace.textDocuments.find(candidate => candidate.uri.toString() === uri.toString());
      return document ? extractHeadings(document.getText()) : [];
    },
    outlineTree: (uri: vscode.Uri) => {
      const document = vscode.workspace.textDocuments.find(candidate => candidate.uri.toString() === uri.toString());
      if (!document) return [];
      // Reuse the provider's own path so the API cannot disagree with what the
      // panel renders.
      outline.refresh(document);
      return outline.outlineTree();
    },
    diagnosticsFor: (uri: vscode.Uri) => provider.diagnosticsFor(uri),
    runTypingSelfTest: (uri: vscode.Uri, sequences: string[]) => provider.runTypingSelfTest(uri, sequences),
    runMermaidSelfTest: (uri: vscode.Uri, sources: string[]) => provider.runMermaidSelfTest(uri, sources),
    runKeysSelfTest: (uri, cases) => provider.runKeysSelfTest(uri, cases),
  };
}

interface InnerActivate {
  provider: MarkdownLiveEditorProvider;
  outline: OutlineProvider;
  api: ReturnType<typeof buildApi>;
}

function activateInner(
  context: vscode.ExtensionContext,
  log: vscode.OutputChannel,
  logError: (tag: string, error: unknown) => void
): InnerActivate {
  const outline = new OutlineProvider(document => headingNumberingModeFor(document.uri) === 'auto');
  const figures = new FigureProvider();
  const wordCount = new WordCountStatus(MarkdownLiveEditorProvider.viewType);
  context.subscriptions.push(wordCount);
  /** The heading line the outline currently highlights, so it is revealed once. */
  let currentOutlineLine = -1;
  const provider = new MarkdownLiveEditorProvider(context, log, {
    // The outline is the third pane that follows the viewport, so reporting
    // stays on while it can be seen. `treeView` is created below; the callback
    // reads it lazily, after a view can exist.
    additionalFollower: () => treeView?.visible ?? false,
    onViewportLine: (document, fileLine) => followOutline(document, fileLine),
    onHeadingNumbering: (document, enabled) => {
      setHeadingNumberingOverride(document.uri, enabled);
      if (outline.isShowing(document)) outline.refreshNumbering();
    },
    onStats: (document, stats) => wordCount.update(document, stats),
  });

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      MarkdownLiveEditorProvider.viewType,
      provider,
      {
        // **Keep every markdown tab alive.** Switching away used to destroy the
        // webview, and coming back had to re-download, re-parse and re-execute
        // the entry bundle - measured 337 ms of script work plus 64 ms of paint
        // for a 90-paragraph document (450-900 ms total). The same build loaded
        // a second time in the same browser profile takes 63 ms, because V8's
        // code cache is warm; a webview gets a fresh origin every time, so that
        // cache never hits. The browser never shows this because its tabs are
        // never unloaded.
        //
        // Cost of keeping them: measured ~6 MB JS heap for a text document and
        // ~12 MB with one Mermaid diagram (scripts/tmp/perf/probe-heap.mjs).
        // Hidden webviews cannot receive messages, so the host re-syncs content
        // when the panel becomes visible again - see `onDidChangeViewState`.
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: false,
      }
    )
  );

  const treeView = vscode.window.createTreeView('mdman.outline', { treeDataProvider: outline });
  context.subscriptions.push(treeView);
  const figuresView = vscode.window.createTreeView('mdman.figures', { treeDataProvider: figures });
  context.subscriptions.push(figuresView);
  // The outline becoming visible is what turns viewport reporting on (and
  // hiding it turns it off again), so the provider has to be told.
  context.subscriptions.push(
    treeView.onDidChangeVisibility(() => provider.refreshViewportWatch())
  );

  /**
   * Show `fileLine` as the current chapter in the outline.
   *
   * Reveal only when the heading actually changed: `reveal` scrolls the tree
   * and takes the selection, and doing that on every scroll frame would fight
   * the user for the tree's scrollbar. `focus: false` is deliberate - revealing
   * steals focus in some VS Code versions, and the user is typing in the editor.
   *
   * `fileLine` is 1-based and in the same convention as the tree's own lines
   * (both come from the file on disk), so the only conversion is the 1-based to
   * 0-based one. Everything crossing the wire is already a file line; the
   * renderer is the side that owns the front-matter arithmetic.
   */
  const followOutline = (document: vscode.TextDocument, fileLine: number): void => {
    // The outline already tracks the active document; a message for another
    // file must not move the highlight.
    if (activeMarkdownDocument() !== document) return;
    outline.refresh(document);
    const node = headingNodeAtLine(outline.outlineTree(), Math.max(0, fileLine - 1));
    const line = node ? node.heading.line : -1;
    if (line === currentOutlineLine) return;
    currentOutlineLine = line;
    if (line < 0) return;
    const item = outline.itemAtLine(line);
    if (item) void treeView.reveal(item, { select: true, focus: false, expand: true });
  };

  /**
   * The outline follows the ACTIVE markdown tab, and it must follow it through
   * external writes too - an agent editing the file, a Git checkout, a format
   * on save. Debounced because it fires per keystroke otherwise.
   */
  let outlineTimer: NodeJS.Timeout | undefined;
  const scheduleOutline = (document?: vscode.TextDocument): void => {
    if (outlineTimer) clearTimeout(outlineTimer);
    outlineTimer = setTimeout(() => {
      outlineTimer = undefined;
      // The highlighted line belongs to the PREVIOUS document: line 42 of one
      // file is not line 42 of the next, and keeping it would silently skip the
      // first reveal after a tab switch.
      currentOutlineLine = -1;
      const target = document ?? activeMarkdownDocument();
      outline.refresh(target);
      figures.refresh(target);
    }, 250);
  };

  context.subscriptions.push(
    vscode.window.tabGroups.onDidChangeTabs(() => scheduleOutline()),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration('mdman.headingNumbering')) return;
      // 编辑区由 provider 推 options 消息刷新；大纲自己重建标签。
      outline.refreshNumbering();
    }),
    vscode.workspace.onDidChangeTextDocument(event => {
      if (activeMarkdownDocument() === event.document) scheduleOutline(event.document);
    }),
    /**
     * 文档关闭后，大纲不能继续显示它的内容。
     *
     * 用户 2026-12-16 报的：「当文档关闭时，大纲窗口和内容都还在。」
     *
     * 根因是 `refresh(undefined)` 的语义：它保留当前文档（滚动时「没有新文档就
     * 别动」需要这个行为）。所以「没有活动文档」那一次刷新什么也没做，面板停在
     * 已经关闭的那个文件上，点标题也跳不动。
     *
     * 只在关掉的**就是**面板当前指向的文档时才清空：`OutlineProvider` 是单例，
     * 开着 A 和 B 时关掉 B，A 的大纲必须留着。
     */
    vscode.workspace.onDidCloseTextDocument(document => {
      wordCount.forget(document.uri);
      if (outline.isShowing(document)) {
        outline.clear();
        currentOutlineLine = -1;
      }
      if (figures.isShowing(document)) figures.clear();
      // 关掉的是别的文档时，仍然让下一次刷新按「当前活动文档」重新定位——
      // 被关的那份如果正好是活动标签，大纲就该跟着换掉或清空。
      scheduleOutline();
    }),
    vscode.commands.registerCommand('mdman.openWith', async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!target) return;
      await vscode.commands.executeCommand(
        'vscode.openWith',
        target,
        MarkdownLiveEditorProvider.viewType
      );
    }),
    vscode.commands.registerCommand('mdman.openSource', async () => {
      // Running from the command palette means the rich view has focus; leave
      // the reveal line to it, since only the renderer knows the viewport.
      const document = activeMarkdownDocument() ?? vscode.window.activeTextEditor?.document;
      if (!document) return;
      // Raw source mode: the same TextDocument, raw,
      // beside - at the place the rich view is showing, not at line 1.
      // `openSourceFor` is async, so it must be awaited: `!promise` is always
      // false, which silently made the fallback below unreachable.
      if (!(await provider.openSourceFor(document.uri))) {
        await vscode.commands.executeCommand(
          'vscode.openWith',
          document.uri,
          'default',
          vscode.ViewColumn.Beside
        );
      }
    }),
    vscode.commands.registerCommand(
      'mdman.revealHeading',
      async (heading: { text: string; level: number; line: number }) => {
        const document = activeMarkdownDocument();
        if (!document) return;
        if (provider.revealHeading(document.uri, heading)) return;
        // No live rich view: open the raw source at that line instead of
        // pretending the jump worked.
        const position = new vscode.Position(heading.line, 0);
        await vscode.window.showTextDocument(document, {
          selection: new vscode.Selection(position, position),
          preview: false,
        });
      }
    ),
    vscode.commands.registerCommand('mdman.revealFigure', async (entry: { line: number }) => {
      const document = activeMarkdownDocument();
      if (!document) return;
      if (provider.revealLine(document.uri, entry.line)) return;
      const position = new vscode.Position(entry.line, 0);
      await vscode.window.showTextDocument(document, {
        selection: new vscode.Selection(position, position),
        preview: false,
      });
    }),
    vscode.commands.registerCommand('mdman.lint', async () => {
      const uri = activeTabUri();
      if (!uri) return;
      provider.openLint(uri);
    }),
    vscode.commands.registerCommand('mdman.diagnostics', async () => {
      const uri = activeTabUri();
      if (!uri) return;
      const info = provider.diagnosticsFor(uri);
      if (!info) {
        void vscode.window.showInformationMessage('MDMan: 此文档当前没有活动的富文本视图。');
        return;
      }
      void vscode.window.showInformationMessage(
        `MDMan：就绪=${info.ready} 抑制写回=${info.suppressed} 改写块=${info.rewrittenBlocks} 渲染错误=${info.errors.length}`
      );
      // 顺带把诊断详情写进输出通道，方便回溯。
      log.appendLine(`[diagnostics] uri=${uri.fsPath} ready=${info.ready} errors=${info.errors.length}`);
    }),
    // Ctrl+. 拼写快捷修复：VS Code 在编辑器焦点下把 Ctrl+. 默认路由给
    // editor.action.quickFix，键盘事件不会送到 webview。所以把 Ctrl+. 在
    // mdman 编辑器中认领成这个命令（见 package.json keybindings），命令
    // 广播给活动视图，渲染层执行与 webview keydown 完全相同的修复逻辑。
    vscode.commands.registerCommand('mdman.wordCountDetails', () => {
      const detail = wordCount.detailText();
      if (!detail) {
        void vscode.window.showInformationMessage('MDMan: 当前没有活动的 MDMan 编辑器。');
        return;
      }
      void vscode.window.showInformationMessage('MDMan 字数统计', { detail });
    }),
    vscode.commands.registerCommand('mdman.quickFixSpelling', async () => {
      const uri = activeTabUri();
      if (!uri) return;
      const delivered = provider.quickFixSpelling(uri);
      log.appendLine(`[quickFix] 广播 ${delivered ? 'OK' : '无就绪视图'} (ctrl+. 命令路径)`);
    })
  );

  scheduleOutline();

  // DOCX export is driven by the bundled docx pipeline scripts; it needs a
  // flush hook to push the renderer's queued edits into the TextDocument, and a
  // channel to the live webview because the export dialog is drawn there.
  // Save is owned by docxCommands (a single save point), so only the pure
  // flush is passed here.
  registerDocxCommands(context, uri => provider.flush(uri), provider);

  // 兜底：把未捕获的宿主侧异常也写进输出通道，避免"没有任何日志"的失败。
  const onUnhandled: NodeJS.UnhandledRejectionListener = (reason) => {
    logError('unhandledRejection', reason);
  };
  process.on('unhandledRejection', onUnhandled);
  context.subscriptions.push({ dispose: () => process.off('unhandledRejection', onUnhandled) });

  return { provider, outline, api: buildApi(provider, outline) };
}

export function deactivate(): void {
  // Everything is owned by the extension context subscriptions.
}