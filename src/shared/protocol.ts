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

/**
 * Image MIME -> extension, for the one decision both sides make: what to CALL a
 * pasted image.
 *
 * The webview names the pseudo-file it hands over, the host re-derives and
 * sanitizes the name before writing, and the two must agree - a mismatch shows
 * up as a file on disk whose extension contradicts its bytes. Lives here (not in
 * `extension/imageNames.ts`) because that module imports Node's `path` and the
 * webview bundle must stay free of it.
 */
export const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
};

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
  /**
   * 标题自动编号（`mdman.headingNumbering`）：`auto` 在编辑区与大纲中显示
   * 1 / 1.1 / 1.1.1，导出 Word 也默认用同一套编号。只影响显示与导出副本，
   * 不写入 Markdown。
   */
  headingNumbering: 'off' | 'auto';
  /** 自动配对括号与引号（`mdman.autoPair`），只影响键入，不改已有内容。 */
  autoPair: boolean;
  /** 自定义快捷键（`mdman.shortcuts`）：动作 ID → 组合键；未列出的用默认。 */
  shortcuts?: Record<string, string>;
  /**
   * User word list (`mdman.spell.words`): words treated as correctly spelled.
   * Project terms, product names, jargon. Merged into the dictionary lookup.
   */
  spellWords?: string[];
  /**
   * Words forced to be flagged (`mdman.spell.flag`) even though the dictionary
   * knows them. For jargon that should never ship.
   */
  spellFlag?: string[];
}

/** One renderer edit. Only one may be unacknowledged at a time. */
export interface EditMessage {
  type: 'edit';
  protocolVersion: typeof PROTOCOL_VERSION;
  editId: string;
  viewGeneration: string;
  localRevision: number;
  /** Document version this edit was serialized against. */
  baseDocumentVersion: number;
  content: string;
  editReason: EditReason;
}

export interface ReadyMessage {
  type: 'ready';
  protocolVersion: typeof PROTOCOL_VERSION;
  viewGeneration: string;
}

export interface SaveRequestMessage {
  type: 'save.request';
  requestId: string;
}

/**
 * Host -> renderer: "push everything you hold out to the document now".
 *
 * Sent before the host saves on the renderer's behalf - closing one of the two
 * panes (rich view / raw source), and the shared autosave that keeps those two
 * panes from ever disagreeing. The renderer answers `save.flushed` only once
 * the last queued edit is acknowledged, because the host saving while a
 * debounce timer still ticks would write stale bytes.
 */
export interface FlushRequestMessage {
  type: 'save.flush';
  requestId: string;
}

export interface FlushedMessage {
  type: 'save.flushed';
  requestId: string;
}

export interface ImagePasteMessage {
  type: 'image.paste';
  requestId: string;
  name: string;
  /** base64 without the data: prefix. */
  dataBase64: string;
}

export interface LinkOpenMessage {
  type: 'link.open';
  href: string;
}

/**
 * Ask the host to open the raw Markdown beside the rich view, at `line` (the
 * block currently at the top of the rich view, 1-based, body-relative).
 */
export interface SourceOpenMessage {
  type: 'source.open';
  /** 1-based FILE line to reveal, when known. */
  line?: number;
}

/**
 * Where the rich view is looking: the block at the top of its viewport, as a
 * 1-based FILE line.
 *
 * This single message drives every other pane. The renderer cannot know which
 * of them exist (the source pane is another editor group, the outline is a tree
 * view) and does not need to: it reports once and the host fans out.
 *
 * FILE lines, not the renderer's own body-relative numbers: the renderer is the
 * only side that splits front matter off before parsing, so it is the only side
 * that can convert, and it converts on the way out. Everything past this point
 * speaks one convention.
 */
export interface ViewportLineMessage {
  type: 'viewport.line';
  /** 1-based line of the whole file (front matter included). */
  line: number;
}

/**
 * Put the block at `line` at the top of the rich view.
 *
 * Scroll only - the caret does NOT move. This is the mirror of
 * `ViewportLineMessage` and is used when the source pane is scrolled; moving
 * the caret there would make scroll-syncing behave like typing.
 */
export interface RevealLineMessage {
  type: 'reveal.line';
  /** 1-based line of the whole file (front matter included). */
  line: number;
}

