import 'katex/dist/katex.min.css';
import './theme.css';
import type { Editor } from '@tiptap/core';
import { hasPreDeleteAnchor, rememberPreDeleteAnchor, undoRestoringAnchor } from './undoAnchor';
import { createEditor } from './editor';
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
import { scrollBlockToCenter, scrollToCenterY } from './scrollBlockToCenter';
import { undoChangeFromTransaction, blockPosAt } from './undoHighlight';
import { applyExternalContent } from './externalContent';
import { mapBlocksToSourceLines, normalizeForAnchor } from './sourceAnchor';
import { buildSearchIndex, docToOffset, rangeToDoc } from './searchIndex';
import { expandReplacement, type Match } from './searchQuery';
import { createSearchPanel, refreshSearchPanel } from './searchPanel';
import { setSearchHighlights, setUndoFlash } from './extensions/searchHighlight';
import { TextSelection } from '@tiptap/pm/state';
import { isHistoryTransaction } from '@tiptap/pm/history';
import { PROTOCOL_VERSION, EXT_BY_MIME, type EditorOptions, type ExportDialogAction, type HostToWebview, type LossReportDto } from '../shared/protocol';
import type { HostBridge } from './shortcuts';
import { TYPORA_BINDINGS } from './shortcuts';
import { attachContextMenu, contextMenuOpen, showContextMenu, type ContextMenuItem } from './contextMenu';
import { closePrompt, promptOpen, showPrompt } from './anchoredPrompt';
import { selectTableCellAt, tableMenuItems } from './extensions/tableControls';
import { createToolbar, type ToolbarButton, type ToolbarGroup } from './toolbar';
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
import {
  applyZoom,
  clampZoom,
  createWheelAccumulator,
  MAX_ZOOM,
  MIN_ZOOM,
  stepZoom,
  zoomLabel,
  type ZoomAnchor,
  type ZoomSurface,
} from './zoom';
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
  vscode.postMessage({
    type: 'log',
    level: 'error',
    message: `${event.message} @ ${event.filename}:${event.lineno}`,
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
 * The file's BODY bytes as the host last saw them - the basis the block ->
 * source-line map searches. Front matter is split off before storing, so the
 * line numbers stay body-relative and every caller keeps converting through
 * `fileLineOf` exactly once.
 *
 * It goes stale for the length of one write-back (the file is debounced ~400 ms
 * behind the burst, and the host pushes a fresh basis once the edit lands). That
 * window is harmless by construction: the block list comes from the CURRENT doc
 * while the search runs over slightly older bytes, and a block whose text is not
 * found is INTERPOLATED between neighbours rather than shifting everything after
 * it - so the error stays local to the block being typed and corrects itself on
 * the next push. Rebuilding the basis from `getMarkdown()` during that window
 * would trade a local miss for the table-drift bug this whole path exists to fix.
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
};

/**
 * 把编辑区版式配置（字体/字号/行距/段距）套到编辑器根节点上。0/空 = 跟随 VS Code 默认。
 *
 * 段距走一个 CSS 变量而不是逐条改 margin：p、li > p、blockquote p、紧凑列表
 * 的内层 margin 都读同一个值，改一处即全同步。
 */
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

/**
 * 把拼写配置（自定义词表 / 强制标记）套进检查器。
 *
 * 这两个设置来自 VS Code 配置，是「跨文件、跨会话」的；右键「忽略此词」只写进
 * webview 状态，是「当前这一个文件」的。两者刻意分开：一个词该全局放行还是只在
 * 这篇文档里放行，是两件事。
 */
function applySpellOptions(): void {
  setUserWords(options.spellWords ?? []);
  spellState.flagged = Object.fromEntries(
    (options.spellFlag ?? []).map(w => w.trim().toLowerCase()).filter(Boolean).map(w => [w, true as const])
  );
  if (editor) dispatchSpellRefresh(editor);
}

/**
 * 拼写检查状态（被忽略的词 + 总开关），存在 webview state 里，跨标签切换与会话。
 * 绝不写进 Markdown。
 *
 * 存储键从 `spell`（只放 ignored 映射）换成 `spellState`（放整个对象），因为总开关
 * 也要持久化。旧键仍然读——升级后第一次打开不该把用户的忽略词列表清空。
 */
const spellState: SpellState = { ...DEFAULT_SPELL_STATE };

function readSpellState(): SpellState {
  const stored = vscode.getState<{ spellState?: SpellState; spell?: SpellState['ignored'] }>();
  if (stored?.spellState) {
    spellState.ignored = { ...spellState.ignored, ...stored.spellState.ignored };
    if (stored.spellState.flagged) spellState.flagged = { ...stored.spellState.flagged };
    // 只有**显式开过**才算开。旧版本没有这个字段，读到的 `undefined` 归为关 ——
    // 默认关是用户 2026-11-29 的新要求，不能被一句「兼容旧状态」顶掉。
    spellState.enabled = stored.spellState.enabled === true;
  } else if (stored?.spell) {
    spellState.ignored = { ...spellState.ignored, ...stored.spell };
  }
  return spellState;
}

function persistSpellState(): void {
  void vscode.setState(mergeState(vscode.getState<unknown>(), { spellState: { ...spellState } }));
}

/**
 * 总开关。关掉后标红、右键建议、Ctrl+. 全部停用（decoration 清空）。
 *
 * 打开是**异步**的：词典是独立 chunk，要先拉、再解析，然后强制重算一次
 * decoration。先返回、让按钮立刻响应，chunk 到了再补标红 —— 否则点一下要卡
 * 300ms 才有反应。拉不到时把开关退回关，并明确告诉用户（静默失败会让
 * 「打开了但没效果」这个谜团留在这里）。
 */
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
let sync: DocumentSyncController;

/**
 * Source line (1-based, BODY-relative) at the TOP of the rich view, interpolated
 * INSIDE the block that is there.
 *
 * Source mode uses it so the raw pane opens where the user is reading instead of
 * at line 1, and every scroll frame re-uses it. The mapping (block text -> source
 * line) is the same one `viewport.line` sends while scrolling, and it is rebuilt
 * only when the source changes - see `sourceAnchors` below.
 *
 * Block granularity alone leaves a whole-block dead zone: a code block or table
 * spans dozens of source lines and the pane would sit still for all of them,
 * then jump. Measured with `npm run probe:precision`: the pane was 4.4 lines
 * behind on this repo's README and 11.4 on a 99-table spec, and the dead run
 * lasted a full screen. So the block's own DOM height is used as the ruler:
 * `fraction` of the way down the rendered block becomes `fraction` of the way
 * down its source lines. Proportional, not exact - a wrapped paragraph's lines
 * are not equally tall - but it turns "a screen of nothing, then a jump" into
 * continuous tracking, which is what the pane is for.
 *
 * The returned value is fractional on purpose; callers round at the wire, where
 * lines (not positions) are the unit. A single-line block returns the integer it
 * always did - no churn for the common case.
 *
 * Body-relative because the map it reads is built against the file's body
 * bytes; EVERY caller handing this to the host must go through `fileLineOf`
 * first. The wire speaks file lines only, so two conventions never meet.
 *
 * Returns `undefined` rather than a guess when there is no usable mapping; the
 * host then falls back to leaving the pane at the top, which is at least
 * honest.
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
  const pos = editor.view.posAtCoords({
    left: hostRect.left + Math.min(hostRect.width, 820) / 2,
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

/**
 * Line cache, keyed on the ProseMirror document object. Selection-only
 * transactions (every scroll-adjacent one) reuse the same `doc`, so a scroll
 * frame never pays for the mapping; an edit produces a new `doc` and both are
 * rebuilt once. Measured ~5 ms per rebuild for an 870-block document.
 */
let anchorCache: { doc: unknown; lines: number[] } | null = null;

/**
 * Refresh the map's basis: the file body exactly as the host last saw it.
 *
 * Cheap (two string fields, one cache drop) and deliberately separate from
 * `applyContent` - the ack path gets the file's new bytes without the renderer
 * rebuilding anything, because the renderer already holds that content.
 */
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
  doc.forEach(node => {
    texts.push(node.textContent);
  });
  const lines = mapBlocksToSourceLines(body, texts).map(line => line + 1);
  anchorCache = { doc, lines };
  return lines;
}

