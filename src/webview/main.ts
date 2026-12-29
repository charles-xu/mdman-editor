import 'katex/dist/katex.min.css';
import './theme.css';
import type { Editor } from '@tiptap/core';
import { hasPreDeleteAnchor, rememberPreDeleteAnchor, undoRestoringAnchor } from './undoAnchor';
import { createEditor, markdownForSelection, refreshHeadingNumbers } from './editor';
import { DocumentSyncController } from './syncController';
import { joinFrontMatter, linesAboveBody, splitFrontMatter } from './frontmatter';
import {
  clampSelection,
  isRestorable,
  makePresentationState,
  mergeState,
  parsePresentationState,
} from './presentationState';
import { setResourceBase } from './extensions/image';
import { scrollBlockToCenter } from './scrollBlockToCenter';
import { undoChangeFromTransaction, blockPosAt } from './undoHighlight';
import { applyExternalContent } from './externalContent';
import { applyExternalUpdate } from './externalUpdate';
import { foldAllHeadings, unfoldAllHeadings, refreshHeadingFold } from './extensions/headingFold';
import { mapBlocksToSourceLines, normalizeForAnchor, blockSearchText } from './sourceAnchor';
import { createSearchBridge } from './searchBridge';
import { insertPlainText } from './plainPaste';
import { EXAMPLE_BLOCK_MATH, insertBlockMath } from './extensions/math';
import { createViewportReporter } from './viewportReporter';
import { setUndoFlash, setJumpFlash } from './extensions/searchHighlight';
import { orderReviewThreads, setReviewThreads } from './review';
import { closeReviewPopover, isReviewPopoverOpen } from './reviewPopover';
import { addReviewAtSelection, attachReviewPopover, revealReviewThread } from './reviewUi';
import { flashTarget } from './revealFeedback';
import { isHistoryTransaction } from '@tiptap/pm/history';
import { PROTOCOL_VERSION, type EditorOptions, type ExportDialogAction, type HostRequestMessage, type HostToWebview, type LossReportDto, type ReviewThreadDto } from '../shared/protocol';
import type { HostBridge } from './shortcuts';
import { SHORTCUT_BINDINGS, bindingId, configureShortcuts, keyName, lookupBinding, shortcutLabelFor } from './shortcuts';
import { openShortcutDialog, shortcutDialogOpen } from './shortcutDialog';
import { attachContextMenu, contextMenuOpen, showContextMenu, type ContextMenuItem } from './contextMenu';
import { closePrompt, promptOpen, showPrompt } from './anchoredPrompt';
import { selectTableCellAt, setCsvExportHandler, tableMenuItems } from './extensions/tableControls';
import { syncTableLayout } from './tableSticky';
import { runLint, type LintIssue } from './lint';
import { createLintPanel } from './lintPanel';
import { createReviewPanel } from './reviewPanel';
import { createMetaPanel } from './metaPanel';
import { createToolbar, type ToolbarButton, type ToolbarGroup } from './toolbar';
import { TOOLBAR_ICONS } from './toolbarIcons';
import {
  DEFAULT_SPELL_STATE,
  dictionaryLoaded,
  dispatchSpellRefresh,
  loadDictionary,
  misspellingAt,
  replaceMisspelling,
  setUserWords,
  spellEnabled,
  type SpellState,
} from './extensions/spellcheck';
import { MAX_ZOOM, MIN_ZOOM, stepZoom, zoomLabel } from './zoom';
import { createZoomController } from './zoomController';
import {
  exportDialogOpen,
  openExportDialog,
  reportExportDialog,
  setExportDialogBusy,
  setExportDialogProgress,
  updateExportDialog,
  type ExportDialogBridge,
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

let frontMatter: string | null = null;
let bodyPrefix = '';
let documentVersion = 0;
/** The exact content the renderer currently holds, as delivered by the host. */
let lastKnownContent: string | null = null;
/**
 * The file's BODY bytes as the host last saw them, the basis for the block ->
 * source-line map. Front matter is split off so line numbers stay body-relative.
 */
let basisBody: string | null = null;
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

/**
 * Source line (1-based, BODY-relative) at the top of the rich view, interpolated
 * inside the block that is there; source mode opens the raw pane at this line.
 */
function topVisibleSourceLine(): number | undefined {
  if (!editor) return undefined;
  const lines = sourceAnchors();
  if (!lines || lines.length === 0) return undefined;
  const hostRect = editorHost.getBoundingClientRect();
  if (hostRect.height <= 0) return undefined;
  // Sample INSIDE the content, not one pixel below the host's top edge. The host
  // carries 1.5rem of top padding, so at scrollTop 0 that probe point lands in
  // empty padding where `posAtCoords` returns null - the document's first block
  // was therefore never reported at all. Measured: the very top reported
  // nothing, so the outline never highlighted the first chapter and the source
  // pane stayed wherever it had been.
  const contentRect = (editor.view.dom as HTMLElement).getBoundingClientRect();
  const probeTop = Math.max(hostRect.top + 1, contentRect.top + 1);
  // 探针取内容根的横向中心，而不是写死的 820 窄栏中心：平铺模式下正文撑满
  // 可用宽度，820 中心会偏到左半边，那一处的 `posAtCoords` 可能落在段落之外。
  const probeLeft = contentRect.width > 0
    ? contentRect.left + contentRect.width / 2
    : hostRect.left + Math.min(hostRect.width, 820) / 2;
  const pos = editor.view.posAtCoords({
    left: probeLeft,
    top: probeTop,
  })?.pos;
  if (pos === undefined) return undefined;
  const { doc } = editor.state;
  const $pos = doc.resolve(pos);
  // Top-level block containing that position; the doc itself resolves to depth
  // 0 with no block index, so ask for the child at the resolved offset.
  let blockIndex = $pos.index(0);
  if ($pos.depth === 0 && doc.childCount > 0) {
    blockIndex = Math.min(blockIndex, doc.childCount - 1);
  }
  const line = lines[blockIndex];
  if (!(line > 0)) return undefined;

  // Where the block's DOM starts. `before(1)` is the position just ahead of the
  // top-level node; at depth 0 the resolved position already is that boundary.
  const blockPos = $pos.depth >= 1 ? $pos.before(1) : pos;
  const dom = editor.view.nodeDOM(blockPos) as HTMLElement | null;
  if (!dom || dom.nodeType !== Node.ELEMENT_NODE) return line;
  const rect = dom.getBoundingClientRect();
  const next = lines[blockIndex + 1];
  // Nothing to interpolate toward: the last block, a degenerate rect (a NodeView
  // that has not laid out yet), or a block whose neighbour starts on the same
  // line. All three mean "the block's own first line is the whole answer".
  if (next === undefined || next <= line || rect.height <= 0) return line;
  const fraction = Math.min(1, Math.max(0, (probeTop - rect.top) / rect.height));
  return line + fraction * (next - line);
}

/** Line cache keyed on the ProseMirror document; selection-only transactions reuse it. */
let anchorCache: { doc: unknown; lines: number[] } | null = null;

/** Refresh the map's basis: the file body exactly as the host last saw it. */
function setAnchorBasis(content: string): void {
  const { body } = splitFrontMatter(content);
  if (body === basisBody) return;
  basisBody = body;
  anchorCache = null;
}

function sourceAnchors(): number[] | null {
  if (!editor) return null;
  const doc = editor.state.doc;
  if (anchorCache && anchorCache.doc === doc) return anchorCache.lines;

  // The FILE's bytes, not our own serialization. The answers below are handed
  // to the host as file lines, so the map has to be built over the bytes the
  // source pane is showing; `getMarkdown()` re-spaces tables and adds a blank
  // line around each one, which parked the pane 13 lines away on the README and
  // 110 on a 99-table spec (`npm run probe:precision`). The fallback covers the
  // window before the host has pushed anything.
  let body = basisBody;
  if (body === null) {
    try {
      body = editor.getMarkdown();
    } catch {
      return null;
    }
  }
  // One entry per top-level node, empty paragraphs included: the returned array
  // is indexed by block index, so skipping a node would shift the mapping.
  const texts: string[] = [];
  const types: string[] = [];
  doc.forEach(node => {
    texts.push(blockSearchText(node));
    types.push(node.type.name);
  });
  const lines = mapBlocksToSourceLines(body, texts, types).map(line => line + 1);
  anchorCache = { doc, lines };
  return lines;
}

function applyContent(content: string, external = false): void {
  // Any rebuild replaces the document object, so the block->line map is stale.
  anchorCache = null;
  // Split once and use it twice: the map's basis and the document come from the
  // same bytes. Doing it before the guard below is deliberate - this content IS
  // the file's bytes as the host holds them, so the basis is refreshed whether or
  // not the document itself is rebuilt.
  const split = splitFrontMatter(content);
  basisBody = split.body;
  // Do not rebuild the document when the content is what we already hold.
  // `setContent` destroys every NodeView - mermaid diagrams, tables, images -
  // and each destruction costs a full re-render. Measured in the real webview:
  // one inserted diagram produced THREE NodeView instances in a row, and the one
  // that was actually in the DOM had not rendered yet, so the user saw a blank
  // block. This guard is the renderer-side half of the same principle the host
  // uses: if nothing changed, touch nothing.
  if (content === lastKnownContent) return;
  lastKnownContent = content;

  frontMatter = split.frontMatter;
  bodyPrefix = split.bodyPrefix;

  // Host-owned content must NOT enter the renderer's undo stack; see
  // externalContent.ts for the measurement that proved it.
  if (external) {
    const update = applyExternalUpdate(editor, split.body);
    if (update.changed && update.changedCount > 0) {
      toast(`外部更新：已更新 ${update.changedCount} 块`);
    }
  } else {
    applyExternalContent(editor, split.body);
  }
}

// ------------------------------------------------------- presentation state

const zoom = createZoomController({
  storage: vscode,
  host: editorHost,
  getEditor: () => editor,
  onChange: () => toolbar?.refresh(),
});

/** Only selection + scroll may be persisted, and only for the current document version. */
let stateTimer: number | undefined;
let lastStateWrite = 0;
const STATE_PERSIST_INTERVAL_MS = 150;

function writePresentationState(): void {
  if (!editor) return;
  const { from, to } = editor.state.selection;
  // 合并写入，不整体覆盖：同一条 state 里还放着拼写忽略词、工具栏折叠状态与
  // 缩放档位。整体覆盖会让「滚动一下」把其他设置悄悄清空。
  void vscode.setState(
    mergeState(
      vscode.getState<unknown>(),
      makePresentationState(documentVersion, { from, to }, editorHost.scrollTop)
    )
  );
}

/** 滚动/选区变化频繁触发：节流到 ~150ms 一次，尾调用保证最终状态落盘。 */
function persistPresentationState(): void {
  const now = Date.now();
  const elapsed = now - lastStateWrite;
  if (elapsed >= STATE_PERSIST_INTERVAL_MS) {
    lastStateWrite = now;
    if (stateTimer !== undefined) {
      window.clearTimeout(stateTimer);
      stateTimer = undefined;
    }
    writePresentationState();
    return;
  }
  if (stateTimer !== undefined) return;
  stateTimer = window.setTimeout(() => {
    stateTimer = undefined;
    lastStateWrite = Date.now();
    writePresentationState();
  }, STATE_PERSIST_INTERVAL_MS - elapsed);
}

function flushPresentationState(): void {
  if (stateTimer !== undefined) {
    window.clearTimeout(stateTimer);
    stateTimer = undefined;
  }
  lastStateWrite = Date.now();
  writePresentationState();
}

function restorePresentationState(): void {
  const parsed = parsePresentationState(vscode.getState<unknown>());
  if (!parsed) return;
  if (!isRestorable(parsed, documentVersion)) return;
  editor.commands.setTextSelection(clampSelection(parsed.selection, editor.state.doc.content.size));
  // A second correction on the next frame: images, mermaid and KaTeX resize the
  // document after the first layout pass.
  requestAnimationFrame(() => {
    editorHost.scrollTop = parsed.scrollTop;
  });
  editorHost.scrollTop = parsed.scrollTop;
}

editorHost.addEventListener('scroll', persistPresentationState, { passive: true });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flushPresentationState();
});
window.addEventListener('pagehide', flushPresentationState);