export interface EditAck {
  type: 'edit.ack';
  protocolVersion: typeof PROTOCOL_VERSION;
  editId: string;
  accepted: boolean;
  /** True when the host kept the original bytes because the change was cosmetic. */
  suppressed: boolean;
  documentVersion: number;
}

export interface InitMessage {
  type: 'init';
  protocolVersion: typeof PROTOCOL_VERSION;
  content: string;
  documentVersion: number;
  viewGeneration: string;
  options: EditorOptions;
  /**
   * Webview-resolvable URI of the directory that contains the document, with a
   * trailing slash. Relative image sources are resolved against it for display
   * only - the Markdown attribute itself is never rewritten.
   */
  resourceBase: string;
  /** Inline HTML the rich view cannot keep, computed by the host. */
  loss: LossReportDto;
}

/** Mirror of the host's LossReport, kept structural so the webview needs no vscode import. */
export interface LossReportDto {
  findings: Array<{ tag: string; count: number; line: number; formattingOnly: boolean }>;
  total: number;
  semantic: boolean;
  summary: string;
}

/** Host-originated content change (disk write, Git operation, another editor). */
export interface SyncMessage {
  type: 'sync';
  content: string;
  documentVersion: number;
  source: 'external' | 'replay';
}

/**
 * The file's own bytes, for the renderer's block -> source-line map.
 *
 * The map's answers are consumed as FILE lines (the source pane and the outline
 * both speak those), so it has to be computed over the same bytes the source
 * pane is showing. `editor.getMarkdown()` is NOT those bytes: the serializer
 * adds a blank line around every table and re-spaces cells, so a map built on
 * it drifts further with each table - measured 13 lines on the README and 110
 * on a 99-table spec (`npm run probe:precision`).
 *
 * Carried separately from `sync` on purpose: `sync` rebuilds the document
 * (destroying every NodeView and resetting the caret), while a basis update
 * must touch nothing but the map. It therefore arrives on the accepted-edit
 * path, where the file is authoritative but the renderer already holds the
 * same content and must not be rebuilt.
 *
 * Front matter is included; the renderer splits it exactly as it does for
 * `init`/`sync`, so the offset it converts with stays the one it already uses.
 */
export interface BasisMessage {
  type: 'anchor.basis';
  content: string;
}

export interface ImageSavedMessage {
  type: 'image.saved';
  requestId: string;
  /** Ready to drop into `![]()`; relative to the document unless it could not be. */
  path: string | null;
  /** Webview-resolvable URI for immediate display. */
  previewUri: string | null;
  error?: string;
}

export interface OptionsMessage {
  type: 'options';
  options: EditorOptions;
  resourceBase: string;
}

/** Scroll the rich view to the block matching a heading from the outline tree. */
export interface RevealHeadingMessage {
  type: 'reveal.heading';
  text: string;
  level: number;
  /** 0-based source line, used only as a tiebreaker. */
  line: number;
}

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
export interface LogMessage {
  type: 'log';
  level: 'error' | 'warn' | 'info';
  message: string;
}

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

/**
 * Ask the renderer to simulate typing. `document.execCommand('insertText')`
 * goes through the real DOM input pipeline, which is the only path that fires
 * TipTap's input rules - jsdom cannot test them at all.
 */
export interface SelfTestTypingMessage {
  type: 'selftest.typing';
  requestId: string;
  sequences: string[];
}

export interface SelfTestTypingResultMessage {
  type: 'selftest.typing.result';
  requestId: string;
  results: Array<{ input: string; blocks: string[]; markdown: string; error?: string }>;
}


/* ------------------------------------------------------------------ *
 * DOCX export dialog.
 *
 * Rendered inside the editor webview, not as a VS Code panel: a right-click
 * must produce a dialog in place, and VS Code's `editor/context` menu never
 * reaches a custom editor. The host owns every decision (template registry,
 * pandoc, file dialogs); the webview only draws the form and reports the
 * user's choices.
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

/**
 * Why export cannot run right now. The dialog shows this INSTEAD of the form:
 * offering template choices and an 导出 button that cannot do anything is worse
 * than a clear "装这个" prompt.
 */
export interface ExportBlocker {
  kind: 'pandoc' | 'skill';
  title: string;
  detail: string;
  /** Copyable install command, when one exists. */
  command?: string;
  url?: string;
  /** Setting to open, when the fix is configuration rather than an install. */
  setting?: string;
}