function applyContent(content: string): void {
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
  applyExternalContent(editor, split.body);
}

// ------------------------------------------------------- presentation state

/**
 * 缩放档位。它同时被三处使用：快捷键（Ctrl+滚轮）、工具栏按钮、持久化状态。
 *
 * 为什么放在这个模块的顶层而不是 zoom.ts 里：zoom.ts 只提供纯计算（档位吸附、
 * 边界、补偿），**当前是多少**属于会话状态，与选区、滚动位置是同一类东西。
 */
let zoomLevel = 1;

function persistZoom(): void {
  void vscode.setState(mergeState(vscode.getState<unknown>(), { zoom: zoomLevel }));
}

function readZoom(): number {
  const stored = vscode.getState<{ zoom?: unknown }>();
  return clampZoom(stored?.zoom);
}

/**
 * 缩放作用的对象：滚动容器是 `.mle-host`，被缩放的是内容根 `.mle-content`。
 *
 * 为什么不缩放 `.mle-host` 自己：它会连容器的 padding 一起放大（实测
 * padding-left 32px 在 zoom=2 时吃掉 64px 实际宽度），可用宽度被自己的留白挤掉。
 * 缩放内容根则只让内容变大，滚动容器的语义一字不变。
 */
const zoomSurface: ZoomSurface = {
  setZoom(zoom: number): void {
    const content = editor?.view.dom as HTMLElement | undefined;
    if (!content) return;
    // 100% 时清掉内联样式，而不是写个 `zoom:1`：留一个恒等于 1 的 zoom 会让
    // 元素自成层叠上下文，某些主题下的阴影/粘性定位表现会变。
    if (zoom === 1) content.style.removeProperty('zoom');
    else content.style.setProperty('zoom', String(zoom));
  },
  getScrollTop: () => editorHost.scrollTop,
  setScrollTop: (value: number) => { editorHost.scrollTop = value; },
};

/**
 * 锚点：视口中心那一处内容在**文档里的位置**，而不是某个 DOM 元素。
 *
 * 用文档位置而不是元素，是因为 mermaid 图与图片这些 NodeView 会在重排时被销毁
 * 重建，元素句柄一转眼就失效；而 ProseMirror 的文档位置在同一次缩放里稳定，
 * `coordsAtPos` 又会在缩放后给出新的屏幕坐标（已实测 zoom=1~3 精确命中）。
 */
function captureZoomAnchor(): ZoomAnchor | null {
  if (!editor) return null;
  const hostRect = editorHost.getBoundingClientRect();
  if (hostRect.height <= 0) return null;
  const centerY = hostRect.top + hostRect.height / 2;
  const centerX = hostRect.left + Math.min(hostRect.width, 820) / 2;
  let pos: number | null = null;
  try {
    pos = editor.view.posAtCoords({ left: centerX, top: centerY })?.pos ?? null;
  } catch {
    pos = null;
  }
  if (pos === null) return null;
  const anchorPos = pos;
  return {
    measure(): number | null {
      if (!editor) return null;
      try {
        const coords = editor.view.coordsAtPos(anchorPos);
        if (!coords) return null;
        // jsdom 无布局，coordsAtPos 返回全 0；那不是「在顶部」，是「不知道」。
        if (coords.top === 0 && coords.bottom === 0 && coords.left === 0) return null;
        return coords.top - editorHost.getBoundingClientRect().top;
      } catch {
        return null;
      }
    },
  };
}

/** 换档位并落盘。所有入口（按钮 / 滚轮）都走这里，保证刷新与持久化不遗漏。 */
function applyEditorZoom(next: number): void {
  const result = applyZoom(zoomSurface, next, captureZoomAnchor);
  if (result.zoom === zoomLevel && result.passes === 0 && result.residual === null) {
    // 档位没变（已经到顶/到底）：仍然刷一次，避免按钮停在错误状态。
    toolbar?.refresh();
    return;
  }
  zoomLevel = result.zoom;
  persistZoom();
  toolbar?.refresh();
}