let tableLayoutTimer: number | undefined;
function scheduleTableLayout(): void {
  if (tableLayoutTimer !== undefined) return;
  tableLayoutTimer = window.setTimeout(() => {
    tableLayoutTimer = undefined;
    syncTableLayout(editorHost);
  }, 120);
}
window.addEventListener('resize', scheduleTableLayout);

/** Body line -> file line (adds the front matter line count). */
function fileLineOf(bodyLine: number): number {
  return Math.round(bodyLine + linesAboveBody(frontMatter, bodyPrefix));
}

/** The block at the top of the rich view, as a 1-based FILE line. */
function topVisibleFileLine(): number | undefined {
  const bodyLine = topVisibleSourceLine();
  return bodyLine === undefined ? undefined : fileLineOf(bodyLine);
}

const viewportReporter = createViewportReporter({
  host: editorHost,
  currentLine: topVisibleFileLine,
  post: line => vscode.postMessage({ type: 'viewport.line', line }),
});

// ---------------------------------------------------------------- loss guard

function showLossReport(report: LossReportDto): void {
  if (report.total === 0) return;
  banner.hidden = false;
  banner.classList.add('is-warning');
  banner.textContent = '';
  const text = document.createElement('span');
  text.textContent = `此文档含富文本视图无法保留的行内 HTML：${report.summary}。编辑所在块时会被丢弃。`;
  const action = document.createElement('button');
  action.type = 'button';
  action.textContent = '打开原始源码';
  action.addEventListener('click', () => {
    vscode.postMessage({
      type: 'source.open',
      // Both are FILE lines: the finding was computed host-side over the whole
      // document, and `topVisibleFileLine` converts the viewport's body line.
      line: report.findings[0]?.line ?? topVisibleFileLine(),
    });
  });
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'mle-banner-dismiss';
  dismiss.textContent = '知道了';
  dismiss.addEventListener('click', () => {
    banner.hidden = true;
    banner.classList.remove('is-warning');
  });
  banner.append(text, action, dismiss);
}

function serialize(): string {
  return joinFrontMatter(frontMatter, editor.getMarkdown(), bodyPrefix);
}

/** Jump to a heading chosen in the outline tree, disambiguated by the host's 0-based line. */
function revealHeading(text: string, level: number, line?: number): void {
  const wanted = normalizeForAnchor(text);
  const lines = sourceAnchors();
  const bodyLine = line === undefined ? undefined : line + 1 - linesAboveBody(frontMatter, bodyPrefix);
  let target = -1;
  let bestDistance = Infinity;
  let index = 0;
  editor.state.doc.forEach((node, offset) => {
    if (
      node.type.name === 'heading' &&
      Number(node.attrs.level) === level &&
      normalizeForAnchor(node.textContent) === wanted
    ) {
      const distance = bodyLine !== undefined && lines ? Math.abs((lines[index] ?? bodyLine) - bodyLine) : 0;
      if (target < 0 || distance < bestDistance) {
        target = offset;
        bestDistance = distance;
      }
    }
    index += 1;
  });
  if (target < 0) {
    if (line !== undefined) revealSourceLine(line + 1, true);
    return;
  }
  // `scrollIntoView: false` 是必需的：tiptap 的 `focus()` 会在下一帧的 rAF 里再跑
  // 一次 `view.scrollIntoView()`（最近边缘对齐），它晚于下面的居中执行，会把刚
  // 居中好的标题拉回视口边缘。
  editor.chain().focus(null, { scrollIntoView: false }).setTextSelection(target + 1).run();
  // 先清掉精确范围（可能派发一次 decoration 事务），再取 DOM 加块高亮；
  // 否则 decoration 更新可能替换节点 DOM，让 class 加在旧节点上。
  flashJumpRange(null);
  const dom = editor.view.nodeDOM(target) as HTMLElement | null;
  scrollBlockToCenter(editorHost, dom);
  flashTarget(dom);
}

/** 撤销操作后把改动段滚到视口正中并闪一下高亮（装饰，不进 Markdown / 撤销栈）。 */
let undoFlashTimer: number | undefined;

function showUndoChange(transaction: Parameters<typeof undoChangeFromTransaction>[0]): void {
  const change = undoChangeFromTransaction(transaction);
  if (!change) return;
  flashJumpRange(null);
  setUndoFlash(editor.view, [change]);
  // decoration 事务可能替换节点 DOM：先派发，再取 DOM 做块高亮与居中。
  const blockPos = blockPosAt(editor.state.doc, change.from);
  const block = editor.view.nodeDOM(blockPos) as HTMLElement | null;
  scrollBlockToCenter(editorHost, block, 'auto');
  if (undoFlashTimer !== undefined) window.clearTimeout(undoFlashTimer);
  undoFlashTimer = window.setTimeout(() => {
    undoFlashTimer = undefined;
    if (editor) setUndoFlash(editor.view, []);
  }, 2200);
}