export interface ExportDialogState {
  fileName: string;
  outputPath: string;
  templates: ExportTemplateDto[];
  /**
   * `scope:name` of the template to pre-select, or null for 不使用模板.
   *
   * A bare name cannot identify a template any more: the global library (all
   * projects) and the project library can both hold 公司规范, and picking one at
   * random is how 删除 used to hit the wrong file.
   */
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
  /**
   * Bumped on every host push. The dialog uses it to tell "the host deliberately
   * changed the selection" (a template was just created) apart from a plain
   * refresh where the user's own edits must survive.
   */
  revision: number;
  /**
   * Present = the dialog shows the 新建模板 step INSTEAD of the form.
   *
   * The name used to be asked with `window.showInputBox`, which renders at the
   * TOP of the window while the dialog sits in the middle of the editor - the
   * user's complaint was exactly that: the field jumps away and is hard to
   * reach. The step keeps the whole flow in one place.
   */
  newTemplate?: ExportNewTemplateDraft;
}

/** The in-dialog 新建模板 step: a source DOCX already picked, name still to type. */
export interface ExportNewTemplateDraft {
  sourcePath: string;
  /** Prefill: the file stem. The user can still rename it. */
  suggestedName: string;
  /**
   * Where the new template will be written. 全局 is the default (a header/footer
   * is the same furniture in every project); 项目 keeps it in the repo so it can
   * be committed with the team's style.
   */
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
  /** 新建步骤里重新挑源文件（原生文件对话框，系统级，居中显示）。 */
  | { action: 'newTemplatePick' }
  | {
      action: 'newTemplateCreate';
      name: string;
      sourcePath: string;
      scope: 'global' | 'project';
    }
  | { action: 'newTemplateBack' }
  /** 中止正在跑的导出：杀掉子进程，不等它自己结束。 */
  | { action: 'abort' }
  /** `key` is `scope:name` - the same string the select carries. */
  | { action: 'deleteTemplate'; key: string }
  | { action: 'openSettings' };

export type ExportDialogMessage = { type: 'export.dialog' } & ExportDialogAction;

export interface ExportDialogOpenMessage {
  type: 'export.dialog.open';
  state: ExportDialogState;
}

/** Sent when the template library changed under an open dialog. */
export interface ExportDialogStateMessage {
  type: 'export.dialog.state';
  state: ExportDialogState;
}

export interface ExportDialogPathMessage {
  type: 'export.dialog.path';
  outputPath: string;
}

export interface ExportDialogBusyMessage {
  type: 'export.dialog.busy';
  busy: boolean;
  label?: string;
}

/**
 * Stage change while an export runs. The dialog also ticks elapsed seconds on
 * its own; this says WHICH step, so a 30-second pandoc run reads as "still
 * working" instead of "hung".
 */
export interface ExportDialogProgressMessage {
  type: 'export.dialog.progress';
  label: string;
}

export interface ExportDialogResultMessage {
  type: 'export.dialog.result';
  ok: boolean;
  message?: string;
}

/**
 * 宿主请求渲染层执行拼写快捷修复（Ctrl+.）。
 *
 * 为什么要宿主广播：自定义编辑器 webview 里，VS Code 的 keybinding 系统在
 * 编辑器焦点下把 Ctrl+. 默认路由给 Quick Fix（editor.action.quickFix），
 * 键盘事件根本不会送达 webview 的 keydown——实测英文/中文输入法都一样。
 * 所以在 package.json 里把 Ctrl+. 在 mdman 编辑器中认领成扩展命令
 * （mdman.quickFixSpelling），VS Code 收到键后调用命令，命令再广播这条
 * 消息给活动视图，渲染层收到后执行和 keydown Ctrl+. 完全相同的修复逻辑。
 */
export interface QuickFixSpellingMessage {
  type: 'quickFixSpelling';
}

/**
 * Renderer -> host: live word / character counts for the document and, when a
 * range is selected, for that range too.
 *
 * Words and characters are counted on the reader-visible text in the renderer
 * (the only side that has the live document and the selection); the host adds
 * the Markdown source line count from its TextDocument and renders the status
 * bar. Sent throttled - never on every keystroke or selection tick.
 */
export type StatsMessage = DocumentCounts & { type: 'stats' };

/**
 * 渲染层按文档覆盖了标题自动编号（工具栏「编号」按钮），或恢复了上次的
 * 按文件状态。宿主据此让大纲按同一开关显示该文档，而不是只看全局设置。
 */
export interface HeadingNumberingSetMessage {
  type: 'headingNumbering.set';
  enabled: boolean;
}

/** 渲染层「快捷键设置」面板保存：宿主写入 `mdman.shortcuts`。 */
export interface ShortcutsSetMessage {
  type: 'shortcuts.set';
  shortcuts: Record<string, string>;
}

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
  | LintPathsMessage;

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
  | LintCheckPathsMessage;

/**
 * Render a known diagram inside the real webview and report the outcome.
 * jsdom cannot do this (mermaid needs `CSSStyleSheet`), so this is the only
 * place the question "does mermaid actually render here?" can be answered.
 */
export interface SelfTestMermaidMessage {
  type: 'selftest.mermaid';
  requestId: string;
  sources: string[];
}

export interface SelfTestMermaidResultMessage {
  type: 'selftest.mermaid.result';
  requestId: string;
  results: Array<{ source: string; ok: boolean; svgLength: number; error?: string }>;
  /**
   * What the live NodeView produced. The user's complaint is about this, not
   * about mermaid itself - `render()` succeeding while the view stays blank is
   * a different bug, and it is invisible unless someone counts the DOM.
   */
  nodeView?: {
    inserted: boolean;
    previews: number;
    svgs: number;
    errors: number;
    text: string;
    /** NodeView 内部日志：它到底看到了什么源文本、走了哪个分支。 */
    log?: string;
    /** 文档里 mermaid 节点的实际内容，用来判断 NodeView 看到的是不是空。 */
    docText?: string;
  };
}

/**
 * Drive real keydown events through the live editor and report what each one
 * produced. Keyboard handling depends on listener ORDER on `view.dom` and on
 * capture/bubble phase, which neither the jsdom harness (no main.ts) nor the
 * stubbed host can reproduce.
 */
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

export interface SelfTestKeysMessage {
  type: 'selftest.keys';
  requestId: string;
  cases: SelfTestCase[];
}

export interface SelfTestKeysResultMessage {
  type: 'selftest.keys.result';
  requestId: string;
  results: Array<{
    label: string;
    after: string;
    /** What the key actually selected - the only way to test structured selection. */
    selected: string;
    prevented: boolean[];
    missing: string[];
    present: string[];
  }>;
}

/**
 * Renderer-initiated requests that only the host can do: native file dialogs
 * and workbench commands.
 *
 * Note the deliberate absence of a "prompt for text" request. The link address
 * used to go through the host's `showInputBox`, which VS Code draws at the top
 * of the window - far from the caret the user is looking at. Text prompts are
 * now drawn in the webview at the anchor (see `webview/anchoredPrompt.ts`), so
 * there is no reason to hand that job to the host.
 */
export interface LintOpenMessage {
  type: 'lint.open';
}

export interface LintPathsMessage {
  type: 'lint.paths';
  requestId: string;
  missing: string[];
}

export interface LintCheckPathsMessage {
  type: 'lint.checkPaths';
  requestId: string;
  paths: string[];
}

export interface HostRequestMessage {
  type: 'host.request';
  request:
    | 'insertImage'
    | 'toggleSourceMode'
    | 'toggleSidebar'
    | 'docx.exportDialog'
    | 'docx.exportAgain'
    | 'exportCsv'
    | 'diagnostics';
  /** For `toggleSourceMode`: 1-based FILE line to reveal on open. */
  line?: number;
  /** For `exportCsv`: CSV text for the table under the caret. */
  csv?: string;
}

/**
 * Should the renderer report its viewport line at all?
 *
 * Three panes can follow the document - the outline tree, the rich view and the
 * raw source pane - and only the host can see which of them exist (the pane is
 * another editor group, the tree may be hidden). Reporting costs one message
 * per animation frame while scrolling, which is exactly the cost the old
 * pane-only flag existed to avoid, so the host tells the renderer when anything
 * is actually listening. Default is false: no panes, no messages.
 */
export interface ViewportWatchMessage {
  type: 'viewport.watch';
  watch: boolean;
}