/**
 * Ctrl+滚轮缩放（用户点名要的浏览器习惯）。
 *
 * 必须 `preventDefault`：不拦的话 VS Code 会把这次滚轮转发给编辑器做普通滚动，
 * 于是「按住 Ctrl 滚一下」= 缩放 + 滚动一起发生，落点不可预期。
 * 包装器仍留给不带 Ctrl 的滚轮——那是正常滚动。
 *
 * 只在 webview 里拦，不动 VS Code 自己的 Ctrl+滚轮（那个由宿主处理，管的是
 * 整个窗口的缩放）；两者语义不冲突：用户在编辑器里滚，缩的就是编辑器。
 */
const wheelToStep = createWheelAccumulator();

editorHost.addEventListener(
  'wheel',
  event => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const steps = wheelToStep(event.deltaY);
    if (steps === 0) return;
    // 向上滚（deltaY < 0）放大，与浏览器一致。
    applyEditorZoom(stepZoom(zoomLevel, steps < 0 ? 1 : -1));
  },
  { passive: false }
);

/**
 * Only selection + scroll may be persisted, and only for the document version
 * they were captured at. Content is never stored here - the TextDocument owns
 * it, and a stale copy in webview state is how "the editor ate my file" bugs
 * start.
 */
let stateFrame: number | undefined;

