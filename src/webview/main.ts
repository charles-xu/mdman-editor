import 'katex/dist/katex.min.css';
import './theme.css';
import type { Editor } from '@tiptap/core';
import { rememberPreDeleteAnchor } from './undoAnchor';
import { attachEditorUndoKeys, attachGlobalKeyboard } from './keyboardWiring';
import { createContextMenuWiring } from './contextMenuWiring';
import { createPresentationWiring } from './presentationWiring';
import { createSourceNavigation } from './sourceNavigation';
import { createLintWiring } from './lintWiring';
import { createDocumentState } from './documentState';
import { createUiFeedback } from './uiFeedback';
import { createMathPrompt } from './mathPrompt';
import { createHostBridge } from './linkWiring';
import { createEditorFocus } from './editorFocus';
import { showLossReport as renderLossReport } from './lossReport';
import { createMessageWiring } from './messageWiring';
import { createToolbarWiring } from './toolbarWiring';
import { createSpellQuickFix } from './spellQuickFix';
import { createEditor, refreshHeadingNumbers } from './editor';
import { DocumentSyncController } from './syncController';
import { mergeState } from './presentationState';
import { setResourceBase } from './extensions/image';
import { createUndoFeedback } from './undoFeedback';
import { createSearchWiring } from './searchWiring';
import { refreshHeadingFold } from './extensions/headingFold';
import { createViewportReporter } from './viewportReporter';
import { setReviewThreads } from './review';
import { closeReviewPopover, isReviewPopoverOpen } from './reviewPopover';
import { createReviewWiring } from './reviewWiring';
import { createExportWiring } from './exportWiring';
import { isHistoryTransaction } from '@tiptap/pm/history';
import { PROTOCOL_VERSION, type EditorOptions, type HostToWebview, type ReviewThreadDto } from '../shared/protocol';
import type { HostBridge } from './shortcuts';
import { configureShortcuts, keyName, lookupBinding } from './shortcuts';
import { shortcutDialogOpen } from './shortcutDialog';
import { attachContextMenu, contextMenuOpen, showContextMenu } from './contextMenu';
import { closePrompt, promptOpen } from './anchoredPrompt';
import { setCsvExportHandler } from './extensions/tableControls';
import { syncTableLayout } from './tableSticky';
import { createMetaPanel } from './metaPanel';
import { createToolbar } from './toolbar';
import {
  DEFAULT_SPELL_STATE,
  dispatchSpellRefresh,
  loadDictionary,
  setUserWords,
  type SpellState,
} from './extensions/spellcheck';
import {
  exportDialogOpen,
  openExportDialog,
  reportExportDialog,
  setExportDialogBusy,
  setExportDialogProgress,
  updateExportDialog,
} from './exportDialog';
import type { SelfTestDeps } from './selfTests';
import { createImagePipeline } from './imagePipeline';
import { computeStats } from './wordCount';
import { applyFillWidth, isFillWidthOn } from './fillWidth';

interface VscodeApi {
  postMessage(message: unknown): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
}

declare function acquireVsCodeApi(): VscodeApi;

