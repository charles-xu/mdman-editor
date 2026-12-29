/**
 * Versioned contracts between the extension host and the webview renderer.
 *
 * A resolved `postMessage()` is NOT proof the receiver applied it; a hidden
 * webview can be destroyed; two splits can briefly hold different unsent
 * content. So every versioned edit carries an identity and the host answers
 * with an explicit acknowledgement bound to that identity.
 */
import type { DocumentCounts } from './textStats';

export const PROTOCOL_VERSION = 1 as const;

/** Image MIME -> extension, for the one decision both sides make: what to call a pasted image. */
export const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
};

type Msg<T extends string, P = unknown> = { type: T } & P;

export type EditReason = 'typing' | 'save-policy';

export interface EditorOptions {
  blankLines: 'preserve' | 'normalize';
  imageFolder: string;
  mermaidTheme: string;
  mermaidLook: 'classic' | 'handDrawn' | 'neo';
  /** 编辑区字体族（空 = 跟随 VS Code editor.font-family）。 */
  fontFamily: string;
  /** 编辑区字号 px（0 = 跟随 VS Code editor.font-size）。 */
  fontSize: number;
  /** 编辑区行距（1.0 ~ 2.5，0 = 用默认 1.7）。 */
  lineHeight: number;
  /** 段落之间的悬空距离，em（0 = 用默认 0.7）。 */
  paragraphSpacing: number;
  /** 标题自动编号（`mdman.headingNumbering`），只影响显示与导出副本，不写入 Markdown。 */
  headingNumbering: 'off' | 'auto';
  /** 自动配对括号与引号（`mdman.autoPair`），只影响键入，不改已有内容。 */
  autoPair: boolean;
  /** 自定义快捷键（`mdman.shortcuts`）：动作 ID → 组合键；未列出的用默认。 */
  shortcuts?: Record<string, string>;
  /** User word list (`mdman.spell.words`) merged into the dictionary lookup. */
  spellWords?: string[];
  /** Words forced to be flagged (`mdman.spell.flag`) even though the dictionary knows them. */
  spellFlag?: string[];
}

/** One renderer edit. Only one may be unacknowledged at a time. */
export type EditMessage = Msg<'edit', {
  protocolVersion: typeof PROTOCOL_VERSION;
  editId: string;
  viewGeneration: string;
  localRevision: number;
  /** Document version this edit was serialized against. */
  baseDocumentVersion: number;
  content: string;
  editReason: EditReason;
}>;

export type ReadyMessage = Msg<'ready', { protocolVersion: typeof PROTOCOL_VERSION; viewGeneration: string }>;
export type SaveRequestMessage = Msg<'save.request', { requestId: string }>;

/**
 * Host -> renderer: push everything you hold out to the document now.
 * Sent before closing one of the two panes and before the shared autosave;
 * the renderer answers `save.flushed` only once the last queued edit is acked.
 */
export type FlushRequestMessage = Msg<'save.flush', { requestId: string }>;
export type FlushedMessage = Msg<'save.flushed', { requestId: string }>;

export type ImagePasteMessage = Msg<'image.paste', {
  requestId: string;
  name: string;
  /** base64 without the data: prefix. */
  dataBase64: string;
}>;

export type LinkOpenMessage = Msg<'link.open', { href: string }>;

/** Ask the host to open the raw Markdown beside the rich view at `line` (1-based, body-relative). */
export type SourceOpenMessage = Msg<'source.open', {
  /** 1-based FILE line to reveal, when known. */
  line?: number;
}>;

/**
 * Where the rich view is looking: the block at the top of its viewport, as a
 * 1-based FILE line (front matter included). The renderer reports once and the
 * host fans out to the source pane and outline.
 */
export type ViewportLineMessage = Msg<'viewport.line', { line: number }>;

/** Put the block at `line` at the top of the rich view without moving the caret. */
export type RevealLineMessage = Msg<'reveal.line', {
  /** 1-based FILE line. */
  line: number;
  /** True for index/target jumps (center + highlight); false/omitted for source-pane scroll sync. */
  highlight?: boolean;
}>;

export type EditAck = Msg<'edit.ack', {
  protocolVersion: typeof PROTOCOL_VERSION;
  editId: string;
  accepted: boolean;
  /** True when the host kept the original bytes because the change was cosmetic. */
  suppressed: boolean;
  documentVersion: number;
}>;