/* 查找 / 替换面板（Ctrl+F / Ctrl+H）：画在 webview 里，位置由 searchPanel.place() 计算。 */

const searchBridge = createSearchBridge(() => editor, editorHost);


/**
 * Scroll the rich view to a 1-based FILE line. `highlight` = target jump
 * (center + flash); false = source-pane scroll sync (align block top only).
 */
function revealSourceLine(fileLine: number, highlight = false): void {
  // The host speaks file lines; the block map below counts body lines.
  const spot = sourceLineToSpot(fileLine - linesAboveBody(frontMatter, bodyPrefix));
  if (!spot) return;
  if (highlight) flashJumpRange(null);
  const dom = editor.view.nodeDOM(spot.pos) as HTMLElement | null;
  if (!dom || dom.nodeType !== Node.ELEMENT_NODE) return;
  if (highlight) {
    scrollBlockToCenter(editorHost, dom);
    flashTarget(dom);
    return;
  }
  const hostRect = editorHost.getBoundingClientRect();
  const rect = dom.getBoundingClientRect();
  editorHost.scrollTop += rect.top - hostRect.top + spot.fraction * rect.height;
}

let jumpFlashTimer: number | undefined;
function flashJumpRange(range: { from: number; to: number } | null): void {
  if (jumpFlashTimer !== undefined) {
    window.clearTimeout(jumpFlashTimer);
    jumpFlashTimer = undefined;
  }
  if (!editor) return;
  setJumpFlash(editor.view, range && range.to > range.from ? [range] : []);
  if (!range || range.to <= range.from) return;
  jumpFlashTimer = window.setTimeout(() => {
    jumpFlashTimer = undefined;
    if (editor) setJumpFlash(editor.view, []);
  }, 2000);
}

/** ProseMirror position of the top-level block holding source line `line` + fraction into it. */
function sourceLineToSpot(line: number): { pos: number; fraction: number } | null {
  const lines = sourceAnchors();
  if (!lines) return null;
  let found = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index] <= line) found = index;
    else break;
  }
  if (found < 0) return null;
  const next = lines[found + 1];
  const span = next === undefined ? 0 : next - lines[found];
  const fraction = span > 0 ? Math.min(1, Math.max(0, (line - lines[found]) / span)) : 0;
  let position: number | null = null;
  let index = 0;
  editor.state.doc.forEach((_node, offset) => {
    if (index === found) position = offset;
    index += 1;
  });
  return position === null ? null : { pos: position, fraction };
}

function showOutOfSync(detail: string): void {
  banner.hidden = false;
  banner.textContent = `${detail} Reload the editor to resynchronize.`;
}

/** Transient feedback anchored where the user is looking (banner is for persistent errors). */
let toastEl: HTMLDivElement | null = null;
let toastTimer: number | undefined;
function toast(message: string, anchor?: { x: number; y: number }, ms = 1800): void {
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.className = 'mle-toast';
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = message;
  toastEl.classList.add('is-visible');
  if (anchor) {
    // Measure first (text differs per call), then clamp into the viewport.
    const rect = toastEl.getBoundingClientRect();
    const pad = 8;
    const left = Math.max(pad, Math.min(anchor.x, window.innerWidth - rect.width - pad));
    const below = anchor.y + 8;
    const top = below + rect.height + pad <= window.innerHeight
      ? below
      : Math.max(pad, anchor.y - rect.height - 8);
    toastEl.classList.add('is-anchored');
    toastEl.style.left = `${left}px`;
    toastEl.style.top = `${top}px`;
    toastEl.style.transform = 'none';
    toastEl.style.bottom = 'auto';
  } else {
    toastEl.classList.remove('is-anchored');
    toastEl.style.left = '';
    toastEl.style.top = '';
    toastEl.style.transform = '';
    toastEl.style.bottom = '';
  }
  if (toastTimer !== undefined) clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl?.classList.remove('is-visible'), ms);
}

/** Caret position in viewport coordinates, or null when the caret is off-screen. */
function caretAnchor(): { x: number; y: number } | null {
  if (!editor) return null;
  return posAnchor(editor.state.selection.from);
}

/** Viewport coordinates of an arbitrary document position, or null. */
function posAnchor(pos: number): { x: number; y: number } | null {
  if (!editor) return null;
  try {
    const coords = editor.view.coordsAtPos(pos);
    // jsdom has no layout, so coordsAtPos returns zeros there; treat a
    // zero-sized anchor as "unknown" rather than parking UI at 0,0.
    if (!coords || (coords.left === 0 && coords.top === 0 && coords.bottom === 0)) return null;
    return { x: coords.left, y: coords.bottom };
  } catch {
    return null;
  }
}

/** Requests that genuinely need the host (native dialog / workbench command). */
type HostRequest = HostRequestMessage['request'];

function requestHost(request: HostRequest, line?: number): void {
  vscode.postMessage(line === undefined ? { type: 'host.request', request } : { type: 'host.request', request, line });
}

setCsvExportHandler(csv => vscode.postMessage({ type: 'host.request', request: 'exportCsv', csv }));

const modes = { focus: false, typewriter: false };
let readOnly = false;

function toggleReadOnly(): void {
  readOnly = !readOnly;
  editor?.setEditable(!readOnly);
  if (editor) refreshHeadingFold(editor);
  editorHost.classList.toggle('is-readonly', readOnly);
  toolbar?.refresh();
  toast(readOnly ? '只读预览已开启（Ctrl+Alt+R 退出）' : '只读预览已关闭');
}

let lintIssueCount = 0;
let lintTimer: number | undefined;

const BLOCK_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'TD', 'TH', 'TR', 'BLOCKQUOTE', 'PRE']);
function isBlockTarget(el: HTMLElement): boolean {
  return BLOCK_TAGS.has(el.tagName) || el.classList.contains('mle-diagram-wrap') || el.classList.contains('tableWrapper');
}

/** Nearest visible block element around a document position (works inside lists/tables). */
function blockDomAt(pos: number): HTMLElement | null {
  if (!editor) return null;
  try {
    const { node } = editor.view.domAtPos(pos);
    let el: HTMLElement | null = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
    while (el && el !== editor.view.dom) {
      if (isBlockTarget(el)) return el;
      el = el.parentElement;
    }
  } catch {
    // fall through to top-level fallback
  }
  const blockPos = blockPosAt(editor.state.doc, pos);
  return editor.view.nodeDOM(blockPos) as HTMLElement | null;
}

function jumpToIssue(issue: LintIssue): void {
  if (!editor) return;
  const from = issue.from ?? issue.pos;
  const to = issue.to ?? from;
  // 先派发精确范围 decoration，再取目标 DOM：避免 decoration 更新替换节点后
  // 把 class 加到旧节点上（表现为块高亮完全看不到）。
  if (issue.inline && to > from) flashJumpRange({ from, to });
  else flashJumpRange(null);
  let target: HTMLElement | null = null;
  if (!issue.inline) {
    const exactDom = editor.view.nodeDOM(from) as HTMLElement | null;
    // 只接受块级目标（含表格行）；标题带加粗/链接时 nodeDOM 可能返回内联
    // <strong>/<a>，直接用会把 overlay 缩成一小段，必须退回最近块级元素。
    if (exactDom && exactDom.nodeType === Node.ELEMENT_NODE && isBlockTarget(exactDom)) target = exactDom;
  }
  if (!target) target = blockDomAt(from);
  if (target && target.nodeType === Node.ELEMENT_NODE) {
    scrollBlockToCenter(editorHost, target);
    flashTarget(target);
  }
}

const lintPathWaiters = new Map<string, (missing: string[]) => void>();