const vscode = acquireVsCodeApi();
const viewGeneration = `gen-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;

const root = document.getElementById('live-editor');
if (!root) throw new Error('MDMan: missing #live-editor');

// Forward renderer failures to the host before anything else can throw, so a
// CSP violation or a missing bundle shows up in diagnostics instead of a
// silently blank webview.
window.addEventListener('error', event => {
  const stack = event.error instanceof Error && event.error.stack
    ? ` | ${event.error.stack.split('\n').slice(0, 4).join(' <- ')}`
    : '';
  vscode.postMessage({
    type: 'log',
    level: 'error',
    message: `${event.message}${stack} @ ${event.filename}:${event.lineno}`,
  });
});
window.addEventListener('unhandledrejection', event => {
  vscode.postMessage({
    type: 'log',
    level: 'error',
    message: `unhandled rejection: ${String((event as PromiseRejectionEvent).reason)}`,
  });
});

const banner = document.createElement('div');
banner.className = 'mle-banner';
banner.hidden = true;

const editorHost = document.createElement('div');
editorHost.className = 'mle-host';

root.append(banner, editorHost);

let documentVersion = 0;
/** The exact content the renderer currently holds, as delivered by the host. */
/**
 * The file's BODY bytes as the host last saw them, the basis for the block ->
 * source-line map. Front matter is split off so line numbers stay body-relative.
 */
let options: EditorOptions = {
  blankLines: 'preserve',
  imageFolder: 'assets',
  mermaidTheme: 'redux-color',
  mermaidLook: 'neo',
  fontFamily: '',
  fontSize: 0,
  lineHeight: 0,
  paragraphSpacing: 0,
  headingNumbering: 'off',
  autoPair: true,
  shortcuts: {},
};

/** 把编辑区版式配置（字体/字号/行距/段距）套到编辑器根节点；0/空 = 跟随 VS Code 默认。 */
function applyTypography(): void {
  const host = editorHost;
  if (options.fontFamily) host.style.setProperty('font-family', options.fontFamily);
  else host.style.removeProperty('font-family');
  if (options.fontSize > 0) host.style.setProperty('font-size', `${options.fontSize}px`);
  else host.style.removeProperty('font-size');
  if (options.lineHeight > 0) host.style.setProperty('line-height', String(options.lineHeight));
  else host.style.removeProperty('line-height');
  if (options.paragraphSpacing > 0) host.style.setProperty('--mle-para-gap', `${options.paragraphSpacing}em`);
  else host.style.removeProperty('--mle-para-gap');
}

/** 把拼写配置（自定义词表 / 强制标记）套进检查器。 */
function applySpellOptions(): void {
  setUserWords(options.spellWords ?? []);
  spellState.flagged = Object.fromEntries(
    (options.spellFlag ?? []).map(w => w.trim().toLowerCase()).filter(Boolean).map(w => [w, true as const])
  );
  if (editor) dispatchSpellRefresh(editor);
}

/** 当前文档对标题编号的按文件覆盖值（工具栏点过才有）；未设时跟随设置。 */
function headingNumberingOverride(): 'off' | 'auto' | undefined {
  const stored = vscode.getState<{ headingNumbering?: 'off' | 'auto' }>()?.headingNumbering;
  return stored === 'off' || stored === 'auto' ? stored : undefined;
}

/** 当前文档是否显示标题编号：按文件覆盖优先，否则取 `mdman.headingNumbering`。 */
function headingNumberingOn(): boolean {
  const override = headingNumberingOverride();
  if (override !== undefined) return override === 'auto';
  return options.headingNumbering === 'auto';
}

/**
 * 标题自动编号只在显示层（装饰 + ::before），开关变化要重建一次装饰。
 * 编辑器内容本身不动，所以不产生编辑、不进撤销栈。
 */
function applyHeadingNumbering(): void {
  if (!editor) return;
  refreshHeadingNumbers(editor);
}

/** 切换当前文档的标题编号（工具栏「编号」按钮）。 */
function setHeadingNumbering(enabled: boolean): void {
  const value = enabled ? 'auto' : 'off';
  void vscode.setState(mergeState(vscode.getState<unknown>(), { headingNumbering: value }));
  vscode.postMessage({ type: 'headingNumbering.set', enabled });
  applyHeadingNumbering();
  toolbar?.refresh();
  toast(enabled ? '标题编号已开启' : '标题编号已关闭');
}

/** 拼写检查状态存在 webview state 里，跨标签切换与会话。 */
const spellState: SpellState = { ...DEFAULT_SPELL_STATE };

function readSpellState(): SpellState {
  const stored = vscode.getState<{ spellState?: SpellState; spell?: SpellState['ignored'] }>();
  if (stored?.spellState) {
    spellState.ignored = { ...spellState.ignored, ...stored.spellState.ignored };
    if (stored.spellState.flagged) spellState.flagged = { ...stored.spellState.flagged };
    // 只有显式开过才算开：`undefined`（旧状态没有这个字段）归为关。
    spellState.enabled = stored.spellState.enabled === true;
  } else if (stored?.spell) {
    spellState.ignored = { ...spellState.ignored, ...stored.spell };
  }
  return spellState;
}

function persistSpellState(): void {
  void vscode.setState(mergeState(vscode.getState<unknown>(), { spellState: { ...spellState } }));
}

/** 拼写总开关：关掉后标红、右键建议、Ctrl+. 全部停用。 */
function setSpellEnabled(enabled: boolean): Promise<void> {
  spellState.enabled = enabled;
  persistSpellState();
  if (!editor) return Promise.resolve();
  if (!enabled) {
    dispatchSpellRefresh(editor);
    return Promise.resolve();
  }
  return loadDictionary().then(loaded => {
    if (!loaded) {
      spellState.enabled = false;
      persistSpellState();
      toast('拼写词典加载失败，已保持关闭');
    }
    if (editor) dispatchSpellRefresh(editor);
    toolbar.refresh();
  });
}


let editor: Editor;
let reviewThreads: ReviewThreadDto[] = [];
let sync: DocumentSyncController;

/** 把全文与选中范围的计数发给宿主，由宿主在状态栏显示。 */
let statsTimer: number | undefined;

function scheduleStats(): void {
  if (statsTimer !== undefined) return;
  statsTimer = window.setTimeout(() => {
    statsTimer = undefined;
    pushStats();
  }, 100);
}

function pushStats(): void {
  if (!editor) return;
  const stats = computeStats(editor.state);
  vscode.postMessage({ type: 'stats', ...stats });
}

const documentState = createDocumentState({
  getEditor: () => editor,
  host: editorHost,
  toast: message => toast(message),
});

// ------------------------------------------------------- presentation state

const {
  zoom,
  persist: persistPresentationState,
  restore: restorePresentationState,
  scheduleTableLayout,
} = createPresentationWiring({
  storage: vscode,
  host: editorHost,
  getEditor: () => editor,
  getDocumentVersion: () => documentVersion,
  onZoomChange: () => toolbar?.refresh(),
});

const viewportReporter = createViewportReporter({
  host: editorHost,
  currentLine: documentState.topVisibleFileLine,
  post: line => vscode.postMessage({ type: 'viewport.line', line }),
});

const serialize = (): string => documentState.serialize();

/* 查找 / 替换面板（Ctrl+F / Ctrl+H）：画在 webview 里，位置由 searchPanel.place() 计算。 */

const searchWiring = createSearchWiring(() => editor, editorHost);


const sourceNavigation = createSourceNavigation({
  getEditor: () => editor,
  host: editorHost,
  getFrontMatter: () => documentState.getFrontMatter(),
  getBodyPrefix: () => documentState.getBodyPrefix(),
  sourceAnchors: () => documentState.sourceAnchors(),
});
/** 撤销操作后把改动段滚到视口正中并闪一下高亮（装饰，不进 Markdown / 撤销栈）。 */
const undoFeedback = createUndoFeedback(() => editor, editorHost, () => sourceNavigation.flashJumpRange(null));

function showOutOfSync(detail: string): void {
  banner.hidden = false;
  banner.textContent = `${detail} Reload the editor to resynchronize.`;
}

const uiFeedback = createUiFeedback({
  getEditor: () => editor,
  post: message => vscode.postMessage(message),
});
const { toast, caretAnchor, posAnchor, requestHost } = uiFeedback;

setCsvExportHandler(csv => vscode.postMessage({ type: 'host.request', request: 'exportCsv', csv }));

let readOnly = false;

function toggleReadOnly(): void {
  readOnly = !readOnly;
  editor?.setEditable(!readOnly);
  if (editor) refreshHeadingFold(editor);
  editorHost.classList.toggle('is-readonly', readOnly);
  toolbar?.refresh();
  toast(readOnly ? '只读预览已开启（Ctrl+Alt+R 退出）' : '只读预览已关闭');
}

const lintWiring = createLintWiring({
  getEditor: () => editor,
  host: editorHost,
  flashJumpRange: range => sourceNavigation.flashJumpRange(range),
  postMessage: message => vscode.postMessage(message),
  refreshToolbar: () => toolbar?.refresh(),
});
const lintPanel = lintWiring.panel;

const reviewWiring = createReviewWiring({
  getEditor: () => editor,
  host: editorHost,
  getThreads: () => reviewThreads,
  postMessage: message => vscode.postMessage(message),
  toast,
  posAnchor,
  sourceAnchors: () => documentState.sourceAnchors(),
});
const reviewPanel = reviewWiring.panel;
const reviewUiDeps = reviewWiring.uiDeps;

const metaPanel = createMetaPanel(
  () => documentState.getFrontMatter(),
  (nextFrontMatter, created) => {
    documentState.setFrontMatter(nextFrontMatter);
    if (created && documentState.getBodyPrefix() === '') documentState.setBodyPrefix('\n');
    documentState.invalidateContent();
    sync.markDirty();
    toast('文档属性已保存');
  }
);

// Read-only 时编辑器不再持有输入焦点，窗口级兜底保证快捷键仍能退出预览。
window.addEventListener(
  'keydown',
  event => {
    if (!readOnly) return;
    const binding = lookupBinding(keyName(event));
    if (!binding || binding.label !== '只读预览') return;
    event.preventDefault();
    event.stopPropagation();
    toggleReadOnly();
  },
  true
);

const modes = { focus: false, typewriter: false };
const focusWiring = createEditorFocus({ getEditor: () => editor, host: editorHost, modes });

const hostBridge: HostBridge = createHostBridge({
  getEditor: () => editor,
  caretAnchor,
  requestHost,
  topVisibleFileLine: documentState.topVisibleFileLine,
});

let toolbar: ReturnType<typeof createToolbar>;

const toolbarWiring = createToolbarWiring({
  getEditor: () => editor,
  getToolbar: () => toolbar,
  setToolbar: handle => { toolbar = handle; },
  root: root!,
  editorHost,
  getReadOnly: () => readOnly,
  toggleReadOnly,
  hostBridge,
  refocusEditor: refocusEditorUnlessOverlay,
  spellState,
  setSpellEnabled,
  toast,
  headingNumberingOn,
  setHeadingNumbering,
  fillWidthOn,
  setFillWidth,
  lintPanel,
  getLintIssueCount: () => lintWiring.getIssueCount(),
  reviewPanel,
  metaPanel,
  zoom,
  getState: () => vscode.getState(),
  setState: state => { void vscode.setState(state); },
});


/** Give focus back to the editor after a command unless it opened an overlay. */
function refocusEditorUnlessOverlay(): void {
  if (promptOpen() || contextMenuOpen() || exportDialogOpen() || shortcutDialogOpen()) return;
  editor?.commands.focus();
}

/** 平铺显示开关（按文件记住，默认关）：正文撑满可用宽度，左右留 16px。 */
function fillWidthOn(): boolean {
  return isFillWidthOn(vscode.getState<unknown>());
}

function setFillWidth(on: boolean): void {
  void vscode.setState(mergeState(vscode.getState<unknown>(), { fillWidth: on }));
  applyFillWidth(editorHost, on);
  toolbar?.refresh();
  toast(on ? '平铺显示已开启' : '平铺显示已关闭');
}

/** Right-click menu + export dialog. */

const contextWiring = createContextMenuWiring({
  getEditor: () => editor,
  isReadOnly: () => readOnly,
  getToolbar: () => toolbar,
  reviewUiDeps,
  lintPanel,
  metaPanel,
  reviewPanel,
  toast,
  requestHost,
  topVisibleFileLine: documentState.topVisibleFileLine,
  toggleReadOnly,
  getSpellState: () => spellState,
  persistSpellState,
  refreshToolbar: () => toolbar?.refresh(),
  postShortcuts: shortcuts => vscode.postMessage({ type: 'shortcuts.set', shortcuts }),
});

// 菜单关闭后把键盘还给编辑器：菜单把焦点放在自己身上才收得到 ↑/↓，所以它一
// 消失，焦点就落到 body，之后打字没有任何反应。除非接着弹出了别的浮层（输入框
// /导出对话框），那时焦点应该归那个浮层。
const contextMenu = attachContextMenu(editorHost, contextWiring.items, refocusEditorUnlessOverlay);

reviewWiring.attach();

const spellQuickFix = createSpellQuickFix({
  getEditor: () => editor,
  spellState,
  persistSpellState,
  refreshToolbar: () => toolbar?.refresh(),
  toast,
  caretAnchor,
  posAnchor,
  log: message => vscode.postMessage({ type: 'log', level: 'info', message }),
  showMenu: (x, y, items) => showContextMenu(x, y, items),
});


/** The dialog lives in the webview; every decision is the host's. */
const exportWiring = createExportWiring(message => vscode.postMessage(message));

const editMath = createMathPrompt({ getEditor: () => editor, posAnchor, toast });

editor = createEditor(editorHost, {
  mermaidTheme: options.mermaidTheme,
  mermaidLook: options.mermaidLook,
  headingNumberingEnabled: () => headingNumberingOn(),
  autoPairEnabled: () => options.autoPair,
  shortcuts: options.shortcuts ?? {},
  readOnlyEnabled: () => readOnly,
}, {
  onDocumentChanged: () => {
    // A local edit means the host's next push, if any, is genuinely different.
    documentState.invalidateContent();
    scheduleTableLayout();
    lintWiring.schedule();
    focusWiring.markActiveBlock();
    focusWiring.typewriterScroll();
    sync.markDirty();
    // 查找面板开着时，每次改动都要重算命中：用户就是一边搜一边改。
    // 面板关着时这个调用立刻返回，99% 的会话一分钱不花。
    searchWiring.refresh();
  },
  spellState: readSpellState,
  onLinkClick: href => vscode.postMessage({ type: 'link.open', href }),
  // 双击公式：在公式旁边开输入框改 LaTeX，而不是让用户删掉重打。输入框留在
  // 渲染层，位置才跟着公式走（与链接、表格控制条同一条原则）。
  onMathEdit: (kind, latex, pos) => editMath(kind, latex, pos),
  onBeforeBlockDelete: () => rememberPreDeleteAnchor(editor),
  onRenderError: (kind, source, message) =>
    vscode.postMessage({
      type: 'log',
      level: 'warn',
      message: `${kind} 渲染失败: ${message} :: ${source.slice(0, 60)}`,
    }),
  onPasteWarning: warning =>
    vscode.postMessage({ type: 'log', level: 'warn', message: warning }),
  host: hostBridge,
  toggleFocusMode: () => {
    modes.focus = !modes.focus;
    editorHost.classList.toggle('is-focus-mode', modes.focus);
    focusWiring.markActiveBlock();
    toast(modes.focus ? '专注模式已开启：只突出当前段落，其余变淡' : '专注模式已关闭');
  },
  toggleTypewriterMode: () => {
    modes.typewriter = !modes.typewriter;
    editorHost.classList.toggle('is-typewriter-mode', modes.typewriter);
    focusWiring.typewriterScroll();
    toast(modes.typewriter ? '打字机模式已开启：当前段落保持在编辑区中间' : '打字机模式已关闭');
  },
  toggleToolbar: () => toolbar?.toggle(),
  toggleReadOnly: () => toggleReadOnly(),
  isReadOnly: () => readOnly,
});

editor.on('selectionUpdate', persistPresentationState);
editor.on('transaction', persistPresentationState);
// 撤销/重做后，把刚改动的那一段居中并闪一下高亮。挂在事务上而不是挂在
// Ctrl+Z 的 keydown 上：菜单、命令面板、系统「撤销」输入法事件走的都是
// prosemirror-history 的同一个命令，事务是它们唯一的共同落点。
editor.on('transaction', ({ transaction }) => {
  if (!isHistoryTransaction(transaction)) return;
  undoFeedback.show(transaction);
});
// 编辑器就绪后再建工具栏：SHORTCUT_BINDINGS / editor 都已初始化（模块提升顺序，
// 见 buildToolbarGroups 注释），避免加载期 "Cannot read properties of undefined"。
toolbarWiring.setup();
// 平铺显示状态（按文件记住）：渲染器重建后、第一次渲染前恢复，按钮与版式一起就位。
applyFillWidth(editorHost, fillWidthOn());
// 格式化工具栏的激活态跟随当前选区：光标进了加粗段，按钮就点亮。
// 同一帧内的多次 transaction / selectionUpdate 合并成一次 refresh。
let toolbarRefreshFrame: number | undefined;
function scheduleToolbarRefresh(): void {
  if (toolbarRefreshFrame !== undefined) return;
  toolbarRefreshFrame = requestAnimationFrame(() => {
    toolbarRefreshFrame = undefined;
    toolbar?.refresh();
  });
}
editor.on('selectionUpdate', scheduleToolbarRefresh);
editor.on('transaction', scheduleToolbarRefresh);
// 字数统计：正文或选区变了都重算（宿主自己按文档变化刷新行数）。
editor.on('transaction', ({ transaction }) => {
  if (transaction.docChanged || transaction.selectionSet) scheduleStats();
});

sync = new DocumentSyncController(
  viewGeneration,
  serialize,
  message => vscode.postMessage(message),
  showOutOfSync,
  () => vscode.postMessage({ type: 'save.request', requestId: `save-${Date.now()}` })
);

// 图片粘贴/拖拽：渲染层读不出写不了，所以这里只负责把字节和落点交给宿主，
// 等 image.saved 回来再插节点。整块自成一体，见 imagePipeline.ts。
const imagePipeline = createImagePipeline({
  editor: () => editor,
  post: message => vscode.postMessage(message),
  outOfSync: showOutOfSync,
});
imagePipeline.attach();

// ------------------------------------------------------------------ messages

const messageWiring = createMessageWiring({
  getOptions: () => options,
  setOptions: next => { options = next; },
  getDocumentVersion: () => documentVersion,
  setDocumentVersion: version => { documentVersion = version; },
  getReviewThreads: () => reviewThreads,
  setReviewThreads: threads => { reviewThreads = threads; },
  applyTypography,
  applySpellOptions,
  applyHeadingNumbering,
  applyFillWidth: () => applyFillWidth(editorHost, fillWidthOn()),
  refreshToolbar: () => toolbar?.refresh(),
  rebuildToolbar: () => toolbarWiring.rebuild(),
  restorePresentationState,
  scheduleLint: () => lintWiring.schedule(),
  scheduleStats,
  showLossReport: report => renderLossReport(report, banner, documentState.topVisibleFileLine, message => vscode.postMessage(message)),
  revealHeading: sourceNavigation.revealHeading,
  revealSourceLine: sourceNavigation.revealSourceLine,
  runSpellingQuickFix: spellQuickFix.run,
  openLintPanel: () => lintPanel.open(),
  resolveLintPaths: (requestId, missing) => lintWiring.resolvePaths(requestId, missing),
  sync,
  documentState,
  viewportReporter,
  metaPanel,
  reviewPanel,
  reviewWiring,
  lintWiring,
  imagePipeline,
  exportWiring,
  contextMenu,
  getSelfTestDeps: () => selfTestDeps,
  setResourceBase,
  configureShortcuts,
  log: (level, message) => vscode.postMessage({ type: 'log', level, message }),
  closePrompt,
  openExportDialog,
  updateExportDialog,
  setExportDialogBusy,
  setExportDialogProgress,
  reportExportDialog,
  onReviewSync: threads => {
    reviewThreads = threads;
    if (editor) setReviewThreads(editor, reviewThreads);
    if (isReviewPopoverOpen()) closeReviewPopover();
    reviewPanel.refresh();
  },
  closeReviewPopover,
  isReviewPopoverOpen,
  onDocumentVersion: version => { documentVersion = version; },
  onSaveFlushed: requestId => vscode.postMessage({ type: 'save.flushed', requestId }),
  syncTableLayout: () => syncTableLayout(editorHost),
});

window.addEventListener('message', event => {
  messageWiring.handle(event.data as HostToWebview);
});

vscode.postMessage({ type: 'ready', protocolVersion: PROTOCOL_VERSION, viewGeneration });
// 上次在本文件里切过「编号」按钮的话，把覆盖值告诉宿主，大纲才不会还按全局设置算。
const restoredHeadingNumbering = headingNumberingOverride();
if (restoredHeadingNumbering !== undefined) {
  vscode.postMessage({ type: 'headingNumbering.set', enabled: restoredHeadingNumbering === 'auto' });
}

// ------------------------------------------------------------- self-tests
//
// The three renderer self-tests live in `selfTests.ts`. They are integration-test
// machinery, not product code: the product never calls them, only the host's
// self-test commands do (see `provider.runSelfTest`). They receive what they need
// from here rather than importing this module, so nothing in `main.ts` has to
// become an export just for the tests.
const selfTestDeps: SelfTestDeps = {
  post: message => vscode.postMessage(message),
  get options() {
    return options;
  },
  host: hostBridge,
};

// ------------------------------------------------------------- keyboard rules

attachGlobalKeyboard({
  sync,
  searchWiring,
  runSpellingQuickFix: spellQuickFix.run,
  log: message => vscode.postMessage({ type: 'log', level: 'info', message }),
});

attachEditorUndoKeys(editor);


/** Teardown: flush pending edits before the frame is destroyed. */
window.addEventListener('beforeunload', () => {
  const teardown = sync.pendingForTeardown();
  if (!teardown) return;
  vscode.postMessage({
    type: 'edit',
    protocolVersion: PROTOCOL_VERSION,
    editId: `teardown-${teardown.localRevision}`,
    viewGeneration,
    localRevision: teardown.localRevision,
    baseDocumentVersion: teardown.baseDocumentVersion,
    content: teardown.content,
    editReason: 'save-policy',
  });
});

/** On blur / hidden visibility, flush debounced keystrokes into the shared TextDocument immediately. */
const flushOnLeaving = (): void => {
  sync.flushForHost(() => {});
};
window.addEventListener('blur', flushOnLeaving);
// `pagehide` fires on navigation/teardown as well as on hide, and unlike
// `beforeunload` it is still delivered when the frame is being frozen - the
// debounce window is the one place content can be lost, so it gets two nets.
window.addEventListener('pagehide', flushOnLeaving);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flushOnLeaving();
});