export type InitMessage = Msg<'init', {
  protocolVersion: typeof PROTOCOL_VERSION;
  content: string;
  documentVersion: number;
  viewGeneration: string;
  options: EditorOptions;
  /** Webview-resolvable URI of the document directory, with a trailing slash. */
  resourceBase: string;
  /** Inline HTML the rich view cannot keep, computed by the host. */
  loss: LossReportDto;
}>;

/** Mirror of the host's LossReport, kept structural so the webview needs no vscode import. */
export interface LossReportDto {
  findings: Array<{ tag: string; count: number; line: number; formattingOnly: boolean }>;
  total: number;
  semantic: boolean;
  summary: string;
}

/** Host-originated content change (disk write, Git operation, another editor). */
export type SyncMessage = Msg<'sync', {
  content: string;
  documentVersion: number;
  source: 'external' | 'replay';
}>;

/**
 * The file's own bytes, for the renderer's block -> source-line map. Carried
 * separately from `sync` because a basis update must touch only the map and
 * never rebuild the document.
 */
export type BasisMessage = Msg<'anchor.basis', { content: string }>;

export type ImageSavedMessage = Msg<'image.saved', {
  requestId: string;
  /** Ready to drop into `![]()`; relative to the document unless it could not be. */
  path: string | null;
  /** Webview-resolvable URI for immediate display. */
  previewUri: string | null;
  error?: string;
}>;

export type OptionsMessage = Msg<'options', { options: EditorOptions; resourceBase: string }>;

/** Scroll the rich view to the block matching a heading from the outline tree. */
export type RevealHeadingMessage = Msg<'reveal.heading', {
  text: string;
  level: number;
  /** 0-based source line, used only as a tiebreaker. */
  line: number;
}>;

export function isEditMessage(value: unknown): value is EditMessage {
  const m = value as EditMessage;
  return (
    !!m &&
    m.type === 'edit' &&
    typeof m.editId === 'string' &&
    typeof m.viewGeneration === 'string' &&
    typeof m.content === 'string'
  );
}

/** Renderer-side uncaught errors, forwarded so the host can surface them. */
export type LogMessage = Msg<'log', { level: 'error' | 'warn' | 'info'; message: string }>;

export interface Diagnostics {
  viewType: string;
  ready: boolean;
  documentVersion: number;
  /** Bytes of HTML the webview received - proves the bundle was resolved. */
  htmlBytes: number;
  /** Uncaught renderer errors, CSP violations included. */
  errors: string[];
  /** How many proposed serializations the host refused to write. */
  suppressed: number;
  /** How many blocks the stitcher rewrote in total. */
  rewrittenBlocks: number;
  /** How many host-issued echoes were skipped before they could rebuild a view. */
  echoSkips: number;
}

/** Ask the renderer to simulate typing through the real DOM input pipeline. */
export type SelfTestTypingMessage = Msg<'selftest.typing', { requestId: string; sequences: string[] }>;
export type SelfTestTypingResultMessage = Msg<'selftest.typing.result', {
  requestId: string;
  results: Array<{ input: string; blocks: string[]; markdown: string; error?: string }>;
}>;

/* ------------------------------------------------------------------ *
 * DOCX export dialog.
 * Rendered inside the editor webview; the host owns every decision.
 * ------------------------------------------------------------------ */

export interface ExportTemplateDto {
  /** `scope:name` - unique across the two libraries; this is the select value. */
  key: string;
  name: string;
  scope: 'global' | 'project';
  hasFurniture: boolean;
  /** Human-readable furniture tags, e.g. ['页眉','页脚','背景']. */
  furniture: string[];
  profilePath: string;
}

/** Why export cannot run right now; the dialog shows this INSTEAD of the form. */
export interface ExportBlocker {
  kind: 'pandoc' | 'skill';
  title: string;
  detail: string;
  /** Copyable install command, when one exists. */
  command?: string;
  url?: string;
}

