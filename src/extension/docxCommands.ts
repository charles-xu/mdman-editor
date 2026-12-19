/**
 * DOCX export commands: template registry + export pipeline, driven by the
 * bundled docx pipeline scripts (resources/docx-pipeline/, resolved via
 * `findSkillScripts` which prefers the in-package location).
 *
 * Three rules this file exists to respect:
 *
 * 1. NEVER resolve the target document from `window.activeTextEditor`. With a
 *    custom editor open that is `undefined` (measured), which made the export
 *    silently do nothing - the exact complaint this command exists to answer.
 *    Resolution order: explicit argument -> active tab -> active text editor.
 *
 * 2. Every exit path must tell the user what happened and WHERE the file went.
 *    A silent success is indistinguishable from a silent failure.
 *
 * 3. Choices are remembered so repeat exports need no wizard, but the remembered
 *    path is still announced with the output location.
 */
import * as vscode from 'vscode';
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  buildExtractStyleArgs, buildMd2DocxArgs, checkFurniture, compareCounts, defaultOutputPath,
  findSkillScripts, listTemplates, mergeTemplateLibraries, parseExportReport, parseTemplateKey,
  shadowedTemplateNames, templateKey, validateTemplateName,
  type ExportReport, type TemplateInfo,
} from './docxCore';
import {
  globalTemplateFolder,
  projectTemplateFolder,
  DEFAULT_TEMPLATE_FOLDER,
  type TemplateScope,
} from './templateLocations';
import { applyNumbering, numberedScratchPath, type NumberingMode } from './numbering';
import { openWithOs } from './openExternal';
import {
  exportBlocker,
  flushAndSave,
  performExport,
  runScript,
  scriptsDirFor,
  type ExportOutcome,
} from './docxPipeline';
import {
  REMEMBER_KEY,
  type DocxSettings,
  type ExportChoices,
  type ExportDialogChannel,
  type Remembered,
} from './docxShared';
import {
  createTemplateFromSource,
  readSettings,
  readTemplateLibraries,
  readTemplates,
  removeTemplate,
} from './docxTemplates';
import type {
  ExportBlocker,
  ExportDialogMessage,
  ExportDialogState,
  ExportNewTemplateDraft,
  HostToWebview,
} from '../shared/protocol';

/**
 * Resolve the document to export.
 *
 * `window.activeTextEditor` is undefined whenever a custom editor is the active
 * tab, so the tab group is the primary source. Ignoring this is what made the
 * command appear to do nothing.
 */
function resolveDocument(explicit?: vscode.Uri | vscode.TextDocument): vscode.TextDocument | null {
  if (explicit && 'uri' in explicit) return explicit as vscode.TextDocument;

  const uri =
    (explicit as vscode.Uri | undefined) ??
    (vscode.window.tabGroups.all
      .flatMap(group => group.tabs)
      .find(tab => tab.isActive)?.input as { uri?: vscode.Uri } | undefined)?.uri ??
    vscode.window.activeTextEditor?.document.uri;

  if (!uri) return null;
  const key = uri.toString();
  return (
    vscode.workspace.textDocuments.find(candidate => candidate.uri.toString() === key) ?? null
  );
}

/**
 * Step 1 of 新建模板: the source DOCX.
 *
 * This one stays a native dialog - it is the OS file picker, centred on screen,
 * and a webview cannot browse the filesystem. The NAME is not asked here: it is
 * typed in the export dialog (see `ExportNewTemplateDraft`).
 */
async function pickTemplateSource(): Promise<string | null> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    openLabel: '选择作为样板的 DOCX',
    filters: { 'Word 文档': ['docx'] },
  });
  return picked && picked.length > 0 ? picked[0].fsPath : null;
}

/** Prefill for the name field: the source file's stem. */
function suggestedTemplateName(sourceDocx: string): string {
  const stem = path.basename(sourceDocx, path.extname(sourceDocx));
  // The name becomes a file name, so a source called "报告(1).docx" would
  // otherwise prefill something the validator rejects.
  return validateTemplateName(stem) ? '模板' : stem;
}

/**
 * The standalone command (palette / right-click a .docx): no dialog is open, so
 * the name AND the target library have to be asked natively. The export dialog
 * does not use this path.
 */