function persistPresentationState(): void {
  if (stateFrame !== undefined) return;
  stateFrame = requestAnimationFrame(() => {
    stateFrame = undefined;
    const { from, to } = editor.state.selection;
    // 合并写入，不整体覆盖：同一条 state 里还放着拼写忽略词、工具栏折叠状态与
    // 缩放档位。整体覆盖会让「滚动一下」把其他设置悄悄清空。
    void vscode.setState(
      mergeState(
        vscode.getState<unknown>(),
        makePresentationState(documentVersion, { from, to }, editorHost.scrollTop)
      )
    );
  });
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

/**
 * Body line -> file line. Every value the host receives goes through this; the
 * offset itself comes from the shared parser, so the host's subtraction on the
 * way back is guaranteed to use the same number.
 *
 * Rounded, because the value may be fractional (see `topVisibleSourceLine`) and
 * the wire - a source pane, a tree view - can only place a WHOLE line. The
 * rounding lives here rather than at each call site so no caller can leak a
 * fractional line into the protocol.
 */
function fileLineOf(bodyLine: number): number {
  return Math.round(bodyLine + linesAboveBody(frontMatter, bodyPrefix));
}

/**
 * Tell the host where the viewport is, so every other pane can follow.
 *
 * One message drives all of them: the source pane (another editor group), the
 * outline tree and - through the host - the source pane's own scroll back. The
 * renderer cannot see any of those, and does not need to; the host fans out.
 *
 * Three gates keep this from being a cost on every document:
 *   - `viewportWatch` - the host sets it once something is listening. With no
 *     source pane open and the outline hidden, scrolling sends nothing at all;
 *   - the rAF coalescing below: one message per frame however many scroll events
 *     arrive in it;
 *   - the last line posted. The reported line is INTERPOLATED inside the block
 *     (see `topVisibleSourceLine`), so this only suppresses frames where the
 *     answer rounds to the same line - i.e. less than half a line of movement.
 */
let viewportWatch = false;
let lastPostedLine: number | undefined;
let viewportSyncTimer: number | undefined;

function postViewportLine(): void {
  const bodyLine = topVisibleSourceLine();
  if (bodyLine === undefined) return;
  const fileLine = fileLineOf(bodyLine);
  if (fileLine === lastPostedLine) return;
  lastPostedLine = fileLine;
  vscode.postMessage({ type: 'viewport.line', line: fileLine });
}

/**
 * The block at the top of the rich view, as a FILE line - what the host wants.
 *
 * `source.open` and `toggleSourceMode` both need it: the pane they open speaks
 * file lines, and handing it a body line would land the user N lines above
 * where they were reading on any document with front matter.
 */
function topVisibleFileLine(): number | undefined {
  const bodyLine = topVisibleSourceLine();
  return bodyLine === undefined ? undefined : fileLineOf(bodyLine);
}

/**
 * Host -> webview: something is (or is no longer) following our viewport.
 *
 * Resetting `lastPostedLine` on the way in matters: after a stretch of silence
 * the host's idea of our line is stale, so the next report must go out even if
 * the block has not changed since we last spoke.
 */
function setViewportWatch(watch: boolean): void {
  if (watch === viewportWatch) return;
  viewportWatch = watch;
  if (!watch) return;
  lastPostedLine = undefined;
  postViewportLine();
}

editorHost.addEventListener(
  'scroll',
  () => {
    if (!viewportWatch) return;
    if (viewportSyncTimer !== undefined) return;
    // One message per animation frame; the host coalesces whatever else lands.
    viewportSyncTimer = requestAnimationFrame(() => {
      viewportSyncTimer = undefined;
      postViewportLine();
    });
  },
  { passive: true }
);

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

/**
 * Jump to a heading chosen in the outline tree. Matched by text + level rather
 * than by source line, because the renderer has no line map and inventing one
 * would be a second source of truth.
 *
 * The comparison goes through `normalizeForAnchor` because the outline hands
 * over the RAW Markdown line (`## **粗体**与代码`) while this side only has the
 * parsed text (`粗体与代码`). Comparing them directly made every heading with
 * inline emphasis, code or a link un-clickable - the click did nothing at all.
 */
function revealHeading(text: string, level: number): void {
  const wanted = normalizeForAnchor(text);
  let target = -1;
  editor.state.doc.forEach((node, offset) => {
    if (target >= 0) return;
    if (
      node.type.name === 'heading' &&
      Number(node.attrs.level) === level &&
      normalizeForAnchor(node.textContent) === wanted
    ) {
      target = offset;
    }
  });
  if (target < 0) return;
  // `scrollIntoView: false` 是必需的：tiptap 的 `focus()` 会在下一帧的 rAF 里再跑
  // 一次 `view.scrollIntoView()`（最近边缘对齐），它晚于下面的居中执行，会把刚
  // 居中好的标题拉回视口边缘。
  editor.chain().focus(null, { scrollIntoView: false }).setTextSelection(target + 1).run();
  scrollBlockToCenter(editorHost, editor.view.nodeDOM(target) as HTMLElement | null);
}

/**
 * 撤销/重做之后：把刚才改动的那一段滚到视口正中，并闪一下高亮。
 *
 * 用户 2026-12-15 报的：「CTRL+Z 撤销时，能否跳转并高亮对应修改的地方，不然不知道
 * 发生了什么」。长文档里撤销之后，除了光标什么都没留下，用户既不知道撤掉了什么，
 * 也不知道它在哪。
 *
 * 改动范围从历史事务的逆 step 里取（见 `undoHighlight.ts`）：实测在「第一段文字」
 * 里插入三个字再撤销，拿到 `{from:5, to:8}`，正是那三个字。不需要额外快照。
 *
 * 滚动自己算而不是交给 ProseMirror：它的 `scrollIntoView()` 是「最近边缘对齐」，
 * 与大纲点击踩过的是同一个坑——那样滚动的位置可能离屏幕中线很远，等于没指。
 * 高亮挂在装饰器上（`setUndoFlash`），所以既不进 Markdown 也不进撤销栈。
 */
let undoFlashTimer: number | undefined;

function showUndoChange(transaction: Parameters<typeof undoChangeFromTransaction>[0]): void {
  const change = undoChangeFromTransaction(transaction);
  if (!change) return;
  // 改动所在的**顶层块**：`nodeDOM(change.from)` 在内联位置（段落中间的某个字）
  // 拿到的是那段文字自己的包装节点，不是段落——直接拿它居中会把目标算在半个块上，
  // 实测偏差 192px。先解析到顶层节点的起始位置再取 DOM。
  const blockPos = blockPosAt(editor.state.doc, change.from);
  const block = editor.view.nodeDOM(blockPos) as HTMLElement | null;
  // 先滚：`scrollBlockToCenter` 用的是当前布局的 rect，滚动之后再画高亮，
  // 位置才对得上（画高亮本身不改变布局，但读 rect 时最好已经滚完）。
  scrollBlockToCenter(editorHost, block, 'auto');
  setUndoFlash(editor.view, [change]);
  if (undoFlashTimer !== undefined) window.clearTimeout(undoFlashTimer);
  // 比 CSS 动画（1600ms）略长：动画先把背景淡到透明，再由这里把装饰删掉。
  // 反过来（先删装饰、后淡出）会看到高亮突然消失；只淡出不删，装饰会一直挂在
  // 文档上，下一次查找高亮刷新时才被覆盖，等于漏了一个常驻的装饰集合。
  undoFlashTimer = window.setTimeout(() => {
    undoFlashTimer = undefined;
    if (editor) setUndoFlash(editor.view, []);
  }, 1800);
}

/* ------------------------------------------------------------------ *
 * 查找 / 替换面板（Ctrl+F / Ctrl+H）
 *
 * 为什么必须自己画：VS Code 的查找框只存在于文本编辑器里。自定义编辑器是
 * webview，`enableFindWidget` 属于 `WebviewPanelOptions`，而
 * `registerCustomEditorProvider` 的 options 里根本没有这一项（1.90 的类型定义
 * 只有 retainContextWhenHidden / supportsMultipleEditorsPerDocument），所以
 * 没有任何开关可拨。Ctrl+F 在富文本视图里此前无处可去 —— 用户报的就是这个。
 *
 * 实测（scripts/probe/search-panel.mjs）：Ctrl+F / Ctrl+H **能**到达渲染层
 * 自己的 keydown，不像 Ctrl+. 那样被工作台认领，所以不需要走宿主 keybinding
 * 转发那条路。
 *
 * 面板只管画与收键；文档的读写在下面这个 bridge 里，全部经由 ProseMirror 事务，
 * 因此替换是可撤销的、且序列化只看文档本身。
 * ------------------------------------------------------------------ */

/** 搜索用的文档文本索引。每次查询重建一次，面板开着时随事务重建。 */
function searchIndex() {
  return buildSearchIndex(editor.state.doc);
}

/** 文本区间 → 文档区间；跨块的命中在这里被丢掉（见 searchIndex.ts）。 */
function docRange(index: ReturnType<typeof buildSearchIndex>, match: Match) {
  return rangeToDoc(index, match.from, match.to);
}

const searchPanel = createSearchPanel({
  text: () => searchIndex().text,
  // 跨块的命中丢掉：那是「文档」接「内容」被当成一个短语的情况，替换它会把两段
  // 合成一段。索引本身看不出这件事（它只认字符偏移），所以过滤放在这里 —— 计数、
  // 高亮、替换全部于是走同一份清单，面板不会先报一个数、替换时又少改几个。
  validMatches: matches => {
    const index = searchIndex();
    return matches.filter(match => rangeToDoc(index, match.from, match.to) !== null);
  },
  selectionText: () => {
    const { from, to } = editor.state.selection;
    if (from === to) return '';
    return editor.state.doc.textBetween(from, to, '\n', ' ');
  },
  caretOffset: () => {
    // 光标在文档里的位置换算成索引里的字符偏移：打开面板的人正在这里读，
    // 下一次命中应该在**他前面**，而不是文件开头。
    return docToOffset(searchIndex(), editor.state.selection.from);
  },
  highlight: (matches, current) => {
    const index = searchIndex();
    // 传进来的命中都过了 validMatches，所以每个都一定画得出来；`map` 而不是
    // `filter` 是刻意的——过滤会让下标与 `current` 错位，高亮就跳到别的命中上。
    const ranges = matches.map(match => docRange(index, match)!);
    setSearchHighlights(editor.view, ranges, current);
  },
  reveal: match => {
    const index = searchIndex();
    const range = docRange(index, match);
    if (!range) return;
    // 选区放进文档位置：面板关掉后光标就停在这一处，用户接着改就行。
    // **不**调 `commands.focus()`：那会把焦点从查找框抢走，用户就没法接着打字了。
    const tr = editor.state.tr.setSelection(TextSelection.create(editor.state.doc, range.from, range.to));
    tr.setMeta('addToHistory', false);
    editor.view.dispatch(tr);
    // 滚动自己算：面板持有焦点时 ProseMirror 不会同步 DOM 选区
    // （`editorOwnsSelection` 为 false），`scrollIntoView` 也就不会由它触发。
    //
    // 命中一律居中，而不是「快出屏了才挪一点」。原先的逻辑只在距边缘 40px 以内时
    // 滚动，于是「离边缘还差一点点」的命中完全不滚——用户在屏幕上看不到它，报的就
    // 是「有时候屏幕中找不到」。居中也比贴边更好找：眼睛自然落在屏幕中间。
    // 取 `from` 与 `to` 两端的中点，跨行命中也能落在正中。
    const start = editor.view.coordsAtPos(range.from);
    const end = editor.view.coordsAtPos(range.to);
    if (start && end) {
      scrollToCenterY(editorHost, (start.top + end.bottom) / 2, 'auto');
    } else if (start) {
      scrollToCenterY(editorHost, (start.top + start.bottom) / 2, 'auto');
    }
  },
  replace: (matches, replacement, flags) => {
    const index = searchIndex();
    // 一次事务、从后往前替换：从后往前是仓库里既有的做法（见 MermaidNormalize），
    // 前面替换过的高位置不会让后面的低位置失效。一次事务 = 一次撤销。
    const tr = editor.state.tr;
    let applied = 0;
    for (let at = matches.length - 1; at >= 0; at -= 1) {
      const range = docRange(index, matches[at]);
      if (!range) continue;
      // `$1`/`$&` 只在正则模式展开；字面模式里替换文本就是字面文本。
      const text = expandReplacement(replacement, matches[at], flags);
      tr.insertText(text, range.from, range.to);
      applied += 1;
    }
    if (applied === 0) return;
    editor.view.dispatch(tr);
    // 焦点仍在查找框：替换完接着按回车找下一个，是查找替换的常态节奏。
    // 高亮由插件按 step map 重映射（见 extensions/searchHighlight.ts），
    // 不需要在这里重画；再画一次反而会与「替换后的文档」对不上。
  },
  focusEditor: () => editor?.commands.focus(),
});


/**
 * Put the line at `fileLine` (1-based) at the top of the rich view - without
 * touching the caret.
 *
 * The mirror of `viewport.line`. Used when the SOURCE pane is scrolled: the
 * user is reading the raw text, so the rich view has to catch up. Selection is
 * deliberately not moved - scrolling a pane is not editing, and moving the
 * caret would make the two panes fight over where the next keystroke lands.
 *
 * Interpolated inside the block, exactly like `topVisibleSourceLine` does in the
 * other direction. Top-aligning the block instead would make the two directions
 * disagree: the rich view would report the block's FIRST line no matter where in
 * the block it landed, and the pane would be dragged back up to that line. Doing
 * both proportionally is what makes a round trip come back where it started.
 */
function revealSourceLineTop(fileLine: number): void {
  // The host speaks file lines; the block map below counts body lines.
  const spot = sourceLineToSpot(fileLine - linesAboveBody(frontMatter, bodyPrefix));
  if (!spot) return;
  const dom = editor.view.nodeDOM(spot.pos) as HTMLElement | null;
  if (!dom || dom.nodeType !== Node.ELEMENT_NODE) return;
  const hostRect = editorHost.getBoundingClientRect();
  const rect = (dom as HTMLElement).getBoundingClientRect();
  editorHost.scrollTop += rect.top - hostRect.top + spot.fraction * rect.height;
}

/**
 * The ProseMirror position of the top-level block holding source line `line`,
 * plus how far INTO that block the line sits (0…1 of the block's source span).
 *
 * Inverse of `topVisibleSourceLine`: same cached block -> line map, searched
 * backwards for the last block that starts at or before `line`. A line in the
 * middle of a block belongs to that block; `fraction` says where. A single-line
 * block, or one whose successor starts on the same line, yields fraction 0 -
 * there is nothing to interpolate across, and top-aligning is then exact.
 *
 * Returns null when the line precedes every block (or there is no map), and the
 * caller leaves the viewport alone.
 */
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

/**
 * Transient feedback, anchored where the user is actually looking.
 *
 * Kept separate from the banner on purpose: the banner means "something is wrong
 * and stays wrong", this means "that key did something".
 *
 * It takes an anchor instead of always centring at the bottom because a toast
 * parked at the far corner is the same failure as the top-of-window input box:
 * the user has to hunt for the reply to their own action. When we know where the
 * gesture happened (the caret, the click), the notice belongs there.
 */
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

/**
 * Requests that genuinely need the host: a native file dialog, a workbench
 * command. Prompting for TEXT is deliberately absent — the host's input box is
 * drawn at the top of the window, so text prompts are drawn in the webview at
 * the anchor instead (see `anchoredPrompt.ts`).
 */
type HostRequest =
  | 'insertImage'
  | 'toggleSourceMode'
  | 'focusOutline'
  | 'toggleSidebar'
  | 'docx.exportDialog'
  | 'docx.exportAgain'
  | 'diagnostics';

function requestHost(request: HostRequest, line?: number): void {
  vscode.postMessage(line === undefined ? { type: 'host.request', request } : { type: 'host.request', request, line });
}

const modes = { focus: false, typewriter: false };

/**
 * Focus mode needs to know which block the caret is in. Marking it with an
 * attribute is cheaper and more reliable than trying to express ":has(caret)"
 * in CSS.
 */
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
  focusOutline: () => requestHost('focusOutline'),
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

/** `Mod` → `Ctrl` for the human-readable shortcut hint in tooltips. */
function humanShortcut(keys: string): string {
  return keys.replace(/\bMod\b/g, 'Ctrl');
}

/** Toolbar button groups. `binding.run` is shared with the keyboard, so a mouse
 * click and the keystroke can never disagree about what a command does.
 *
 * IMPORTANT: this is a FUNCTION, not a top-level const. esbuild folds the
 * shortcut bindings into the same bundle; a top-level `toolbarGroups` would be
 * evaluated before `TYPORA_BINDINGS` is initialized (模块提升顺序), throwing
 * `Cannot read properties of undefined (reading 'Mod+B')` at load — which is
 * exactly the "类型错误" reported on startup. Building lazily after the editor
 * exists guarantees the bindings are ready.
 */
function buildToolbarGroups(): ToolbarGroup[] {
  return [
    {
      name: '格式',
      buttons: tbList(['Mod+B', 'Mod+I', 'Mod+U', 'Alt+Shift+5', 'Mod+Shift+`']),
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
      buttons: tbList(['Mod+K', 'Mod+Shift+I', 'Mod+T', 'Mod+Shift+K']),
    },
    {
      name: '视图',
      buttons: [tbSpell(), tbZoomOut(), tbZoomLevel(), tbZoomIn()],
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
  'Mod+K': () => editor?.isActive('link') ?? false,
  'Mod+Shift+I': () => false, // 图片插入无激活态
};

function tbOf(key: string): ToolbarButton | null {
  const binding = TYPORA_BINDINGS.find(b => b.keys === key);
  // 找不到绑定时返回 null（上层过滤），绝不 throw——模块顶层抛错会杀死整个
  // webview，编辑器永远不 ready（真机曾以「timeout waiting for webview ready」
  // 暴露过这一类问题）。
  if (!binding) return null;
  const ctx = () => ({
    editor: editor!,
    host: hostBridge,
    toggleFocusMode: () => {},
    toggleTypewriterMode: () => {},
  });
  return {
    id: key.replace(/[^A-Za-z0-9]/g, '-'),
    label: binding.label,
    hint: humanShortcut(binding.typora),
    isActive: ACTIVE_BY_BINDING[key] ?? (() => false),
    isDisabled: () => !editor,
    // 按钮不另写命令，只调 `binding.run`——键盘与鼠标因此永远走同一条路径，
    // 「Ctrl+A 之后代码块关不掉」的修法也就自动对工具栏生效。
    run: () => { binding.run(ctx()); refocusEditorUnlessOverlay(); },
  };
}

/**
 * Should the rich editor take the keyboard back after a command ran?
 *
 * The old wrapper was `binding.run(ctx); editor.commands.focus();` with no
 * question asked, which is wrong whenever the command just opened something the
 * user must type into or arrow through:
 *  - `Ctrl+K` opens the anchored link prompt and focuses its input. The trailing
 *    `focus()` on the editor yanked the caret straight back out, so the user had
 *    to CLICK the box they had just summoned. Reported by the user.
 *  - `Alt+.` opens the suggestion menu, which is keyboard-navigable. Stealing
 *    focus made ↑/↓ dead.
 * Formatting buttons have no such overlay and still must return focus to the
 * document, so this is a question, not a removal.
 */
function refocusEditorUnlessOverlay(): void {
  if (promptOpen() || contextMenuOpen() || exportDialogOpen()) return;
  editor?.commands.focus();
}

/** 过滤掉因缺绑定而返回 null 的按钮（不允许 null 进按钮列表）。 */
function tbList(keys: string[]): ToolbarButton[] {
  return keys.map(tbOf).filter((b): b is ToolbarButton => b !== null);
}

function tbHeading(level: 1 | 2 | 3): ToolbarButton {
  const label = `标题 ${level}`;
  const hint = `Ctrl+${level}`;
  return {
    id: `heading-${level}`,
    label: `H${level}`,
    hint,
    // 两参形式，不是 `isActive({ heading: { level } })` —— 后者在 TipTap 3 里
    // 恒为 false（对象形式把 name 传成 null，见 `shortcuts.ts` 里 headingLevel
    // 的注释与实测），按钮于是永远不亮。
    isActive: () => editor?.isActive('heading', { level }) ?? false,
    isDisabled: () => !editor,
    run: () => { editor!.chain().focus().toggleHeading({ level }).run(); },
  };
}

/* ------------------------------------------------------------------ *
 * 视图组：拼写开关 + 缩放。
 *
 * 这两件事原本只能靠「知道有这回事」才能用上：拼写检查一直开着且没有任何开关，
 * 缩放则完全不存在。放进工具栏是用户「不用找」的前提。
 * ------------------------------------------------------------------ */

/** 拼写检查开关。提示里写明「仅英文」——中文本来就不查（没有词边界），
 *  不写清楚会被当成「这功能坏了」。 */
function tbSpell(): ToolbarButton {
  return {
    id: 'spell-toggle',
    label: '拼写',
    hint: '仅英文',
    isActive: () => spellEnabled(spellState),
    isDisabled: () => !editor,
    run: () => {
      const turningOn = !spellEnabled(spellState);
      void setSpellEnabled(turningOn).then(() => {
        toolbar.refresh();
        toast(turningOn ? '拼写检查已开启（仅英文）' : '拼写检查已关闭');
      });
    },
  };
}

function tbZoomIn(): ToolbarButton {
  return {
    id: 'zoom-in',
    label: 'A+',
    hint: 'Ctrl+滚轮',
    isActive: () => false,
    isDisabled: () => zoomLevel >= MAX_ZOOM,
    run: () => applyEditorZoom(stepZoom(zoomLevel, 1)),
  };
}

function tbZoomOut(): ToolbarButton {
  return {
    id: 'zoom-out',
    label: 'A-',
    hint: 'Ctrl+滚轮',
    isActive: () => false,
    isDisabled: () => zoomLevel <= MIN_ZOOM,
    run: () => applyEditorZoom(stepZoom(zoomLevel, -1)),
  };
}

/** 百分比按钮：既是「当前多少」的显示，也是「点一下回 100%」的复位。
 *  100% 时禁用——已经在默认档位，再点没有意义。 */
function tbZoomLevel(): ToolbarButton {
  return {
    id: 'zoom-reset',
    label: '100%',
    hint: '点击恢复',
    isActive: () => zoomLevel !== 1,
    isDisabled: () => zoomLevel === 1,
    dynamicLabel: () => ({ label: zoomLabel(zoomLevel), hint: zoomLevel === 1 ? '' : '点击恢复 100%' }),
    run: () => applyEditorZoom(1),
  };
}

/** Toolbar hidden state persisted in the webview so tab switches keep it. */
function toolbarHidden(): boolean {
  const s = vscode.getState<{ toolbarHidden?: boolean }>();
  return s?.toolbarHidden ?? false;
}
function persistToolbarHidden(hidden: boolean): void {
  void vscode.setState(mergeState(vscode.getState<unknown>(), { toolbarHidden: hidden }));
}

// 工具栏延迟到 createEditor 之后构建：buildToolbarGroups 依赖 TYPORA_BINDINGS
// 已初始化（模块提升顺序问题，见 buildToolbarGroups 注释）。此处先声明句柄，
// 由 createEditor 完成后的 setupToolbar() 填充。
let toolbar: ReturnType<typeof createToolbar>;

function setupToolbar(): void {
  toolbar = createToolbar(buildToolbarGroups(), persistToolbarHidden, !toolbarHidden());
  // 组装 DOM：banner（告警）→ toolbar → 编辑器。按钮 run 用的是闭包里的
  // editor，此时 editor 已就绪。root 在第 49-50 行已空值守卫。
  root!.insertBefore(toolbar.el, editorHost);
  // 缩放档位来自上一次会话，要在按钮第一次渲染前就恢复，否则工具栏会先显示
  // 100%、再跳成 110%（用户看得见的那一下闪烁）。
  zoomLevel = readZoom();
  zoomSurface.setZoom(zoomLevel);
  toolbar.refresh();
}

/* ------------------------------------------------------------------ *
 * Right-click menu + export dialog.
 *
 * VS Code never fires `editor/context` for a custom editor, so the rich view
 * owns its own menu. Items are rebuilt on every gesture because availability
 * depends on the live selection.
 * ------------------------------------------------------------------ */

function sendExportDialog(action: ExportDialogAction): void {
  vscode.postMessage({ type: 'export.dialog', ...action });
}

/**
 * Right-click hit-test for the block-level nodes whose deletion needs a whole-node
 * selection (Mermaid, block math).
 *
 * It both finds the node and MAKES the selection, because the menu's action is
 * `deleteSelection()`: without moving the selection first, "删除图表" would
 * delete whatever was selected before the right-click - a table row, say.
 */
function blockNodeAt(x: number, y: number): { kind: 'mermaid' | 'blockMath' } | null {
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
    if (node.type.name !== 'mermaid' && node.type.name !== 'blockMath') continue;
    const start = $pos.before(depth);
    editor.commands.setNodeSelection(start);
    return { kind: node.type.name === 'mermaid' ? 'mermaid' : 'blockMath' };
  }
  return null;
}

function contextMenuItems(x: number, y: number): ContextMenuItem[] {
  const items: ContextMenuItem[] = [];

  // 表格操作放在最前面：右键点在表格里时，用户要的多半就是增删行列。
  //
  // 先把光标放进右键的那一格 —— 右键本身不改选区（ProseMirror 的 contextmenu
  // handler 只 endComposition），不搬的话「删行」会删掉光标所在的那一行，而不是
  // 右键点到的那一行。搬完再判 `isActive('table')` 才是「这一格在表格里」的意思。
  let inTable = false;
  try {
    const hit = editor?.view.posAtCoords({ left: x, top: y })?.pos;
    if (hit !== undefined && editor) inTable = selectTableCellAt(editor, hit);
  } catch {
    inTable = false;
  }
  if (inTable && editor) {
    items.push(...tableMenuItems(editor));
    items.push({ id: 'sep-table', label: '', separator: true });
  }

  // 右键点在图上/公式上：直接给「删除」，不必先进编辑态再清空。
  // mermaid 的语言标记在节点上、不在文字里，所以清空文字会留下 ``` 围栏——
  // 这正是用户报的「删不干净」。整块删除才是他要的那个结果。
  const block = blockNodeAt(x, y);
  if (block) {
    items.push({
      id: `delete-${block.kind}`,
      label: `删除${block.kind === 'mermaid' ? '图表' : '公式'}`,
      hint: 'Del',
      danger: true,
      run: () => {
        if (!editor) return;
        // 记下删除前的位置：右键菜单已把光标放进目标块，撤销时回到这里，
        // 而不是 prosemirror-history 推导出的「被删范围末端」。
        rememberPreDeleteAnchor(editor);
        editor.chain().focus().deleteSelection().run();
      },
    });
    items.push({ id: 'sep-block', label: '', separator: true });
  }

  // 编辑工具栏被隐藏时，右键提供「显示编辑工具栏」找回。
  if (!toolbar.isVisible()) {
    items.push({
      id: 'toolbar-show',
      label: '显示编辑工具栏',
      hint: '加粗 / 斜体 / 标题…',
      run: () => toolbar.show(),
    });
    items.push({ id: 'sep-toolbar', label: '', separator: true });
  }

  // Spelling suggestions: only when the right-click landed inside a red-squiggled
  // word. The menu is built per-gesture, so x/y is the click point.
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

  if (spell && spell.suggestions.length > 0) {
    for (const suggestion of spell.suggestions) {
      items.push({
        id: `spell-${suggestion}`,
        label: suggestion,
        hint: '拼写建议',
        run: () => replaceMisspelling(editor, spell!.from, spell!.to, suggestion),
      });
    }
    items.push({
      id: 'spell-ignore',
      label: `忽略「${spell.word}」`,
      run: () => {
        spellState.ignored[spell!.word.toLowerCase()] = true;
        persistSpellState();
        dispatchSpellRefresh(editor);
      },
    });
    items.push({ id: 'sep-spell', label: '', separator: true });
  }

  if (!editor?.state.selection.empty) {
    items.push({
      id: 'copy',
      label: '复制',
      hint: 'Ctrl+C',
      run: () => {
        const { from, to } = editor.state.selection;
        void navigator.clipboard?.writeText(editor.state.doc.textBetween(from, to, '\n'));
      },
    });
    items.push({ id: 'sep-copy', label: '', separator: true });
  }
  items.push(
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
    { id: 'sep-doc', label: '', separator: true },
    { id: 'source', label: '打开原始源码', hint: '并排', run: () => requestHost('toggleSourceMode', topVisibleFileLine()) },
    { id: 'diagnostics', label: '显示诊断', run: () => requestHost('diagnostics') }
  );
  return items;
}

// 菜单关闭后把键盘还给编辑器：菜单把焦点放在自己身上才收得到 ↑/↓，所以它一
// 消失，焦点就落到 body，之后打字没有任何反应。除非接着弹出了别的浮层（输入框
// /导出对话框），那时焦点应该归那个浮层。
const contextMenu = attachContextMenu(editorHost, contextMenuItems, refocusEditorUnlessOverlay);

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
  openSettings: () => sendExportDialog({ action: 'openSettings' }),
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

/**
 * Edit a formula in place.
 *
 * The prompt opens at the formula, prefilled with its LaTeX, so changing `$a+b$`
 * to `$a-b$` is one edit instead of delete-then-retype. An empty submission
 * deletes the formula - that is the natural meaning of "leave it blank", and it
 * saves the user from a separate delete gesture.
 *
 * The node is looked up by position at submit time: the document may have moved
 * under an open prompt (an agent writing the file, say), and writing to a stale
 * position would corrupt the block next door.
 */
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

editor = createEditor(editorHost, { mermaidTheme: options.mermaidTheme, mermaidLook: options.mermaidLook }, {
  onDocumentChanged: () => {
    // A local edit means the host's next push, if any, is genuinely different.
    lastKnownContent = null;
    markActiveBlock();
    typewriterScroll();
    sync.markDirty();
    // 查找面板开着时，每次改动都要重算命中：用户就是一边搜一边改。
    // 面板关着时这个调用立刻返回，99% 的会话一分钱不花。
    refreshSearchPanel();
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
  },
  toggleTypewriterMode: () => {
    modes.typewriter = !modes.typewriter;
    editorHost.classList.toggle('is-typewriter-mode', modes.typewriter);
    typewriterScroll();
  },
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
// 编辑器就绪后再建工具栏：TYPORA_BINDINGS / editor 都已初始化（模块提升顺序，
// 见 buildToolbarGroups 注释），避免加载期 "Cannot read properties of undefined"。
setupToolbar();
// 格式化工具栏的激活态跟随当前选区：光标进了加粗段，按钮就点亮。
editor.on('selectionUpdate', () => toolbar.refresh());
editor.on('transaction', () => toolbar.refresh());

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
      viewportWatch = false;
      lastPostedLine = undefined;
      setResourceBase(message.resourceBase);
      applyTypography();
      applySpellOptions();
      sync.applyFromHost(message.content, message.documentVersion, applyContent);
      documentVersion = message.documentVersion;
      restorePresentationState();
      if (message.loss) showLossReport(message.loss);
      break;
    case 'sync':
      sync.applyFromHost(message.content, message.documentVersion, applyContent);
      documentVersion = message.documentVersion;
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
    case 'options':
      options = message.options;
      setResourceBase(message.resourceBase);
      applyTypography();
      // 改了自定义词表要立刻重新标一遍，否则要等下一次编辑才生效。
      applySpellOptions();
      break;
    case 'reveal.heading':
      revealHeading(message.text, message.level);
      break;
    case 'reveal.line':
      revealSourceLineTop(message.line);
      break;
    case 'viewport.watch':
      setViewportWatch(message.watch);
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
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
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
        if (key === 'h') searchPanel.openReplace();
        else searchPanel.openFind();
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

/**
 * 拼写快捷修复（Ctrl+.）：在光标处弹候选建议菜单，让用户从建议里选。
 *
 * 不自动替换第一个——候选排序并不总能命中最优词（suggest 曾经把 woold
 * 排在 world 前，自动替换就把 wrold 改成同样错的 woold），让用户从建议里选。
 */
/**
 * 拼写词典是独立 chunk（默认关闭时不下载）。开启、或用到依赖词典的功能
 * （Alt+. 快捷修复 / 右键建议）之前，先确保它已就位。
 */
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

/**
 * Undo/redo ownership.
 *
 * The first version of this guard sat on `window` in the CAPTURE phase and
 * called `preventDefault()` + `stopPropagation()`. Capture runs on the way DOWN
 * to the target, so the event was killed before ProseMirror's own keymap ever
 * saw it - Ctrl+Z did nothing at all. That is the bug the user reported.
 *
 * Correct shape: let ProseMirror handle it first (its listener on `view.dom`
 * is registered before ours, and it calls `preventDefault()` when it acts),
 * then stop the chord from bubbling out to the workbench. If it reaches VS
 * Code, the workbench undoes the TextDocument a second time, rewriting the file
 * under the renderer and raising "changed outside the editor" on every Ctrl+Z.
 */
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


/**
 * Teardown: with `retainContextWhenHidden: false` the frame can be destroyed at
 * any moment, and a closing webview's messages are not guaranteed to arrive.
 * Flush synchronously on unload so nothing typed in the last 400 ms is lost.
 */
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

/**
 * Losing focus / visibility = the user is looking somewhere else, and the two
 * panes share ONE TextDocument. Push the debounced keystrokes into it NOW, so
 * the other pane (or VS Code's save prompt, on closing the last tab) sees the
 * current bytes instead of a version up to 400 ms old.
 *
 * `beforeunload` alone is not enough: a closing webview's messages are not
 * guaranteed to be delivered, while `blur` fires reliably before the tab is
 * hidden or disposed.
 */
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