export interface ExportDialogState {
  fileName: string;
  outputPath: string;
  templates: ExportTemplateDto[];
  /** `scope:name` of the template to pre-select, or null for 不使用模板. */
  lastTemplate: string | null;
  /** Global library - where new templates go by default. */
  templateFolder: string;
  /** Workspace library; null when no folder is open. */
  projectTemplateFolder: string | null;
  /** Global templates hidden behind a project one with the same name. */
  shadowedTemplates?: string[];
  blocked?: ExportBlocker;
  /** One-off line to show after the host changed the library (create/delete). */
  notice?: string;
  /** Bumped on every host push so the dialog can tell host changes from its own edits. */
  revision: number;
  /** Present = the dialog shows the 新建模板 step INSTEAD of the form. */
  newTemplate?: ExportNewTemplateDraft;
}

/** The in-dialog 新建模板 step: a source DOCX already picked, name still to type. */
export interface ExportNewTemplateDraft {
  sourcePath: string;
  /** Prefill: the file stem. The user can still rename it. */
  suggestedName: string;
  /** 全局 is the default; 项目 keeps it in the repo so it can be committed. */
  scope: 'global' | 'project';
  /** Why the previous 创建 attempt failed, shown next to the name field. */
  error?: string;
}

export interface ExportDialogValues {
  /** `scope:name`, or null for 不使用模板. */
  templateKey: string | null;
  outputPath: string;
}

export type ExportDialogAction =
  | { action: 'submit'; values: ExportDialogValues }
  | { action: 'cancel' }
  | { action: 'browse' }
  | { action: 'newTemplate' }
  | { action: 'newTemplatePick' }
  | { action: 'newTemplateCreate'; name: string; sourcePath: string; scope: 'global' | 'project' }
  | { action: 'newTemplateBack' }
  | { action: 'abort' }
  | { action: 'deleteTemplate'; key: string };

export type ExportDialogMessage = { type: 'export.dialog' } & ExportDialogAction;

export type ExportDialogOpenMessage = Msg<'export.dialog.open', { state: ExportDialogState }>;
export type ExportDialogStateMessage = Msg<'export.dialog.state', { state: ExportDialogState }>;
export type ExportDialogPathMessage = Msg<'export.dialog.path', { outputPath: string }>;
export type ExportDialogBusyMessage = Msg<'export.dialog.busy', { busy: boolean; label?: string }>;
export type ExportDialogProgressMessage = Msg<'export.dialog.progress', { label: string }>;
export type ExportDialogResultMessage = Msg<'export.dialog.result', { ok: boolean; message?: string }>;

/** 宿主请求渲染层执行拼写快捷修复（Ctrl+.）；VS Code 把 Ctrl+. 路由给 Quick Fix，不到 webview。 */
export type QuickFixSpellingMessage = Msg<'quickFixSpelling'>;

/** Renderer -> host: live word / character counts for the document and selection, throttled. */
export type StatsMessage = DocumentCounts & { type: 'stats' };

/** 渲染层按文档覆盖了标题自动编号，宿主据此让大纲按同一开关显示。 */
export type HeadingNumberingSetMessage = Msg<'headingNumbering.set', { enabled: boolean }>;

/** 渲染层「快捷键设置」面板保存：宿主写入 `mdman.shortcuts`。 */
export type ShortcutsSetMessage = Msg<'shortcuts.set', { shortcuts: Record<string, string> }>;


/* ------------------------------------------------------------------ *
 * Review threads (sidecar JSON, no Markdown pollution).
 * ------------------------------------------------------------------ */
export interface ReviewAnchorDto {
  quote: string;
  blockIndex?: number;
  line?: number;
  prefix?: string;
  suffix?: string;
}
export interface ReviewCommentDto {
  id: string;
  author: string;
  createdAt: string;
  body: string;
}
export interface ReviewThreadDto {
  id: string;
  status: 'open' | 'resolved';
  createdAt: string;
  author: string;
  anchor: ReviewAnchorDto;
  comments: ReviewCommentDto[];
}
export type ReviewSyncMessage = Msg<'review.sync', { threads: ReviewThreadDto[] }>;
export type ReviewAddMessage = Msg<'review.add', {
  quote: string;
  blockIndex?: number;
  line?: number;
  prefix?: string;
  suffix?: string;
  body: string;
}>;
export type ReviewRevealMessage = Msg<'review.reveal', { id: string }>;
export type ReviewReplyMessage = Msg<'review.reply', { id: string; body: string }>;
export type ReviewResolveMessage = Msg<'review.resolve', { id: string }>;
export type ReviewDeleteMessage = Msg<'review.delete', { id: string }>;
export type ReviewEditMessage = Msg<'review.edit', { threadId: string; commentId: string; body: string }>;

