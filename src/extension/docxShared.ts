/**
 * Types shared by the three DOCX modules.
 *
 * Split from `docxCommands.ts` so `docxPipeline` can name `DocxSettings` and
 * `ExportChoices` without importing the module that registers commands - that
 * would be a cycle (`docxCommands` -> `docxPipeline` -> `docxCommands`).
 */
import * as vscode from 'vscode';
import type { TemplateInfo } from './docxCore';
import type { HostToWebview, ExportDialogMessage } from '../shared/protocol';

/** The provider half the dialog needs: push to a live view, receive its messages. */
export interface ExportDialogChannel {
  postToLiveView(uri: vscode.Uri, message: HostToWebview): boolean;
  setExportDialogHandler(
    handler: (document: vscode.TextDocument, post: (message: HostToWebview) => void, message: ExportDialogMessage) => Promise<void> | void
  ): void;
  ensureLiveView(uri: vscode.Uri): Promise<boolean>;
}

export interface DocxSettings {
  skillPath: string;
  /** Global library: shared by every project. New templates default here. */
  globalTemplateFolder: string;
  /** Workspace library; null when no folder is open. */
  projectTemplateFolder: string | null;
  /** Default template key (`scope:name`); the dialog can override it. */
  defaultTemplate: string;
  toc: boolean;
  /** 目录层级；`0` = 没设过 → 用模板档案里的 `toc.depth`。 */
  tocDepth: number;
  /**
   * 页面尺寸；`''` = 没设过 → **让模板说话**（不选模板时才落到 A4）。
   *
   * 为什么默认值是空串而不是 `'a4'`：`get()` 会把「用户选了 a4」和「没人动过、默认就是
   * a4」压成同一个值，于是调用方只能无条件传 `--page=a4`，反过来把模板档案里的页面
   * 设置盖掉。空串 = 未设置，是整套版式设置共用的哨兵值（margins / tocDepth / 字体字号同此）。
   */
  page: 'a4' | 'letter' | '';
  margins: string;
  /**
   * 正文字体与字号：**覆盖**模板档案里的同名值（空 / 0 = 不覆盖）。
   *
   * 为什么是覆盖而不是「档案没写才用」：档案里的 fontEastAsia / sizeHalfPt 永远有值
   * （抽取时就兜底），「档案没写才用设置」对这些字段是空转。详见 README §5.2 与
   * lib/style-override.mjs 的说明。
   */
  bodyFontEastAsia: string;
  bodyFontLatin: string;
  headingFontEastAsia: string;
  /** 正文字号（半磅）：21=五号、24=小四；0 = 不覆盖。 */
  bodySizeHalfPt: number;
  /** The extension install location; the bundled docx pipeline lives under it. */
  extensionUriFsPath: string;
}

/**
 * Choices the user makes per export. Everything else (`mdman.docx.*` settings)
 * is a default that the dialog shows and lets them override in place.
 *
 * 章节编号不在这里：它不按单次导出选择，而是跟随当前文档的标题编号开关
 * （工具栏「编号」按文件覆盖优先，其次 `mdman.headingNumbering`），在导出
 * 那一刻由管线自己读取。
 */
export interface ExportChoices {
  template: TemplateInfo | null;
  output: vscode.Uri;
}

/** What "re-export" carries forward: only the template name. */
export interface Remembered {
  templateName: string | null;
}

export const REMEMBER_KEY = 'mdman.docx.lastChoices';