async function createTemplate(settings: DocxSettings): Promise<TemplateInfo | null> {
  const sourceDocx = await pickTemplateSource();
  if (!sourceDocx) return null;
  const scopePick = await vscode.window.showQuickPick(
    [
      { label: '全局模板库', description: '所有项目共享，推荐', scope: 'global' as TemplateScope },
      ...(settings.projectTemplateFolder
        ? [{ label: '项目模板库', description: '只属于当前工作区，可随仓库提交', scope: 'project' as TemplateScope }]
        : []),
    ],
    { placeHolder: '模板保存到哪？', ignoreFocusOut: true }
  );
  if (!scopePick) return null;
  const name = await vscode.window.showInputBox({
    prompt: `模板名称（保存到${scopePick.scope === 'global' ? '全局' : '项目'}库，会成为文件名，不能含路径分隔符）`,
    value: suggestedTemplateName(sourceDocx),
    ignoreFocusOut: true,
    validateInput: value => validateTemplateName(value),
  });
  if (!name) return null;
  const made = await createTemplateFromSource(settings, sourceDocx, name, scopePick.scope);
  if (!made.template) {
    void vscode.window.showErrorMessage(`MDMan: ${made.error}`);
    return null;
  }
  void vscode.window.showInformationMessage(
    `模板「${made.template.name}」已创建（${made.template.scope === 'global' ? '全局' : '项目'}）:${made.error ? made.error : '含页眉 / 页脚 / 背景。'}`
  );
  return made.template;
}

/**
 * Choose-then-delete, for the template-library command. The destructive part
 * lives in `removeTemplate` so the dialog and this path cannot drift apart.
 */
async function deleteTemplate(settings: DocxSettings): Promise<void> {
  const templates = readTemplates(settings);
  if (templates.length === 0) {
    void vscode.window.showInformationMessage('模板库还是空的。');
    return;
  }
  const picked = await vscode.window.showQuickPick(
    templates.map(template => ({
      label: template.name,
      description: `${template.scope === 'global' ? '全局' : '项目'} · ${template.hasFurniture ? '含页眉 / 页脚 / 背景' : '无页眉页脚'}`,
      detail: template.profilePath,
      key: templateKey(template),
    })),
    { placeHolder: '要删除哪个模板?', ignoreFocusOut: true }
  );
  if (!picked) return;
  await removeTemplate(settings, picked.key);
}

/**
 * Open the exported file in whatever application owns `.docx`.
 *
 * `vscode.env.openExternal(fileUri)` CANNOT be used for local files, and the
 * reason is not visible from its signature. Read from VS Code's own main process
 * (`resources/app/out/mainImpl.js`):
 *
 *     async openExternal(e, t, r) {
 *       try { this.doOpenShellExternal(e, t) }   // <-- NOT awaited
 *       finally { ... }
 *       return true                              // <-- always true
 *     }
 *     doOpenShellExternal(e, t) {
 *       try { await shell.openExternal(t) }
 *       catch (r) { showMessageBox({ type: 'error',
 *         message: 'An error occurred opening an external program.', detail: r.message }) }
 *     }
 *
 * Three consequences, all of which bit us:
 *  1. The shell call is DETACHED, so its failure surfaces as a modal error dialog
 *     ("一个系统错误") that the caller can neither observe nor suppress.
 *  2. `openExternal` resolves `true` regardless, so checking its return value
 *     (our previous attempt at a fallback) could never detect the failure.
 *  3. Electron's shell receives the PERCENT-ENCODED URI. Measured on this
 *     machine: `explorer.exe file:///D:/%E4%BB%93...` opens nothing.
 *
 * There was a SECOND failure after that fix, which is why this now goes through
 * `openWithOs`: `cmd.exe /c start "" "<path>"` is silently useless because Node
 * escapes the quotes to `\"` and cmd.exe does not treat `\"` as a quote. The
 * full measured table (and why `explorer.exe` was rejected too - it fails on
 * `a,b.txt`) is in `openExternal.ts`.
 *
 * So local files go to the OS opener with the PLAIN path - the form that
 * measurably works. The plumbing lives in `openExternal.ts` so `node --test` can
 * pin the command shape without a vscode import.
 */