export type HostToWebview =
  | InitMessage
  | SyncMessage
  | BasisMessage
  | EditAck
  | ImageSavedMessage
  | OptionsMessage
  | RevealHeadingMessage
  | RevealLineMessage
  | SelfTestTypingMessage
  | SelfTestMermaidMessage
  | SelfTestKeysMessage
  | ViewportWatchMessage
  | ExportDialogOpenMessage
  | ExportDialogStateMessage
  | ExportDialogPathMessage
  | ExportDialogBusyMessage
  | ExportDialogProgressMessage
  | ExportDialogResultMessage
  | QuickFixSpellingMessage
  | FlushRequestMessage
  | LintOpenMessage
  | LintPathsMessage
  | ReviewSyncMessage
  | ReviewRevealMessage;

export type WebviewToHost =
  | EditMessage
  | ReadyMessage
  | SaveRequestMessage
  | FlushedMessage
  | ImagePasteMessage
  | LinkOpenMessage
  | SourceOpenMessage
  | ViewportLineMessage
  | LogMessage
  | SelfTestTypingResultMessage
  | SelfTestMermaidResultMessage
  | SelfTestKeysResultMessage
  | HostRequestMessage
  | ExportDialogMessage
  | HeadingNumberingSetMessage
  | ShortcutsSetMessage
  | StatsMessage
  | LintCheckPathsMessage
  | ReviewAddMessage
  | ReviewReplyMessage
  | ReviewResolveMessage
  | ReviewDeleteMessage
  | ReviewEditMessage;

/** Render a known diagram inside the real webview and report the outcome. */
export type SelfTestMermaidMessage = Msg<'selftest.mermaid', { requestId: string; sources: string[] }>;

export type SelfTestMermaidResultMessage = Msg<'selftest.mermaid.result', {
  requestId: string;
  results: Array<{ source: string; ok: boolean; svgLength: number; error?: string }>;
  /** What the live NodeView produced (previews / svgs / errors / log). */
  nodeView?: {
    inserted: boolean;
    previews: number;
    svgs: number;
    errors: number;
    text: string;
    log?: string;
    docText?: string;
  };
}>;

export interface KeyStep {
  key: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
}

export interface SelfTestCase {
  label: string;
  /** Load this as host content (history-neutral), then optionally append text. */
  content: string;
  append?: string;
  /** Select all before firing the steps - formatting shortcuts need a target. */
  selectAll?: boolean;
  steps: KeyStep[];
  /** Substrings that must / must not appear in the resulting Markdown. */
  expectContains?: string[];
  expectAbsent?: string[];
  /** Exact text the selection must end up on. */
  expectSelected?: string;
}

export type SelfTestKeysMessage = Msg<'selftest.keys', { requestId: string; cases: SelfTestCase[] }>;

export type SelfTestKeysResultMessage = Msg<'selftest.keys.result', {
  requestId: string;
  results: Array<{
    label: string;
    after: string;
    selected: string;
    prevented: boolean[];
    missing: string[];
    present: string[];
  }>;
}>;

/** Renderer-initiated requests that only the host can do: native file dialogs and workbench commands. */
export type LintOpenMessage = Msg<'lint.open'>;
export type LintPathsMessage = Msg<'lint.paths', { requestId: string; missing: string[] }>;
export type LintCheckPathsMessage = Msg<'lint.checkPaths', { requestId: string; paths: string[] }>;

export type HostRequestMessage = Msg<'host.request', {
  request:
    | 'insertImage'
    | 'toggleSourceMode'
    | 'toggleSidebar'
    | 'docx.exportDialog'
    | 'docx.exportAgain'
    | 'export.html'
    | 'export.epub'
    | 'export.pdf'
    | 'history.diff'
    | 'history.restore'
    | 'history.list'
    | 'history.blocks'
    | 'exportCsv'
    | 'diagnostics';
  /** For `toggleSourceMode`: 1-based FILE line to reveal on open. */
  line?: number;
  /** For `exportCsv`: CSV text for the table under the caret. */
  csv?: string;
}>;

/** Should the renderer report its viewport line at all? Default false: no panes, no messages. */
export type ViewportWatchMessage = Msg<'viewport.watch', { watch: boolean }>;