function checkMissingPaths(paths: string[]): Promise<string[]> {
  return new Promise(resolve => {
    const id = `lint-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    lintPathWaiters.set(id, resolve);
    vscode.postMessage({ type: 'lint.checkPaths', requestId: id, paths });
    window.setTimeout(() => {
      if (lintPathWaiters.delete(id)) resolve([]);
    }, 3000);
  });
}

const lintPanel = createLintPanel(() => editor, jumpToIssue, checkMissingPaths);
const reviewUiDeps = {
  getEditor: () => editor,
  host: editorHost,
  getThreads: () => reviewThreads,
  postMessage: (message: unknown) => vscode.postMessage(message),
  toast,
  posAnchor,
  sourceAnchors,
};

const reviewPanel = createReviewPanel(
  () => (editor ? orderReviewThreads(editor.state.doc, reviewThreads) : reviewThreads.slice()),
  {
  jump: id => revealReviewThread(reviewUiDeps, id),
  reply: (id, body) => vscode.postMessage({ type: 'review.reply', id, body }),
  edit: (threadId, commentId, body) => vscode.postMessage({ type: 'review.edit', threadId, commentId, body }),
  resolve: id => vscode.postMessage({ type: 'review.resolve', id }),
  remove: id => vscode.postMessage({ type: 'review.delete', id }),
  }
);

const metaPanel = createMetaPanel(
  () => frontMatter,
  (nextFrontMatter, created) => {
    frontMatter = nextFrontMatter;
    if (created && bodyPrefix === '') bodyPrefix = '\n';
    lastKnownContent = null;
    sync.markDirty();
    toast('文档属性已保存');
  }
);

function scheduleLint(): void {
  if (lintTimer !== undefined) window.clearTimeout(lintTimer);
  lintTimer = window.setTimeout(() => {
    lintTimer = undefined;
    if (!editor) return;
    lintIssueCount = runLint(editor).length;
    if (lintPanel.isOpen()) lintPanel.refresh();
    toolbar?.refresh();
  }, 500);
}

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

/** Focus mode marks the caret's block with data-mle-active (cheaper than :has(caret)). */
function markActiveBlock(): void {
  const previous = editorHost.querySelector('[data-mle-active]');
  previous?.removeAttribute('data-mle-active');
  if (!modes.focus) return;
  const { $from } = editor.state.selection;
  if ($from.depth === 0) return;
  const dom = editor.view.nodeDOM($from.before(1)) as HTMLElement | null;
  if (dom?.nodeType === Node.ELEMENT_NODE) dom.setAttribute('data-mle-active', 'true');
}

function typewriterScroll(): void {
  if (!modes.typewriter) return;
  const { $from } = editor.state.selection;
  const dom = editor.view.nodeDOM($from.before(1)) as HTMLElement | null;
  if (!dom || dom.nodeType !== Node.ELEMENT_NODE) return;
  const rect = (dom as HTMLElement).getBoundingClientRect();
  const container = editorHost.getBoundingClientRect();
  const middle = container.top + container.height / 2;
  if (rect.top < middle - 40 || rect.bottom > middle + 40) {
    editorHost.scrollTop += rect.top - middle + rect.height / 2;
  }
}

const hostBridge: HostBridge = {
  // Ctrl+K / 工具栏「超链接」：输入框画在光标旁边，而不是交给宿主的
  // showInputBox——那个框出现在窗口最顶端，跟用户正在看的光标隔着一整个
  // 编辑器，用户得满屏找它。请求宿主只是最后一步（生成链接标记），
  // 输入这一步留在渲染层，位置才可控。
  editLink: () => {
    const anchor = caretAnchor() ?? { x: window.innerWidth / 2, y: 80 };
    showPrompt({
      x: anchor.x,
      y: anchor.y,
      label: '链接地址',
      placeholder: 'https://example.com 或相对路径',
      value: currentLinkHref(),
      onSubmit: href => applyLink(href.length > 0 ? href : null),
      onCancel: () => editor?.commands.focus(),
    });
  },
  insertImage: () => requestHost('insertImage'),
  // Ctrl+/ 传的不是行号而是「当前视口顶部那一块对应的源码行」：宿主打不开
  // 富文本视图的内部结构，只有渲染层知道用户正看着哪一块。打开后在同一个
  // 位置显示源码，用户不用再满文件找自己刚才读到哪。
  toggleSourceMode: () => requestHost('toggleSourceMode', topVisibleFileLine()),
  toggleSidebar: () => requestHost('toggleSidebar'),
};

/** Existing href when the caret already sits in a link, so Ctrl+K edits it
 * instead of silently replacing it with a blank field. */
function currentLinkHref(): string {
  if (!editor) return '';
  const attrs = editor.getAttributes('link') as { href?: string };
  return attrs.href ?? '';
}

/* ------------------------------------------------------------------ *
 * Formatting toolbar.
 * ------------------------------------------------------------------ */

/** Top formatting toolbar: buttons share the Binding entries with the keyboard. */
function buildToolbarGroups(): ToolbarGroup[] {
  return [
    {
      name: '格式',
      buttons: tbList(['Mod+B', 'Mod+I', 'Mod+U', 'Alt+Shift+5', 'Mod+Shift+`', 'Mod+\\']),
    },
    {
      name: '段落',
      buttons: [
        tbHeading(1), tbHeading(2), tbHeading(3),
        ...tbList(['Mod+0', 'Mod+Shift+Q']),
      ],
    },
    {
      name: '列表',
      buttons: tbList(['Mod+Shift+]', 'Mod+Shift+[', 'Mod+Shift+X']),
    },
    {
      name: '插入',
      buttons: [
        ...tbList(['Mod+K', 'Mod+Shift+I', 'Mod+T', 'Mod+Shift+K']),
        tbFormula(),
        ...tbList(['Mod+Shift+M', 'Mod+Shift+U']),
        tbPageBreak(),
      ],
    },
    {
      name: '视图',
      buttons: [tbSpell(), tbHeadingNumbering(), tbFillWidth(), tbMeta(), tbReadOnly(), tbLint(), tbReviewPanel(), tbZoomOut(), tbZoomLevel(), tbZoomIn()],
    },
  ];
}

/** 各格式按钮的激活态检查：键名 → isActive 测试。 */
const ACTIVE_BY_BINDING: Record<string, () => boolean> = {
  'Mod+B': () => editor?.isActive('bold') ?? false,
  'Mod+I': () => editor?.isActive('italic') ?? false,
  'Mod+U': () => editor?.isActive('underline') ?? false,
  'Alt+Shift+5': () => editor?.isActive('strike') ?? false,
  'Mod+Shift+`': () => editor?.isActive('code') ?? false,
  'Mod+0': () => editor?.isActive('paragraph') ?? false,
  'Mod+Shift+Q': () => editor?.isActive('blockquote') ?? false,
  'Mod+Shift+]': () => editor?.isActive('bulletList') ?? false,
  'Mod+Shift+[': () => editor?.isActive('orderedList') ?? false,
  'Mod+Shift+X': () => editor?.isActive('taskList') ?? false,
  'Mod+T': () => editor?.isActive('table') ?? false,
  'Mod+Shift+K': () => editor?.isActive('codeBlock') ?? false,
  'Mod+Shift+M': () => editor?.isActive('mermaid') ?? false,
  'Mod+Shift+U': () => editor?.isActive('plantuml') ?? false,
  'Mod+K': () => editor?.isActive('link') ?? false,
  'Mod+Shift+I': () => false, // 图片插入无激活态
};

function shortcutHint(key: string, fallback = ''): string {
  const binding = SHORTCUT_BINDINGS.find(b => b.keys === key);
  return binding ? shortcutLabelFor(binding) || fallback : fallback;
}

function tbOf(key: string): ToolbarButton | null {
  const binding = SHORTCUT_BINDINGS.find(b => b.keys === key);
  // 找不到绑定时返回 null（上层过滤），绝不 throw——模块顶层抛错会杀死整个
  // webview，编辑器永远不 ready（真机曾以「timeout waiting for webview ready」
  // 暴露过这一类问题）。
  if (!binding) return null;
  const ctx = () => ({
    editor: editor!,
    host: hostBridge,
    toggleFocusMode: () => {},
    toggleTypewriterMode: () => {},
    toggleToolbar: () => toolbar?.toggle(),
    toggleReadOnly: () => toggleReadOnly(),
    isReadOnly: () => readOnly,
  });
  return {
    id: bindingId(binding),
    label: binding.label,
    icon: TOOLBAR_ICONS[bindingId(binding)],
    hint: shortcutHint(key) || '未设置',
    isActive: ACTIVE_BY_BINDING[key] ?? (() => false),
    isDisabled: () => !editor || (readOnly && !binding.allowReadOnly),
    // 按钮不另写命令，只调 `binding.run`——键盘与鼠标因此永远走同一条路径，
    // 「Ctrl+A 之后代码块关不掉」的修法也就自动对工具栏生效。
    run: () => { binding.run(ctx()); refocusEditorUnlessOverlay(); },
  };
}