async function openOutputFile(target: vscode.Uri): Promise<void> {
  if (await openWithOs(target.fsPath)) return;
  // Fallback for a platform whose opener is missing (bare Linux container):
  // openExternal usually fails the same way there, but it costs nothing to ask.
  try {
    if (await vscode.env.openExternal(target)) return;
  } catch {
    // fall through to reveal
  }
  await vscode.commands.executeCommand('revealFileInOS', target);
  void vscode.window.showWarningMessage(
    `MDMan: 无法调用系统默认程序打开 ${target.fsPath}，已在文件管理器中定位。\n` +
      '如果装了 Word / WPS，请在系统设置里把 .docx 关联给它。'
  );
}

/**
 * Tell the user the file exists and where it went.
 *
 * Called AFTER the dialog has already been closed: this awaits a notification
 * with buttons, so anything that waits on it must not be the thing holding a
 * modal open. A silent success is indistinguishable from a silent failure, so
 * every path still ends here.
 */
async function announce(outcome: ExportOutcome): Promise<void> {
  const { output, lines, problems } = outcome;
  const location = output.fsPath;

  if (problems.length > 0) {
    const choice = await vscode.window.showWarningMessage(
      `MDMan: 已导出到 ${location},但有 ${problems.length} 项需要确认。`,
      '查看明细',
      '打开文件',
      '显示位置'
    );
    if (choice === '查看明细') {
      const doc = await vscode.workspace.openTextDocument({
        content: `# DOCX 导出待确认项\n\n输出:${location}\n\n${problems.map(item => `- ${item}`).join('\n')}\n`,
        language: 'markdown',
      });
      await vscode.window.showTextDocument(doc);
    }
    if (choice === '打开文件') await openOutputFile(output);
    if (choice === '显示位置') await vscode.commands.executeCommand('revealFileInOS', output);
    return;
  }

  const choice = await vscode.window.showInformationMessage(
    `MDMan: 已导出 → ${location}${lines.length ? `\n${lines.join(' · ')}` : ''}`,
    '打开文件',
    '显示位置',
    '复制路径'
  );
  if (choice === '打开文件') await openOutputFile(output);
  if (choice === '显示位置') await vscode.commands.executeCommand('revealFileInOS', output);
  if (choice === '复制路径') {
    await vscode.env.clipboard.writeText(location);
    void vscode.window.showInformationMessage('已复制输出路径。');
  }
}

/**
 * What a finished run produced. `announce` is deliberately NOT part of it: the
 * dialog must close as soon as the file exists, and a notification with buttons
 * only resolves when the user clicks one. Awaiting it inside the run kept the
 * dialog frozen on "正在导出…" after the document was already written - the
 * "导出确认后没反应，是不是卡了" complaint.
 */
/** What the webview dialog needs to draw itself. The host stays authoritative. */
function buildDialogState(
  document: vscode.TextDocument,
  settings: DocxSettings,
  last: Remembered | null,
  revision = 0
): ExportDialogState {
  const libraries = readTemplateLibraries(settings);
  const templates = libraries.merged.map(template => ({
    key: templateKey(template),
    name: template.name,
    scope: template.scope,
    hasFurniture: template.hasFurniture,
    furniture: furnitureTags(template),
    profilePath: template.profilePath,
  }));
  // 上次的模板没了就空着。按字母序抓第一个 = 静默换一套样式，
  // 比“不使用模板”更难发现；要换由用户自己选。
  //
  // `templateName` 这个记忆字段是历史形状（写的是裸名字）。旧值在合并清单里
  // 唯一匹配时照常沿用；匹配不到（模板删了）就回到「不使用模板」。
  const remembered = last?.templateName ?? settings.defaultTemplate ?? null;
  const rememberedKey = remembered
    ? templates.find(t => t.name === remembered || t.key === remembered)?.key ?? null
    : null;
  return {
    fileName: path.basename(document.uri.fsPath),
    outputPath: defaultOutputPath(document.uri.fsPath),
    templates,
    lastTemplate: rememberedKey,
    numbering: last?.numbering ?? (settings.numbering === 'off' ? 'off' : 'auto'),
    templateFolder: settings.globalTemplateFolder,
    projectTemplateFolder: settings.projectTemplateFolder,
    shadowedTemplates: libraries.shadowed,
    revision,
  };
}

