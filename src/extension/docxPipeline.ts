/**
 * The DOCX export pipeline + shared DOCX prerequisites (export/import), with no UI in it.
 *
 * Split out of `docxCommands.ts`, which had grown a single 535-line
 * `registerDocxCommands` holding the pipeline, the template library store and
 * every command. Three things were entangled there:
 *
 *   - running pandoc and interpreting its report (this file),
 *   - reading/writing the template libraries (`docxTemplates.ts`),
 *   - wiring commands and driving the dialog (`docxCommands.ts`).
 *
 * They changed for different reasons, and mixing them meant a change to any one
 * had to be read through a function that could not fit on a screen. The
 * dependency arrow now only points one way: commands -> pipeline -> core.
 *
 * "No UI" is literal: everything here reports through return values. Callers
 * decide whether a failure becomes a dialog line, a notification, or silence.
 */
import * as vscode from 'vscode';
import { pandocAvailable } from './pandocProbe';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  buildMd2DocxArgs, checkFurniture, compareCounts, defaultOutputPath,
  findSkillScripts, parseExportReport, furnitureExpectation,
  type ExportReport,
} from './docxCore';
import { applyNumbering, numberedScratchPath } from './numbering';
import { headingNumberingModeFor } from './headingNumberingState';
import type { ExportBlocker } from '../shared/protocol';
import type { DocxSettings, ExportChoices } from './docxShared';
import { runScript, type RunResult } from './docxRun';

export async function flushAndSave(
  document: vscode.TextDocument,
  flush: (uri: vscode.Uri) => Promise<void>
): Promise<void> {
  await flush(document.uri);
  if (document.isDirty) {
    const saved = await document.save();
    if (!saved) throw new Error('文档保存失败,无法导出');
  }
}

/** The scripts directory, or null when the bundled pipeline cannot be found. */
export function scriptsDirFor(settings: DocxSettings): string | null {
  return (
    findSkillScripts(
      settings.skillPath,
      os.homedir(),
      { existsSync: p => fs.existsSync(p) },
      settings.extensionUriFsPath
    )?.scriptsDir ?? null
  );
}

/**
 * Why DOCX features (export/import) cannot run, or null. Silent (no modal):
 * the export dialog replaces its whole form with this, because a selectable
 * form whose submit button lies is worse than an install prompt.
 */
export async function docxBlocker(settings: DocxSettings): Promise<ExportBlocker | null> {
  if (!scriptsDirFor(settings)) {
    return {
      kind: 'skill',
      title: '内置 docx 管线缺失',
      detail:
        'DOCX 双向转换脚本应该随扩展自带（resources/docx-pipeline）。找不到说明安装损坏，请重装扩展，或用下方设置指到自定义的脚本目录。',
      setting: 'mdman.docx.skillPath',
    };
  }
  if (!(await pandocAvailable())) {
    return {
      kind: 'pandoc',
      title: '未安装 pandoc 3.x',
      detail: 'pandoc 是 Word 与 Markdown 互转的唯一可靠通道，PATH 里找不到它就无法导出或导入 DOCX。',
      command: 'winget install --id JohnMacFarlane.Pandoc',
      url: 'https://pandoc.org/installing.html',
    };
  }
  return null;
}

/**
 * What a finished run produced.
 *
 * `announce` is deliberately NOT part of it: the dialog must close as soon as
 * the file exists, and a notification with buttons only resolves when the user
 * clicks one. Awaiting it inside the run kept the dialog frozen on "正在导出…"
 * after the document was already written - the "导出确认后没反应，是不是卡了"
 * complaint.
 */
export interface ExportOutcome {
  ok: boolean;
  /** 文件是否真的落盘了（中止/失败时可能没有）。 */
  produced: boolean;
  output: vscode.Uri;
  report?: ExportReport;
  lines: string[];
  problems: string[];
  /** 给对话框就地显示的一行错因。 */
  failure?: string;
  cancelled?: boolean;
}

export interface PerformExportOptions {
  document: vscode.TextDocument;
  settings: DocxSettings;
  scriptsDir: string;
  choices: ExportChoices;
  flush: (uri: vscode.Uri) => Promise<void>;
  /** Feeds the dialog's stage line; the standalone command passes nothing. */
  report?: (label: string) => void;
  /** Hands the dialog the kill switch. */
  onStart?: (kill: () => void) => void;
}

/**
 * The pipeline itself. Every entry point (the dialog, "re-export") funnels
 * through here so the failure messages stay identical.
 */