/**
 * Give focus back to the editor after a command unless it opened an overlay
 * (prompt / context menu / export dialog / shortcut dialog).
 */
function refocusEditorUnlessOverlay(): void {
  if (promptOpen() || contextMenuOpen() || exportDialogOpen() || shortcutDialogOpen()) return;
  editor?.commands.focus();
}

/** 过滤掉因缺绑定而返回 null 的按钮（不允许 null 进按钮列表）。 */
function tbList(keys: string[]): ToolbarButton[] {
  return keys.map(tbOf).filter((b): b is ToolbarButton => b !== null);
}

function tbHeading(level: 1 | 2 | 3): ToolbarButton {
  return {
    id: `heading-${level}`,
    label: `H${level}`,
    icon: TOOLBAR_ICONS[`heading${level}`],
    hint: shortcutHint(`Mod+${level}`, `Ctrl+${level}`),
    // 两参形式，不是 `isActive({ heading: { level } })` —— 后者在 TipTap 3 里
    // 恒为 false（对象形式把 name 传成 null，见 `shortcuts.ts` 里 headingLevel
    // 的注释与实测），按钮于是永远不亮。
    isActive: () => editor?.isActive('heading', { level }) ?? false,
    isDisabled: () => !editor || readOnly,
    run: () => { editor!.chain().focus().toggleHeading({ level }).run(); },
  };
}

/** 视图/开关类按钮：图标按 id 查表，禁用态默认「无编辑器即禁用」。 */
function tbToggle(
  id: string,
  label: string,
  hint: string,
  isActive: () => boolean,
  run: () => void,
  extra: Partial<ToolbarButton> = {}
): ToolbarButton {
  return {
    id,
    label,
    icon: TOOLBAR_ICONS[id],
    hint,
    isActive,
    isDisabled: () => !editor,
    run,
    ...extra,
  };
}

/** 视图组：拼写开关 + 缩放。 */

/** 拼写检查开关。提示里写明「仅英文」——中文本来就不查（没有词边界），
 *  不写清楚会被当成「这功能坏了」。 */
function tbSpell(): ToolbarButton {
  return tbToggle('spell-toggle', '拼写', '仅英文', () => spellEnabled(spellState), () => {
    const turningOn = !spellEnabled(spellState);
    void setSpellEnabled(turningOn).then(() => {
      toolbar.refresh();
      toast(turningOn ? '拼写检查已开启（仅英文）' : '拼写检查已关闭');
    });
  });
}

/** 标题自动编号开关（按文件记住；未切换过的文件跟随 `mdman.headingNumbering`）。 */
function tbHeadingNumbering(): ToolbarButton {
  return tbToggle('heading-numbering', '编号', '标题自动编号', () => headingNumberingOn(), () => setHeadingNumbering(!headingNumberingOn()));
}

/** 平铺显示开关（按文件记住，默认关）：正文撑满可用宽度，左右留 16px。 */
function fillWidthOn(): boolean {
  return isFillWidthOn(vscode.getState<unknown>());
}

function tbFillWidth(): ToolbarButton {
  return tbToggle('fill-width-toggle', '平铺', '撑满窗口宽度', () => fillWidthOn(), () => setFillWidth(!fillWidthOn()));
}

function setFillWidth(on: boolean): void {
  // 状态写进共享的 webview state 袋，与其他键（选区/滚动、缩放、拼写）合并。
  void vscode.setState(mergeState(vscode.getState<unknown>(), { fillWidth: on }));
  applyFillWidth(editorHost, on);
  toolbar?.refresh();
  toast(on ? '平铺显示已开启' : '平铺显示已关闭');
}

/** 插入示例公式块并展开源码编辑区（对应工具栏「公式」按钮）。 */
function tbFormula(): ToolbarButton {
  return tbToggle('formula', '公式', shortcutHint('Mod+Shift+N', '插入示例并编辑'), () => false, () => {
    if (editor) insertBlockMath(editor, EXAMPLE_BLOCK_MATH, true);
  }, { isDisabled: () => !editor || readOnly });
}

/** 插入分页符（自定义标记 `<!-- pagebreak -->`，导出 DOCX 时另起一页）。 */
function tbPageBreak(): ToolbarButton {
  return tbToggle('page-break', '分页', '插入分页符', () => false, () => {
    editor!.chain().focus().insertContent({ type: 'pageBreak' }).run();
  }, { isDisabled: () => !editor || readOnly });
}

function tbLint(): ToolbarButton {
  return tbToggle('lint-toggle', '文档体检', '检查结构 / 表格 / 图表 / 占位内容', () => lintPanel.isOpen(), () => {
    lintPanel.toggle();
    lintPanel.refresh();
    toolbar?.refresh();
  }, {
    dynamicLabel: () => ({
      label: '文档体检',
      hint: lintIssueCount > 0 ? `${lintIssueCount} 项问题` : '检查结构 / 表格 / 图表 / 占位内容',
    }),
  });
}

function tbReviewPanel(): ToolbarButton {
  return tbToggle('review-toggle', '批注', '右侧批注面板', () => reviewPanel.isOpen(), () => {
    reviewPanel.toggle();
    toolbar?.refresh();
  }, { isDisabled: () => !editor });
}

function tbMeta(): ToolbarButton {
  return tbToggle('meta-toggle', '属性', '文档元数据（标题 / 作者 / 版本 / 状态 / 评审人）', () => metaPanel.isOpen(), () => {
    metaPanel.toggle();
    toolbar?.refresh();
  });
}

function tbReadOnly(): ToolbarButton {
  return tbToggle('readonly-toggle', '只读', shortcutHint('Mod+Alt+R', '预览'), () => readOnly, () => toggleReadOnly());
}

function tbZoomIn(): ToolbarButton {
  return tbToggle('zoom-in', 'A+', 'Ctrl+滚轮', () => false, () => zoom.apply(stepZoom(zoom.level, 1)), {
    isDisabled: () => zoom.level >= MAX_ZOOM,
  });
}

function tbZoomOut(): ToolbarButton {
  return tbToggle('zoom-out', 'A-', 'Ctrl+滚轮', () => false, () => zoom.apply(stepZoom(zoom.level, -1)), {
    isDisabled: () => zoom.level <= MIN_ZOOM,
  });
}

/** 百分比按钮：既是「当前多少」的显示，也是「点一下回 100%」的复位。
 *  100% 时禁用——已经在默认档位，再点没有意义。 */
function tbZoomLevel(): ToolbarButton {
  return tbToggle('zoom-reset', '100%', '点击恢复', () => zoom.level !== 1, () => zoom.apply(1), {
    isDisabled: () => zoom.level === 1,
    dynamicLabel: () => ({ label: zoomLabel(zoom.level), hint: zoom.level === 1 ? '' : '点击恢复 100%' }),
  });
}

/** Toolbar hidden state persisted in the webview so tab switches keep it. */
function toolbarHidden(): boolean {
  const s = vscode.getState<{ toolbarHidden?: boolean }>();
  return s?.toolbarHidden ?? false;
}
function persistToolbarHidden(hidden: boolean): void {
  void vscode.setState(mergeState(vscode.getState<unknown>(), { toolbarHidden: hidden }));
}

// 工具栏延迟到 createEditor 之后构建：buildToolbarGroups 依赖 SHORTCUT_BINDINGS
// 已初始化（模块提升顺序问题，见 buildToolbarGroups 注释）。此处先声明句柄，
// 由 createEditor 完成后的 setupToolbar() 填充。
let toolbar: ReturnType<typeof createToolbar>;

function setupToolbar(): void {
  const hideShortcut = shortcutHint('Mod+Alt+H', 'Ctrl+Alt+H');
  toolbar = createToolbar(buildToolbarGroups(), persistToolbarHidden, !toolbarHidden(), hideShortcut);
  // 组装 DOM：banner（告警）→ toolbar → 编辑器。按钮 run 用的是闭包里的
  // editor，此时 editor 已就绪。root 在第 49-50 行已空值守卫。
  root!.insertBefore(toolbar.el, editorHost);
  // 缩放档位来自上一次会话，要在按钮第一次渲染前就恢复，否则工具栏会先显示
  // 100%、再跳成 110%（用户看得见的那一下闪烁）。
  zoom.restore();
  toolbar.refresh();
}