/** Resolve a `scope:name` key back to the actual template file. */
function resolveTemplateByKey(settings: DocxSettings, key: string | null): TemplateInfo | null {
  if (!key) return null;
  return readTemplates(settings).find(template => templateKey(template) === key) ?? null;
}

/**
 * Resolve whatever the memory holds - a bare name (historical shape, written by
 * `defaultTemplate` and by exports) or a `scope:name` key - to a template.
 */
function resolveRememberedTemplate(settings: DocxSettings, remembered: string | null): TemplateInfo | null {
  if (!remembered) return null;
  return (
    readTemplates(settings).find(
      template => template.name === remembered || templateKey(template) === remembered
    ) ?? null
  );
}

function furnitureTags(template: TemplateInfo): string[] {
  if (!template.hasFurniture) return [];
  // The sidecar is what actually carries the furniture; report it honestly so a
  // "含页眉/页脚/背景" label never promises more than the files support.
  const tags: string[] = [];
  if (template.pageDir && fs.existsSync(template.pageDir)) {
    const entries = fs.readdirSync(template.pageDir);
    if (entries.some(e => /^header\d*\.xml$/i.test(e))) tags.push('页眉');
    if (entries.some(e => /^footer\d*\.xml$/i.test(e))) tags.push('页脚');
    if (entries.some(e => /\.xml$/i.test(e)) && entries.some(e => /background|watermark/i.test(e))) tags.push('背景');
  }
  return tags.length > 0 ? tags : ['版式档案'];
}