export async function performExport(options: PerformExportOptions): Promise<ExportOutcome> {
  const { document, settings, scriptsDir, choices, flush, report, onStart } = options;
  const { template, output } = choices;
  const outcome = (over: Partial<ExportOutcome>): ExportOutcome => ({
    ok: false,
    produced: false,
    output,
    lines: [],
    problems: [],
    ...over,
  });

  report?.('保存文档');
  try {
    await flushAndSave(document, flush);
  } catch (error) {
    const message = `导出前保存失败 — ${error instanceof Error ? error.message : String(error)}`;
    void vscode.window.showErrorMessage(`MDMan: ${message}`);
    return outcome({ failure: message });
  }

  // 章节编号跟随「当前文档」的标题编号开关（工具栏按文件覆盖优先，其次设置），
  // 在导出这一刻取，和编辑区 / 大纲看到的一致。
  const numbered = applyNumbering(document.getText(), headingNumberingModeFor(document.uri));
  let exportSource = document.uri.fsPath;
  let scratch: string | null = null;
  if (numbered.changed) {
    report?.('生成编号副本');
    scratch = numberedScratchPath(document.uri.fsPath);
    try {
      await fs.promises.writeFile(scratch, numbered.markdown, 'utf8');
      exportSource = scratch;
    } catch (error) {
      const message = `无法写入编号副本 — ${error instanceof Error ? error.message : String(error)}`;
      void vscode.window.showErrorMessage(`MDMan: ${message}`);
      return outcome({ failure: message });
    }
  }

  const args = buildMd2DocxArgs({
    scriptsDir,
    markdownPath: exportSource,
    outputDocx: output.fsPath,
    profilePath: template?.profilePath ?? null,
    toc: settings.toc,
    tocDepth: settings.tocDepth,
    page: settings.page,
    margins: settings.margins || undefined,
    bodyFontEastAsia: settings.bodyFontEastAsia,
    bodyFontLatin: settings.bodyFontLatin,
    headingFontEastAsia: settings.headingFontEastAsia,
    bodySizeHalfPt: settings.bodySizeHalfPt,
  });

  report?.('调用导出脚本（pandoc + 图片）');
  const result = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `正在导出 DOCX → ${path.basename(output.fsPath)}${template ? `(模板:${template.name})` : '(默认模板)'}…`,
      cancellable: false,
    },
    async () => {
      try {
        return await runScript(args, path.dirname(document.uri.fsPath), kill => {
          onStart?.(kill);
          // md2docx echoes the pandoc command line before it runs it; that is
          // the long part, so say so instead of leaving a static label.
          report?.(template ? 'pandoc 生成 Word + 注入页眉页脚' : 'pandoc 生成 Word');
        });
      } finally {
        if (scratch) await fs.promises.rm(scratch, { force: true });
      }
    }
  );

  if (result.killed) {
    return outcome({
      cancelled: true,
      produced: fs.existsSync(output.fsPath),
      failure: '导出已中止。',
    });
  }

  const parsed = parseExportReport(result.stdout, result.stderr, result.exitCode, output.fsPath);
  if (!fs.existsSync(output.fsPath)) {
    const detail = (parsed.stderr || result.stderr || result.stdout).slice(0, 600);
    return outcome({
      failure: `导出失败，没有生成文件。${detail ? `\n${detail}` : ''}`,
    });
  }

  const furniture = parsed.furniture;
  // 「该有家具吗」由模板自己答：读档案里的 pageFurniture —— **带什么就查什么**。
  // 只带页眉（或只带页脚、只有背景）的模板不该因为「缺另一半」被判成注入失败；
  // 没有任何家具的模板（报告里 pageFurniture 是 null）本来就是正常结果。
  const furnitureProblems = checkFurniture(parsed, template !== null, furnitureExpectation(template));
  const lines = [
    template ? `模板「${template.name}」` : '默认模板',
    numbered.changed ? `编号 ${numbered.numbered} 个标题` : '未加编号',
    numbered.alreadyNumbered > 0 ? `跳过已编号 ${numbered.alreadyNumbered} 个` : '',
    furniture?.applied
      ? `页眉 ${furniture.headers?.length ?? 0} · 页脚 ${furniture.footers?.length ?? 0} · 背景${furniture.background ? '已应用' : '无'}`
      : '',
    parsed.pageBreaks ? `分页符 ${parsed.pageBreaks} 处` : '',
  ].filter(Boolean);

  if (furnitureProblems.length > 0) {
    // 选了模板却没注入家具 = 成品是错的，不是提示。
    return outcome({
      produced: true,
      report: parsed,
      lines,
      failure: `已导出到 ${output.fsPath}，但模板的页眉页脚没有正确注入：${furnitureProblems.join(';')}`,
    });
  }

  return outcome({
    ok: true,
    produced: true,
    report: parsed,
    lines,
    problems: [...(parsed.warnings ?? []), ...compareCounts(parsed)],
  });
}

export { defaultOutputPath };
export { runScript, type RunResult };