/** 快捷键改了之后重建工具栏，让悬停提示里的键位跟着更新。 */
function rebuildToolbar(): void {
  const visible = toolbar?.isVisible() ?? true;
  toolbar?.dispose();
  toolbar?.el.remove();
  setupToolbar();
  if (!visible) toolbar.hide();
}

/** Right-click menu + export dialog. */

function sendExportDialog(action: ExportDialogAction): void {
  vscode.postMessage({ type: 'export.dialog', ...action });
}

/** Hit-test diagram/formula blocks for the context menu and select the whole node. */
function blockNodeAt(x: number, y: number): { kind: 'mermaid' | 'plantuml' | 'blockMath' } | null {
  if (!editor) return null;
  let pos: number | undefined;
  try {
    pos = editor.view.posAtCoords({ left: x, top: y })?.pos;
  } catch {
    return null;
  }
  if (pos === undefined) return null;
  const { doc } = editor.state;
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth >= 0; depth -= 1) {
    const node = $pos.node(depth);
    if (node.type.name !== 'mermaid' && node.type.name !== 'plantuml' && node.type.name !== 'blockMath') continue;
    const start = $pos.before(depth);
    editor.commands.setNodeSelection(start);
    return { kind: node.type.name as 'mermaid' | 'plantuml' | 'blockMath' };
  }
  return null;
}

/** 右键菜单的「粘贴为纯文本」：菜单点击没有原生 paste 事件，只能读剪贴板文本。 */
async function pasteAsPlainText(): Promise<void> {
  try {
    const text = await navigator.clipboard?.readText();
    if (text && editor) insertPlainText(editor.view, text);
  } catch {
    toast('无法读取剪贴板');
  }
}

function copySelectionRich(): void {
  if (!editor) return;
  const { from, to } = editor.state.selection;
  if (from === to) return;
  editor.commands.focus();
  let copied = false;
  try {
    copied = document.execCommand?.('copy') ?? false;
  } catch {
    copied = false;
  }
  if (!copied) void navigator.clipboard?.writeText(editor.state.doc.textBetween(from, to, '\n'));
}

function copySelectionText(): void {
  if (!editor) return;
  const { from, to } = editor.state.selection;
  if (from === to) return;
  void navigator.clipboard?.writeText(editor.state.doc.textBetween(from, to, '\n'));
}

function copySelectionMarkdown(): void {
  if (!editor) return;
  const { from, to } = editor.state.selection;
  if (from === to) return;
  void navigator.clipboard?.writeText(markdownForSelection(editor));
}

function contextMenuItems(x: number, y: number): ContextMenuItem[] {
  const items: ContextMenuItem[] = [];
  const pushSeparator = (id: string): void => {
    if (items.length === 0 || items[items.length - 1].separator) return;
    items.push({ id, label: '', separator: true });
  };

  // 表格操作收进「表格 ▸」子菜单：右键点在表格里时最常用的是增删行列。
  // 先把光标放进右键的那一格——右键本身不改选区（ProseMirror 的 contextmenu
  // handler 只 endComposition），不搬的话「删行」会删掉光标所在的那一行。
  let inTable = false;
  try {
    const hit = editor?.view.posAtCoords({ left: x, top: y })?.pos;
    if (hit !== undefined && editor) inTable = selectTableCellAt(editor, hit);
  } catch {
    inTable = false;
  }
  if (!readOnly && inTable && editor) {
    items.push({ id: 'table-menu', label: '表格', children: tableMenuItems(editor) });
    pushSeparator('sep-table');
  }

  // 右键点在图上/公式上：直接给「删除」，不必先进编辑态再清空。
  const block = blockNodeAt(x, y);
  if (!readOnly && block) {
    items.push({
      id: `delete-${block.kind}`,
      label: `删除${block.kind === 'blockMath' ? '公式' : '图表'}`,
      hint: 'Del',
      danger: true,
      run: () => {
        if (!editor) return;
        // 记下删除前的位置：右键菜单已把光标放进目标块，撤销时回到这里。
        rememberPreDeleteAnchor(editor);
        editor.chain().focus().deleteSelection().run();
      },
    });
    pushSeparator('sep-block');
  }

  // 编辑工具栏被隐藏时，右键提供「显示编辑工具栏」找回。
  if (!toolbar.isVisible()) {
    items.push({
      id: 'toolbar-show',
      label: '显示编辑工具栏',
      hint: '加粗 / 斜体 / 标题…',
      run: () => toolbar.show(),
    });
    pushSeparator('sep-toolbar');
  }

  // 拼写建议只在右键落在红色波浪线单词上时出现，收进一个子菜单。
  let spell: ReturnType<typeof misspellingAt> | null = null;
  try {
    const withPoint = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    const range = withPoint.caretRangeFromPoint?.call(document, x, y);
    if (range && editor) {
      const pos = editor.view.posAtDOM(range.startContainer, range.startOffset);
      spell = misspellingAt(editor, pos);
    }
  } catch {
    spell = null;
  }
  if (!readOnly && spell && spell.suggestions.length > 0) {
    const suggestions: ContextMenuItem[] = spell.suggestions.map(suggestion => ({
      id: `spell-${suggestion}`,
      label: suggestion,
      hint: '替换',
      run: () => replaceMisspelling(editor, spell!.from, spell!.to, suggestion),
    }));
    suggestions.push({ id: 'sep-spell-ignore', label: '', separator: true });
    suggestions.push({
      id: 'spell-ignore',
      label: `忽略「${spell.word}」`,
      run: () => {
        spellState.ignored[spell!.word.toLowerCase()] = true;
        persistSpellState();
        dispatchSpellRefresh(editor);
      },
    });
    items.push({ id: 'spell-menu', label: `拼写建议：${spell.word}`, children: suggestions });
    pushSeparator('sep-spell');
  }

  // 剪贴板一组：复制 / 复制为 ▸ / 粘贴为纯文本。
  const beforeClipboard = items.length;
  if (!editor?.state.selection.empty) {
    items.push({ id: 'copy', label: '复制', hint: 'Ctrl+C', run: copySelectionRich });
    items.push({
      id: 'copy-as',
      label: '复制为',
      children: [
        { id: 'copy-as-text', label: '纯文本', run: copySelectionText },
        { id: 'copy-as-markdown', label: 'Markdown', run: copySelectionMarkdown },
      ],
    });
  }
  if (!readOnly) {
    items.push({
      id: 'paste-plain',
      label: '粘贴为纯文本',
      hint: 'Ctrl+Shift+V',
      run: () => { void pasteAsPlainText(); },
    });
  }
  if (items.length > beforeClipboard) pushSeparator('sep-clip');

  if (!readOnly && editor) {
    items.push({ id: 'review-add', label: '添加批注…', run: () => addReviewAtSelection(reviewUiDeps, x, y) });
  }

  items.push({
    id: 'export-menu',
    label: '导出',
    children: [
      {
        id: 'export',
        label: '导出为 Word…',
        hint: '模板 / 章节号 / 位置',
        disabled: exportDialogOpen(),
        run: () => requestHost('docx.exportDialog'),
      },
      {
        id: 'export-again',
        label: '再导出（用上次的设置）',
        disabled: exportDialogOpen(),
        run: () => requestHost('docx.exportAgain'),
      },
      { id: 'sep-export-formats', label: '', separator: true },
      { id: 'export-html', label: '导出为 HTML…', run: () => requestHost('export.html') },
      { id: 'export-epub', label: '导出为 EPUB…', run: () => requestHost('export.epub') },
      { id: 'export-pdf', label: '导出为 PDF…', run: () => requestHost('export.pdf') },
    ],
  });

  if (readOnly) {
    items.push({
      id: 'fold-menu',
      label: '折叠',
      children: [
        { id: 'fold-all', label: '折叠全部章节', run: () => { if (editor) foldAllHeadings(editor); } },
        { id: 'unfold-all', label: '展开全部章节', run: () => { if (editor) unfoldAllHeadings(editor); } },
      ],
    });
  }

  items.push({
    id: 'readonly',
    label: readOnly ? '退出只读预览' : '只读预览',
    hint: 'Ctrl+Alt+R',
    run: () => toggleReadOnly(),
  });

  const more: ContextMenuItem[] = [
    { id: 'source', label: '打开/关闭原始源码', hint: '并排', run: () => requestHost('toggleSourceMode', topVisibleFileLine()) },
    { id: 'lint', label: '文档体检', run: () => { lintPanel.open(); toolbar?.refresh(); } },
    { id: 'meta', label: '文档属性…', run: () => { metaPanel.open(); toolbar?.refresh(); } },
    { id: 'review-panel', label: '批注面板', run: () => { reviewPanel.toggle(); toolbar?.refresh(); } },
    { id: 'history-list', label: '历史快照…', run: () => requestHost('history.list') },
    { id: 'history-blocks', label: '按块恢复快照…', run: () => requestHost('history.blocks') },
    { id: 'history-diff', label: '查看上次外部改动', run: () => requestHost('history.diff') },
    { id: 'history-restore', label: '恢复上次外部改动前', run: () => requestHost('history.restore') },
  ];
  more.push(
    {
      id: 'shortcuts',
      label: '快捷键设置…',
      hint: '自定义全部快捷键',
      run: () => {
        openShortcutDialog(shortcuts => {
          vscode.postMessage({ type: 'shortcuts.set', shortcuts });
        });
      },
    },
    { id: 'diagnostics', label: '显示诊断', run: () => requestHost('diagnostics') }
  );
  items.push({ id: 'more', label: '更多', children: more });
  return items;
}