export function registerDocxCommands(
  context: vscode.ExtensionContext,
  flush: (uri: vscode.Uri) => Promise<void>,
  channel: ExportDialogChannel
): void {
  const remembered = (): Remembered | null => context.globalState.get<Remembered | null>(REMEMBER_KEY, null);
  const remember = (value: Remembered): void => {
    void context.globalState.update(REMEMBER_KEY, value);
  };

  /* ------------------------------------------------------- webview dialog */

  async function openDialog(document: vscode.TextDocument): Promise<void> {
    const settings = readSettings(document.uri, context.extensionUri, context.globalStorageUri);
    const blocked = (await exportBlocker(settings)) ?? undefined;
    const state: ExportDialogState = {
      ...buildDialogState(document, settings, remembered(), bumpRevision(document.uri.toString())),
      blocked,
    };
    // 导出只有一套 UI。没有就绪富文本视图（在资源管理器右键一个没打开的文件、
    // 或视图还在初始化）就先把文件开到富文本里，而不是退回另一套向导。
    if (!channel.postToLiveView(document.uri, { type: 'export.dialog.open', state })) {
      const opened = await channel.ensureLiveView(document.uri);
      if (!opened || !channel.postToLiveView(document.uri, { type: 'export.dialog.open', state })) {
        void vscode.window.showErrorMessage(
          blocked
            ? `MDMan: 无法导出 Word — ${blocked.title}。${blocked.detail}`
            : 'MDMan: 无法在这个文件上打开富文本编辑器，因此弹不出导出对话框。请确认它已被 MDMan 编辑器打开。'
        );
        return;
      }
    }
    liveExports.set(document.uri.toString(), { document, settings });
  }

  /** Per-document context the dialog needs between its own messages. */
  const liveExports = new Map<
    string,
    {
      document: vscode.TextDocument;
      settings: DocxSettings;
      /** 新建模板步骤：选了哪个源文件、建议叫什么。 */
      draft?: ExportNewTemplateDraft;
      /** 正在跑的导出子进程的开关，由 abort 按。 */
      kill?: () => void;
    }
  >();
  /** Lets the dialog tell a deliberate host re-selection from a plain refresh. */
  const revisions = new Map<string, number>();
  const bumpRevision = (key: string): number => {
    const next = (revisions.get(key) ?? 0) + 1;
    revisions.set(key, next);
    return next;
  };

  async function handleDialog(
    document: vscode.TextDocument,
    post: (message: HostToWebview) => void,
    message: ExportDialogMessage
  ): Promise<void> {
    const key = document.uri.toString();
    const live = liveExports.get(key);
    if (message.action === 'cancel') {
      liveExports.delete(key);
      return;
    }
    if (!live) {
      void vscode.window.showWarningMessage('MDMan: 导出对话框已失效，请重新右键导出。');
      return;
    }
    const { settings } = live;

    if (message.action === 'browse') {
      const output = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(defaultOutputPath(document.uri.fsPath)),
        filters: { 'Word 文档': ['docx'] },
        saveLabel: '导出为 DOCX',
      });
      // Cancel must leave the dialog open with whatever it already had.
      if (output) post({ type: 'export.dialog.path', outputPath: output.fsPath });
      return;
    }

    if (message.action === 'openSettings') {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'mdman.docx');
      return;
    }

    if (message.action === 'newTemplate' || message.action === 'newTemplatePick') {
      // 第一步：选源文件（系统级对话框，居中）。名字不在这里问——
      // showInputBox 出现在窗口最上面，跟对话框隔着一整个编辑器，用户找不到。
      const sourcePath = await pickTemplateSource();
      const state = buildDialogState(document, settings, remembered(), key === '' ? 0 : revisions.get(key) ?? 0);
      if (!sourcePath) {
        // 没选文件：留在原步骤，不拿新 state 盖掉用户已经填的东西。
        if (message.action === 'newTemplatePick' && live.draft) {
          post({ type: 'export.dialog.state', state: { ...state, newTemplate: live.draft } });
        }
        return;
      }
      live.draft = {
        sourcePath,
        suggestedName: suggestedTemplateName(sourcePath),
        scope: 'global',
      };
      post({ type: 'export.dialog.state', state: { ...state, newTemplate: live.draft } });
      return;
    }

    if (message.action === 'newTemplateBack') {
      live.draft = undefined;
      post({ type: 'export.dialog.state', state: buildDialogState(document, settings, remembered(), revisions.get(key) ?? 0) });
      return;
    }

    if (message.action === 'newTemplateCreate') {
      const made = await createTemplateFromSource(
        settings,
        message.sourcePath,
        message.name,
        message.scope
      );
      const state = buildDialogState(document, settings, remembered(), bumpRevision(key));
      if (!made.template) {
        // 留在新建步骤里报错，名字保留用户输的，不要逐回表单让人从头来过。
        live.draft = {
          sourcePath: message.sourcePath,
          suggestedName: message.name,
          scope: message.scope,
          error: made.error,
        };
        post({ type: 'export.dialog.state', state: { ...state, newTemplate: live.draft } });
        return;
      }
      live.draft = undefined;
      // 用户刚亲手建的模板，不选上就等于“点了没反应”。这不是静默替换。
      state.lastTemplate = templateKey(made.template);
      const tags = furnitureTags(made.template);
      const where = made.template.scope === 'global' ? '全局模板库' : '项目模板库';
      state.notice = `模板「${made.template.name}」已创建到${where}并选中${tags.length ? `（含${tags.join(' / ')}）` : '（未检出页眉页脚）'}。`;
      post({ type: 'export.dialog.state', state });
      return;
    }

    if (message.action === 'deleteTemplate') {
      const gone = message.key;
      const parsed = parseTemplateKey(gone);
      await removeTemplate(settings, gone);
      const state = buildDialogState(document, settings, remembered(), bumpRevision(key));
      if (parsed && !state.templates.some(t => t.key === gone)) {
        // 删了就不替他选。告知原因，由用户自己改。
        state.notice = `模板「${parsed.name}」已删除，已改回「不使用模板」；需要的话请手动选一个。`;
      }
      post({ type: 'export.dialog.state', state });
      return;
    }

    if (message.action === 'abort') {
      // 真正杀掉子进程。只把对话框关掉而后台继续跑，用户看到的还是“卡住”。
      live.kill?.();
      post({ type: 'export.dialog.progress', label: '已请求中止' });
      return;
    }

    // action === 'submit'
    const values = message.values;
    // Blocked is re-checked here: the environment can change while the dialog is
    // open, and the form should not even have been shown then.
    //
    // 一次就够：`exportBlocker` 已经把「脚本在不在」和「pandoc 通不通」都问了。
    // 这里原来还单独再问一遍 `scriptsDirFor` 与 `pandocAvailable`，后者是同步
    // `spawnSync`（实测 70~160ms），于是按一次「导出」扩展宿主会白卡两次。
    const blockedNow = await exportBlocker(settings);
    if (blockedNow) {
      post({ type: 'export.dialog.result', ok: false, message: `${blockedNow.title}，无法导出。` });
      return;
    }
    if (!values.outputPath) {
      post({ type: 'export.dialog.result', ok: false, message: '请填写输出文件路径。' });
      return;
    }
    const scriptsDir = scriptsDirFor(settings);
    if (!scriptsDir) {
      post({ type: 'export.dialog.result', ok: false, message: 'docx 管线脚本仍找不到，无法导出。' });
      return;
    }
    const output = vscode.Uri.file(values.outputPath);
    const kill = new Set<() => void>();
    live.kill = () => {
      for (const stop of kill) stop();
    };
    post({ type: 'export.dialog.busy', busy: true, label: '正在导出…' });
    let outcome: ExportOutcome;
    try {
      outcome = await performExport({
        document,
        settings,
        scriptsDir,
        choices: {
          template: resolveTemplateByKey(settings, values.templateKey),
          numbering: values.numbering,
          output,
        },
        flush,
        report: label => post({ type: 'export.dialog.progress', label }),
        onStart: stop => kill.add(stop),
      });
    } catch (error) {
      outcome = {
        ok: false,
        produced: false,
        output,
        lines: [],
        problems: [],
        failure: error instanceof Error ? error.message : String(error),
      };
    }
    live.kill = undefined;
    liveExports.delete(key);
    if (outcome.ok) {
      // 记裸名字：清单里名字是唯一的（项目库优先），而裸名字在换工作区后也仍然
      // 能匹配上全局库里的同一个模板；`scope:name` 会跟着项目库一起失效。
      const used = resolveTemplateByKey(settings, values.templateKey);
      remember({ templateName: used?.name ?? null, numbering: values.numbering });
    }
    // 先收对话框，再弹通知。通知要等用户点一下才 resolve，把它放在
    // 对话框关闭之前，就是“导出后没反应”的真相。
    post({ type: 'export.dialog.busy', busy: false });
    post({ type: 'export.dialog.result', ok: outcome.ok, message: outcome.failure });
    if (outcome.ok) {
      await announce(outcome);
    } else if (!outcome.cancelled) {
      // 失败只写进对话框状态行，而对话框生活在可能被销毁的 webview 里
      // （retainContextWhenHidden:false）——导出中切走标签、或顺手关掉
      // 对话框，原因就再没人看到。失败必须像成功一样走通知，否则就是
      // “导出失败且看不到问题所在”。
      void vscode.window.showErrorMessage(`MDMan: 导出失败 — ${outcome.failure ?? '未知原因'}`);
    } else {
      void vscode.window.showInformationMessage('MDMan: 导出已中止。');
    }
  }

  channel.setExportDialogHandler(handleDialog);

  /**
   * "再导出"：沿用上次模板与章节号，只问一句写到哪。
   * 写位置不能省——静默覆盖一个已存在的 Word 比多弹一次保存框危验得多。
   */
  async function runAgain(document: vscode.TextDocument): Promise<void> {
    const settings = readSettings(document.uri, context.extensionUri, context.globalStorageUri);
    const scriptsDir = scriptsDirFor(settings);
    if (!scriptsDir) {
      const blocked = await exportBlocker(settings);
      void vscode.window.showErrorMessage(`MDMan: 无法导出 Word — ${blocked?.title ?? '依赖缺失'}`);
      return;
    }
    const last = remembered();
    if (!last) {
      void vscode.window.showInformationMessage('还没有可复用的设置，先走一次完整导出。');
      await openDialog(document);
      return;
    }
    const output = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(defaultOutputPath(document.uri.fsPath)),
      filters: { 'Word 文档': ['docx'] },
      saveLabel: '导出为 DOCX',
    });
    if (!output) return;

    const outcome = await performExport({
      document,
      settings,
      scriptsDir,
      choices: {
        template: resolveRememberedTemplate(settings, last.templateName),
        numbering: last.numbering,
        output,
      },
      flush,
    });
    // 没有对话框要收，这里可以直接等通知。
    if (outcome.failure) void vscode.window.showErrorMessage(`MDMan: ${outcome.failure}`);
    else if (outcome.ok) await announce(outcome);
  }

  async function runExport(explicit?: vscode.Uri | vscode.TextDocument, reuseLast = false): Promise<void> {
    const document = resolveDocument(explicit);
    if (!document) {
      // 这条提示必须说清为什么找不到 —— 之前只说"请先打开文档",而用户明明开着。
      void vscode.window.showWarningMessage(
        'MDMan: 当前活动标签不是一个已打开的文档,无法确定要导出哪一个。请在某个 Markdown 文件里再执行。'
      );
      return;
    }

    // "再导出" 不弹对话框：它的存在意义就是少问问题。
    if (reuseLast) {
      await runAgain(document);
      return;
    }

    await openDialog(document);
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('mdman.docx.export', (target?: vscode.Uri | vscode.TextDocument) =>
      runExport(target, false)
    ),
    // 没有可复用设置的情况由 runAgain 自己处理，不在这里重复一遍判断。
    vscode.commands.registerCommand('mdman.docx.exportAgain', (target?: vscode.Uri | vscode.TextDocument) =>
      runExport(target, true)
    ),
    vscode.commands.registerCommand('mdman.docx.createTemplate', () => createTemplate(readSettings(undefined, context.extensionUri, context.globalStorageUri))),
    vscode.commands.registerCommand('mdman.docx.manageTemplates', async () => {
      const settings = readSettings(undefined, context.extensionUri, context.globalStorageUri);
      const libraries = readTemplateLibraries(settings);
      type Managed = vscode.QuickPickItem & { action: 'inspect' | 'create' | 'delete' | 'default'; key?: string };
      const managedItems: Managed[] = [
        ...libraries.merged.map((template): Managed => ({
          label: `$(file-zip) ${template.name}`,
          description: `${template.scope === 'global' ? '全局' : '项目'} · ${template.hasFurniture ? '含页眉 / 页脚 / 背景' : '无页眉页脚'}`,
          detail: template.profilePath,
          action: 'inspect',
          key: templateKey(template),
        })),
        ...(libraries.shadowed.length > 0
          ? [
              {
                label: `$(warning) 全局库里有同名模板被项目库遮住：${libraries.shadowed.join('、')}`,
                action: 'inspect' as const,
              },
            ]
          : []),
        { label: '', kind: vscode.QuickPickItemKind.Separator, action: 'inspect' },
        { label: '$(plus) 从 DOCX 建立模板…', action: 'create' },
        { label: '$(trash) 删除模板…', action: 'delete' },
        { label: '$(gear) 设置为默认模板…', action: 'default' },
      ];
      const picked = await vscode.window.showQuickPick(managedItems, {
        placeHolder: `全局库：${settings.globalTemplateFolder}`,
        ignoreFocusOut: true,
      });
      if (!picked) return;
      if (picked.action === 'create') {
        await createTemplate(settings);
        return;
      }
      if (picked.action === 'delete') {
        await deleteTemplate(settings);
        return;
      }
      if (picked.action === 'default') {
        const target = await vscode.window.showQuickPick(
          readTemplates(settings).map(template => ({
            label: template.name,
            description: template.scope === 'global' ? '全局' : '项目',
          })),
          { placeHolder: '选择默认模板', ignoreFocusOut: true }
        );
        if (!target) return;
        // 写裸名字：与 `Remembered.templateName` 及对话框的记忆兼容。
        await vscode.workspace
          .getConfiguration('mdman.docx')
          .update('defaultTemplate', target.label, vscode.ConfigurationTarget.Workspace);
        void vscode.window.showInformationMessage(`「${target.label}」已设为默认模板。`);
        return;
      }
      if (typeof picked.detail === 'string') {
        await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(picked.detail));
      }
    })
  );
}