// 菜单关闭后把键盘还给编辑器：菜单把焦点放在自己身上才收得到 ↑/↓，所以它一
// 消失，焦点就落到 body，之后打字没有任何反应。除非接着弹出了别的浮层（输入框
// /导出对话框），那时焦点应该归那个浮层。
const contextMenu = attachContextMenu(editorHost, contextMenuItems, refocusEditorUnlessOverlay);

editorHost.addEventListener('click', attachReviewPopover(reviewUiDeps));


/** The dialog lives in the webview; every decision is the host's. */
const exportDialogBridge: ExportDialogBridge = {
  browse: () => sendExportDialog({ action: 'browse' }),
  newTemplate: () => sendExportDialog({ action: 'newTemplate' }),
  newTemplatePick: () => sendExportDialog({ action: 'newTemplatePick' }),
  newTemplateCreate: (name, sourcePath, scope) =>
    sendExportDialog({ action: 'newTemplateCreate', name, sourcePath, scope }),
  newTemplateBack: () => sendExportDialog({ action: 'newTemplateBack' }),
  abort: () => sendExportDialog({ action: 'abort' }),
  deleteTemplate: key => sendExportDialog({ action: 'deleteTemplate', key }),
  submit: values => sendExportDialog({ action: 'submit', values }),
  cancel: () => sendExportDialog({ action: 'cancel' }),
};

function applyLink(href: string | null): void {
  if (!href) return;
  editor
    .chain()
    .focus()
    .extendMarkRange('link')
    .setLink({ href })
    .run();
}

/** Edit a formula in place at its anchor, prefilled with the current LaTeX. */
function editMath(kind: 'inline' | 'block', latex: string, pos: number): void {
  const anchor = posAnchor(pos) ?? { x: window.innerWidth / 2, y: 120 };
  showPrompt({
    x: anchor.x,
    y: anchor.y,
    label: kind === 'block' ? '公式（LaTeX）' : '行内公式（LaTeX）',
    placeholder: 'E = mc^2',
    value: latex,
    onSubmit: value => {
      if (!editor) return;
      const node = editor.state.doc.nodeAt(pos);
      if (!node || node.type.name !== (kind === 'block' ? 'blockMath' : 'inlineMath')) {
        // The formula moved or was removed while the prompt was open.
        toast(kind === 'block' ? '公式已不在原位置，修改未应用' : '行内公式已不在原位置，修改未应用', anchor);
        return;
      }
      if (value.length === 0) {
        rememberPreDeleteAnchor(editor);
        editor.chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize }).run();
        return;
      }
      editor.chain().focus().command(({ tr }) => {
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, latex: value });
        return true;
      }).run();
    },
    onCancel: () => editor?.commands.focus(),
  });
}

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
    lastKnownContent = null;
    scheduleTableLayout();
    scheduleLint();
    markActiveBlock();
    typewriterScroll();
    sync.markDirty();
    // 查找面板开着时，每次改动都要重算命中：用户就是一边搜一边改。
    // 面板关着时这个调用立刻返回，99% 的会话一分钱不花。
    searchBridge.refresh();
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
    markActiveBlock();
    toast(modes.focus ? '专注模式已开启：只突出当前段落，其余变淡' : '专注模式已关闭');
  },
  toggleTypewriterMode: () => {
    modes.typewriter = !modes.typewriter;
    editorHost.classList.toggle('is-typewriter-mode', modes.typewriter);
    typewriterScroll();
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
  showUndoChange(transaction);
});
// 编辑器就绪后再建工具栏：SHORTCUT_BINDINGS / editor 都已初始化（模块提升顺序，
// 见 buildToolbarGroups 注释），避免加载期 "Cannot read properties of undefined"。
setupToolbar();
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

window.addEventListener('message', event => {
  const message = event.data as HostToWebview;
  switch (message.type) {
    case 'init':
      options = message.options;
      // A fresh renderer starts by not following anything; the host follows with
      // `viewport.watch` when a source pane or the outline is actually there.
      viewportReporter.reset();
      setResourceBase(message.resourceBase);
      applyTypography();
      applySpellOptions();
      applyHeadingNumbering();
      applyFillWidth(editorHost, fillWidthOn());
      toolbar?.refresh();
      sync.applyFromHost(message.content, message.documentVersion, content => applyContent(content, false));
      documentVersion = message.documentVersion;
      restorePresentationState();
      metaPanel.refresh();
      requestAnimationFrame(() => syncTableLayout(editorHost));
      scheduleLint();
      scheduleStats();
      if (message.loss) showLossReport(message.loss);
      break;
    case 'sync':
      sync.applyFromHost(message.content, message.documentVersion, content => applyContent(content, true));
      documentVersion = message.documentVersion;
      metaPanel.refresh();
      requestAnimationFrame(() => syncTableLayout(editorHost));
      break;
    case 'anchor.basis':
      // The host accepted our edit and tells us the file's new bytes. Only the
      // MAP changes: the document we already hold is this same content, and
      // rebuilding it here is what would destroy every NodeView mid-typing.
      setAnchorBasis(message.content);
      break;
    case 'edit.ack':
      sync.handleAck(message);
      break;
    case 'save.flush':
      sync.flushForHost(() =>
        vscode.postMessage({ type: 'save.flushed', requestId: message.requestId })
      );
      break;
    case 'image.saved':
      imagePipeline.handleSaved(message);
      break;
    case 'options': {
      const prevShortcuts = JSON.stringify(options.shortcuts ?? {});
      options = message.options;
      setResourceBase(message.resourceBase);
      const warnings = configureShortcuts(options.shortcuts ?? {});
      if (warnings.length > 0) {
        vscode.postMessage({ type: 'log', level: 'warn', message: `[shortcuts] ${warnings.join('; ')}` });
      }
      applyTypography();
      // 改了自定义词表要立刻重新标一遍，否则要等下一次编辑才生效。
      applySpellOptions();
      applyHeadingNumbering();
      if (JSON.stringify(options.shortcuts ?? {}) !== prevShortcuts) rebuildToolbar();
      else toolbar?.refresh();
      break;
    }
    case 'reveal.heading':
      revealHeading(message.text, message.level, message.line);
      break;
    case 'reveal.line':
      revealSourceLine(message.line, message.highlight === true);
      break;
    case 'lint.open':
      lintPanel.open();
      toolbar?.refresh();
      break;
    case 'lint.paths': {
      const done = lintPathWaiters.get(message.requestId);
      if (done) {
        lintPathWaiters.delete(message.requestId);
        done(message.missing);
      }
      break;
    }
    case 'review.sync':
      reviewThreads = message.threads;
      if (editor) setReviewThreads(editor, reviewThreads);
      if (isReviewPopoverOpen()) closeReviewPopover();
      reviewPanel.refresh();
      break;
    case 'review.reveal':
      revealReviewThread(reviewUiDeps, message.id);
      break;
    case 'viewport.watch':
      viewportReporter.watch(message.watch);
      break;
    case 'quickFixSpelling':
      // 宿主命令（mdman.quickFixSpelling）广播的 Ctrl+.：webview 的 keydown
      // 收不到这个键（VS Code 认领），改走宿主→消息→这里，执行同一修复。
      runSpellingQuickFix();
      break;
    // Self-tests are integration-test machinery: no product path reaches them,
    // so they load on demand. A user's webview never fetches this code.
    case 'selftest.typing':
      void import('./selfTests').then(m =>
        m.runTypingSelfTest(selfTestDeps, message.requestId, message.sequences)
      );
      break;
    case 'selftest.mermaid':
      void import('./selfTests').then(m =>
        m.runMermaidSelfTest(selfTestDeps, message.requestId, message.sources)
      );
      break;
    case 'selftest.keys':
      void import('./selfTests').then(m =>
        m.runKeysSelfTest(selfTestDeps, message.requestId, message.cases)
      );
      break;
    case 'export.dialog.open':
      // Both are transient popups anchored in the viewport; letting them coexist
      // would stack two overlays on the same spot.
      closePrompt();
      contextMenu.close();
      openExportDialog(message.state, exportDialogBridge);
      break;
    case 'export.dialog.state':
      updateExportDialog(message.state);
      break;
    case 'export.dialog.path': {
      const box = document.querySelector<HTMLInputElement>('[data-field="output"]');
      if (box) box.value = message.outputPath;
      break;
    }
    case 'export.dialog.busy':
      setExportDialogBusy(message.busy, message.label);
      break;
    case 'export.dialog.progress':
      setExportDialogProgress(message.label);
      break;
    case 'export.dialog.result':
      reportExportDialog(message.ok, message.message);
      break;
    default:
      break;
  }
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

function isUndoRedoShortcut(event: KeyboardEvent): boolean {
  const mod = event.ctrlKey || event.metaKey;
  if (!mod) return false;
  const key = event.key.toLowerCase();
  return key === 'z' || (key === 'y' && event.ctrlKey);
}

window.addEventListener(
  'keydown',
  event => {
    // Ctrl+S is ours: flush through the barrier, then let VS Code save, so the
    // dirty indicator and format-on-save stay native.
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
      event.preventDefault();
      event.stopPropagation();
      sync.requestSave();
    }
    // Ctrl+F / Ctrl+H = 查找 / 替换。**在 window 上、捕获阶段**，理由有两层：
    //  1) 这两条键在 webview 里没有主人 —— VS Code 的查找框只服务文本编辑器，
    //     自定义编辑器里 `enableFindWidget` 连位置都没有（见上面面板的注释）。
    //     实测它们能到达渲染层（scripts/probe/search-panel.mjs）。
    //  2) 必须比 ProseMirror 先拿到：PM 的 keymap 会为 Ctrl+F 之类给出默认行为，
    //     等它处理完再补救就已经晚了（`stopPropagation` 在正确的时机才拦得住）。
    //     捕获阶段是在**下传**途中，所以这里拦下来不会伤到别的东西：下面两行
    //     只认这两个键，其余一律放行。
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'f' || key === 'h') {
        event.preventDefault();
        event.stopPropagation();
        if (key === 'h') searchBridge.openReplace();
        else searchBridge.openFind();
        return;
      }
    }
    // Ctrl+. / Alt+. = 拼写快捷修复。两条路径：
    //  1) 宿主 keybinding（package.json）→ mdman.quickFixSpelling 命令 → 广播消息；
    //  2) 键真能进 webview 时走这里（兜底 + 宿主桩件）。
    // 为什么主键位是 Alt+. 而不是 Ctrl+.：在中文 Windows 上 Ctrl+句号 是输入法
    // 「中英文标点切换」的系统级热键（HKCU\Control Panel\Input Method\Hot Keys
    // 里的 00000012 = Ctrl+OEM_PERIOD），键在到达应用之前就被 IME 消费；而 VS Code
    // 自己又把 Ctrl+. 留给了 editor.action.quickFix（primary=2137=CtrlCmd+Period）。
    // 两头夹击之下 Ctrl+. 永远到不了渲染层，所以改绑 Alt+.——VS Code 内置扩展没有
    // 任何 alt+. 绑定（copilot 用的是 ctrl+alt+.，且限定终端焦点），不会撞车。
    if ((event.ctrlKey || event.metaKey || event.altKey) && (event.key === '.' || event.code === 'Period')) {
      event.preventDefault();
      event.stopPropagation();
      vscode.postMessage({ type: 'log', level: 'info', message: '[quickfix] webview 直接收到 ' + (event.altKey ? 'alt+.' : 'ctrl+.') });
      runSpellingQuickFix();
    }
  },
  true
);

/** 拼写快捷修复（Ctrl+.）：在光标处弹候选建议菜单，不自动替换第一个。 */
/** 拼写词典是独立 chunk；开启或用到词典功能时才加载。 */
function ensureSpellDictionary(): Promise<boolean> {
  if (dictionaryLoaded()) return Promise.resolve(true);
  return loadDictionary().then(loaded => {
    if (!loaded) return false;
    spellState.enabled = true;
    persistSpellState();
    if (editor) dispatchSpellRefresh(editor);
    toolbar?.refresh();
    return true;
  });
}

function runSpellingQuickFix(): void {
  if (!editor) return;
  if (!dictionaryLoaded()) {
    void ensureSpellDictionary().then(loaded => {
      if (loaded) runSpellingQuickFix();
      else toast('拼写词典加载失败');
    });
    return;
  }
  // Caret inside a word: TipTap's selection may be a bare cursor. Probe the
  // caret itself first, then the character to its left, so Ctrl+. works both
  // with the caret inside the word and right after it.
  const anchor = editor.state.selection.from;
  const hit = misspellingAt(editor, anchor) ?? misspellingAt(editor, Math.max(0, anchor - 1));
  if (!hit) {
    // Silence here was the bug: with no visual reply, a working keybinding and a
    // dead one look identical. Say which one it is - and say it AT THE CARET,
    // not at the far corner of the screen.
    toast('此处没有拼写错误（快捷键 Alt+.）', caretAnchor() ?? undefined);
    return;
  }
  // The notice belongs next to the WORD, not next to the caret: the two differ
  // whenever the caret sits at the end of a line and the misspelling is
  // elsewhere in view.
  const wordAnchor = posAnchor(hit.from) ?? caretAnchor() ?? undefined;
  if (hit.suggestions.length === 0) {
    toast(`「${hit.word}」没有候选建议，可右键忽略`, wordAnchor);
    return;
  }
  vscode.postMessage({ type: 'log', level: 'info', message: `[quickfix] ${hit.word} 候选=${hit.suggestions.join(', ')}` });
  const items: ContextMenuItem[] = hit.suggestions.map((s, i) => ({
    id: `spell-qf-${i}`,
    label: s,
    hint: i === 0 ? '推荐' : undefined,
    run: () => replaceMisspelling(editor, hit.from, hit.to, s),
  }));
  items.push(
    { id: 'sep-qf', label: '', separator: true },
    {
      id: 'spell-ignore',
      label: `忽略「${hit.word}」`,
      run: () => {
        spellState.ignored[hit.word.toLowerCase()] = true;
        persistSpellState();
        dispatchSpellRefresh(editor);
      },
    },
  );
  // 在光标附近弹建议菜单。取光标 DOM 位置（coordsAtPos）；拿不到就不弹。
  const coords = editor.view.coordsAtPos(anchor) ?? editor.view.coordsAtPos(hit.from);
  if (coords) {
    // The menu owns the keyboard while it is open (↑/↓/Enter/Esc are handled by
    // the menu itself), so the editor must NOT grab focus back - doing that made
    // the arrow keys dead the moment the menu appeared.
    showContextMenu(coords.left, coords.bottom + 4, items);
  } else {
    toast('无法定位光标，改用右键菜单');
  }
}

/** Undo/redo ownership: PM history handles Ctrl+Z/Y unless a panel owns the keyboard. */
editor.view.dom.addEventListener('keydown', event => {
  if (!isUndoRedoShortcut(event)) return;
  // ProseMirror's history already handled it (it calls preventDefault). When we
  // parked a caret for a block delete, take the position back from history's
  // choice - it lands at the END of the deleted range, which near the start of
  // a document is position 1, and the resulting scrollIntoView jumps to the top.
  if (event.defaultPrevented && hasPreDeleteAnchor()) {
    undoRestoringAnchor(editor);
  } else if (!event.defaultPrevented) {
    event.preventDefault(); // nothing in ProseMirror's history
  }
  event.stopPropagation();
});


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
