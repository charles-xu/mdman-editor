/**
 * 从 DOCX 导入 Markdown，并可选把 DOCX 的样式抽成模板。
 *
 * 模板落点取决于当前状态：
 *   - 打开工作区（项目）：可存到项目模板库（本地 .mdman/templates）或全局库；
 *   - 单个文件（没有工作区）：项目库不存在，只能存到全局库，或丢弃模板。
 *
 * 导入本身走内置管线的 docx2md.mjs（pandoc → GFM，再规范化图片语法）；模板抽取
 * 复用 `createTemplateFromSource`，所以重名覆盖、项目/全局同名规则与「新建模板」
 * 命令完全一致。
 */
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  assetsDirForImport,
  batchAssetsDirForImport,
  batchImportOutputPath,
  buildDocxToMarkdownArgs,
  defaultImportOutputPath,
  listDocxFiles,
  suggestedTemplateName,
  templateImportChoices,
  classifyImportFailure,
  validateTemplateName,
} from './docxCore';
import { createTemplateFromSource, readSettings } from './docxTemplates';
import { openWithOs } from './openExternal';
import { docxBlocker, scriptsDirFor } from './docxPipeline';
import { runScript } from './docxRun';

const MARKDOWN_EXT = /\.(md|markdown|mdtxt|mdown|mkd|mdx|rmd)$/i;

async function pickImportSource(target?: vscode.Uri): Promise<string | null> {
  if (target && target.scheme === 'file' && /\.docx$/i.test(target.fsPath)) return target.fsPath;
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    openLabel: '选择要导入的 Word 文档',
    filters: { 'Word 文档': ['docx'] },
  });
  return picked && picked.length > 0 ? picked[0].fsPath : null;
}

export async function importDocxToMarkdown(
  context: vscode.ExtensionContext,
  target?: vscode.Uri
): Promise<void> {
  const sourceDocx = await pickImportSource(target);
  if (!sourceDocx) return;

  const sourceUri = vscode.Uri.file(sourceDocx);
  // Anchor settings at the source DOCX so the project template library is the
  // workspace that actually contains this file (or null for a single file).
  const settings = readSettings(sourceUri, context.extensionUri, context.globalStorageUri);
  const blocked = await docxBlocker(settings);
  if (blocked) {
    void vscode.window.showErrorMessage(`MDMan: 无法导入 DOCX — ${blocked.title}。${blocked.detail}`);
    return;
  }
  // docxBlocker 已经确认过 scriptsDirFor 非空；这里只做类型收窄与导入脚本存在性检查，
  // 不重复弹第二条缺脚本提示（旧版自定义 skillPath 可能没有 docx2md）。
  const scriptsDir = scriptsDirFor(settings);
  if (!scriptsDir) return;
  if (!fs.existsSync(path.join(scriptsDir, 'docx2md.mjs'))) {
    void vscode.window.showErrorMessage(
      `MDMan: 当前 docx 管线里没有 docx2md.mjs（${scriptsDir}）。请改用扩展自带的初始管线，或更新自定义管线。`
    );
    return;
  }

  const saved = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(defaultImportOutputPath(sourceDocx)),
    filters: { 'Markdown': ['md'] },
    saveLabel: '导入为 Markdown',
  });
  if (!saved) return;
  const outputPath = MARKDOWN_EXT.test(saved.fsPath) ? saved.fsPath : `${saved.fsPath}.md`;
  const outputUri = vscode.Uri.file(outputPath);

  const hasProjectLibrary = Boolean(settings.projectTemplateFolder);
  const templateChoice = await vscode.window.showQuickPick(
    templateImportChoices(hasProjectLibrary),
    {
      placeHolder: hasProjectLibrary
        ? 'DOCX 里的样式模板怎么处理？'
        : '当前是单文件（未打开工作区）—— 模板只能存到全局模板库，或丢弃',
      ignoreFocusOut: true,
    }
  );
  if (!templateChoice) return;

  let templateName: string | null = null;
  if (templateChoice.action === 'save') {
    const pickedName = await vscode.window.showInputBox({
      prompt: `模板名称（保存到${templateChoice.scope === 'global' ? '全局' : '项目'}模板库，会成为文件名）`,
      value: suggestedTemplateName(sourceDocx),
      ignoreFocusOut: true,
      validateInput: value => validateTemplateName(value),
    });
    if (!pickedName) return;
    templateName = pickedName;
  }

  const workspaceFolder =
    vscode.workspace.getWorkspaceFolder(outputUri) ??
    vscode.workspace.getWorkspaceFolder(sourceUri);
  const workspaceRoot = workspaceFolder?.uri.fsPath ?? null;
  const imageFolder = vscode.workspace
    .getConfiguration('mdman', sourceUri)
    .get<string>('imageFolder', 'assets');
  const assetsDir = assetsDirForImport(outputPath, workspaceRoot, imageFolder);
  const buildDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mdman-docx2md-'));

  let result;
  try {
    result = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `正在从 ${path.basename(sourceDocx)} 导入 Markdown…`,
        cancellable: false,
      },
      () => runScript(buildDocxToMarkdownArgs({
        scriptsDir,
        sourceDocx,
        outputMarkdown: outputPath,
        assetsDir,
        buildDir,
        noStyle: true,
      }))
    );
  } finally {
    await fs.promises.rm(buildDir, { recursive: true, force: true });
  }

  if (result.exitCode !== 0 || !fs.existsSync(outputPath)) {
    const detail = (result.stderr || result.stdout).trim().slice(0, 600);
    const classified = classifyImportFailure(result.stdout, result.stderr);
    // 管线的报错已经把「加密/受保护/旧格式」的可操作指引写全了；只在它没写出
    // 原因（exitCode=1 的普通失败）时补一句提示，避免同一个提示重复两遍。
    const suffix = classified.reason
      ? ''
      : classified.kind === 'encrypted'
        ? '（文档受密码或权限保护，管线无法解密；请先解除保护另存后再导入）'
        : classified.kind === 'unreadable'
          ? '（文档可能不是标准 .docx 或已损坏；可先用 Word 另存为标准 .docx）'
          : '';
    void vscode.window.showErrorMessage(
      `MDMan: 从 DOCX 导入失败${detail ? ` — ${detail}` : '，没有生成 Markdown 文件。'}${suffix}`
    );
    return;
  }

  let templateNote = '';
  let templateFailure = '';
  if (templateChoice.action === 'save' && templateName) {
    const made = await createTemplateFromSource(settings, sourceDocx, templateName, templateChoice.scope);
    if (made.template) {
      const where = made.template.scope === 'global' ? '全局模板库' : '项目模板库';
      templateNote = `模板「${made.template.name}」已保存到${where}${made.error ? `（${made.error}）` : '。'}`;
    } else {
      templateFailure = made.error || '模板保存失败。';
    }
  }

  try {
    await vscode.commands.executeCommand('vscode.openWith', outputUri, 'mdman.editor');
  } catch {
    // The file is already on disk; opening is a convenience, not part of import success.
    try {
      await vscode.commands.executeCommand('vscode.open', outputUri);
    } catch {
      // Notification below still tells the user where the file is.
    }
  }

  if (templateFailure) {
    void vscode.window.showWarningMessage(
      `MDMan: Markdown 已导入 → ${outputPath}，但模板未保存：${templateFailure}`
    );
  } else {
    void vscode.window.showInformationMessage(
      `MDMan: 已导入 Markdown → ${outputPath}${templateNote ? `\n${templateNote}` : ''}`
    );
  }
}

interface BatchImportItem {
  /** 源 .docx 绝对路径。 */
  source: string;
  /** 相对源目录的 POSIX 路径（输出时保留目录结构）。 */
  relative: string;
  /** 输出的 .md 绝对路径。 */
  output: string;
}

interface BatchImportResult extends BatchImportItem {
  ok: boolean;
  error?: string;
  /** 失败归类：加密/受保护/不可读/其他。 */
  failureKind?: 'encrypted' | 'protected' | 'unreadable' | 'other';
}

async function pickFolder(title: string): Promise<string | null> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: title,
  });
  return picked && picked.length > 0 ? picked[0].fsPath : null;
}

/**
 * 从一个目录批量导入 DOCX → Markdown。
 *
 * 流程：选源目录 → 是否包含子目录 → 选目的地目录 → 逐份调用 docx2md.mjs；
 * 输出保留相对目录结构，图片目录按文档再分一层防止同名 fig-00-1.png 互相覆盖。
 * 批量导入只转换 Markdown，不抽取/保存样式模板。
 */
export async function importFolderToMarkdown(context: vscode.ExtensionContext): Promise<void> {
  const sourceDir = await pickFolder('选择要批量导入的 DOCX 所在目录');
  if (!sourceDir) return;

  const scope = await vscode.window.showQuickPick(
    [
      { label: '包含子目录', description: '递归转换所有子目录里的 .docx', recursive: true },
      { label: '仅当前目录', description: '不进入子目录', recursive: false },
    ],
    { placeHolder: '是否包含子目录？', ignoreFocusOut: true }
  );
  if (!scope) return;

  const destinationDir = await pickFolder('选择 Markdown 导出到哪个目录');
  if (!destinationDir) return;

  const destinationUri = vscode.Uri.file(destinationDir);
  const sourceUri = vscode.Uri.file(sourceDir);
  // 设置锚在目的地目录上：按当前工作区解析 docx 管线与图片目录。
  const settings = readSettings(destinationUri, context.extensionUri, context.globalStorageUri);
  const blocked = await docxBlocker(settings);
  if (blocked) {
    void vscode.window.showErrorMessage(`MDMan: 无法批量导入 DOCX — ${blocked.title}。${blocked.detail}`);
    return;
  }
  const scriptsDir = scriptsDirFor(settings);
  if (!scriptsDir) return;
  if (!fs.existsSync(path.join(scriptsDir, 'docx2md.mjs'))) {
    void vscode.window.showErrorMessage(
      `MDMan: 当前 docx 管线里没有 docx2md.mjs（${scriptsDir}）。请改用扩展自带的初始管线，或更新自定义管线。`
    );
    return;
  }

  const docxFiles = listDocxFiles(sourceDir, {
    recursive: scope.recursive,
    excludeDir: destinationDir,
  });
  if (docxFiles.length === 0) {
    void vscode.window.showInformationMessage(
      `MDMan: ${sourceDir} 里没有找到 .docx 文件${scope.recursive ? '（已包含子目录）' : ''}。`
    );
    return;
  }

  const plan: BatchImportItem[] = docxFiles.map(relative => ({
    source: path.join(sourceDir, ...relative.split('/')),
    relative,
    output: batchImportOutputPath(destinationDir, relative),
  }));

  const conflicts = plan.filter(item => fs.existsSync(item.output));
  let skipExisting = false;
  if (conflicts.length > 0) {
    const answer = await vscode.window.showWarningMessage(
      `目的地已有 ${conflicts.length} 个同名 Markdown（本批共 ${plan.length} 份 DOCX），怎么处理？`,
      { modal: true },
      '覆盖',
      '跳过已存在'
    );
    if (!answer) return;
    skipExisting = answer === '跳过已存在';
  }
  const pending = skipExisting ? plan.filter(item => !fs.existsSync(item.output)) : plan;
  if (pending.length === 0) {
    void vscode.window.showInformationMessage(
      'MDMan: 目的地已存在全部同名 Markdown，没有需要导入的文件。'
    );
    return;
  }

  // 批量导入只转 Markdown，不再处理样式模板。
  const workspaceFolder =
    vscode.workspace.getWorkspaceFolder(destinationUri) ??
    vscode.workspace.getWorkspaceFolder(sourceUri);
  const workspaceRoot = workspaceFolder?.uri.fsPath ?? null;
  const imageFolder = vscode.workspace
    .getConfiguration('mdman', destinationUri)
    .get<string>('imageFolder', 'assets');

  const tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mdman-docx2md-batch-'));
  const results: BatchImportResult[] = [];
  let cancelled = false;
  try {
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `正在批量导入 ${pending.length} 份 DOCX…`,
        cancellable: true,
      },
      async (progress, token) => {
        let currentKill: (() => void) | null = null;
        token?.onCancellationRequested?.(() => currentKill?.());
        for (let i = 0; i < pending.length; i++) {
          if (token?.isCancellationRequested) { cancelled = true; break; }
          const item = pending[i];
          progress.report({ message: `(${i + 1}/${pending.length}) ${path.basename(item.source)}` });
          const assetsDir = batchAssetsDirForImport(item.output, item.relative, workspaceRoot, imageFolder);
          const buildDir = path.join(tempRoot, `build-${i}`);
          const result = await runScript(
            buildDocxToMarkdownArgs({
              scriptsDir,
              sourceDocx: item.source,
              outputMarkdown: item.output,
              assetsDir,
              buildDir,
              noStyle: true,
            }),
            undefined,
            kill => { currentKill = kill; }
          );
          currentKill = null;
          if (token?.isCancellationRequested) { cancelled = true; break; }
          if (result.exitCode !== 0 || !fs.existsSync(item.output)) {
            const detail = (result.stderr || result.stdout)
              .trim()
              .split(/\r?\n/)
              .slice(-4)
              .join('\n')
              .slice(0, 400);
            const classified = classifyImportFailure(result.stdout, result.stderr);
            results.push({
              ...item,
              ok: false,
              error: detail || `退出码 ${result.exitCode}`,
              failureKind: classified.kind,
            });
          } else {
            results.push({ ...item, ok: true });
          }
        }
      }
    );
  } finally {
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  }

  const converted = results.filter(item => item.ok);
  const failed = results.filter(item => !item.ok);
  const skipped = plan.length - pending.length;
  const unprocessed = pending.length - results.length;

  const summary = [
    `成功 ${converted.length} 份`,
    failed.length ? `失败 ${failed.length} 份` : '',
    skipped ? `跳过已存在 ${skipped} 份` : '',
    cancelled ? `已中止（剩余 ${unprocessed} 份未处理）` : '',
  ].filter(Boolean).join('，');

  if (converted.length === 0 && failed.length === 0) {
    void vscode.window.showInformationMessage(`MDMan: 批量导入已取消，未写入任何文件。`);
    return;
  }

  const detailLines: string[] = [`输出目录：${destinationDir}`];
  if (failed.length) {
    const kindLabel: Record<string, string> = {
      encrypted: '加密/权限保护',
      protected: '受保护（内容可读）',
      unreadable: '无法读取',
      other: '失败',
    };
    detailLines.push(
      '',
      '## 失败',
      ...failed.map(item => `- ${item.relative}${item.failureKind ? ` [${kindLabel[item.failureKind] || item.failureKind}]` : ''}：${(item.error || '').split('\n')[0]}`)
    );
  }
  if (skipped) detailLines.push('', `## 跳过已存在（${skipped}）`);
  detailLines.push('', `## 已导入（${converted.length}）`, ...converted.map(item => `- ${item.relative} → ${item.output}`));

  if (failed.length > 0) {
    const choice = await vscode.window.showWarningMessage(
      `MDMan: 批量导入完成 —— ${summary}`,
      '查看明细',
      '打开输出目录'
    );
    if (choice === '查看明细') {
      const doc = await vscode.workspace.openTextDocument({
        content: `# 批量导入明细\n\n${detailLines.join('\n')}\n`,
        language: 'markdown',
      });
      await vscode.window.showTextDocument(doc);
    }
    if (choice === '打开输出目录') await openWithOs(destinationDir);
    return;
  }

  const choice = await vscode.window.showInformationMessage(
    `MDMan: 批量导入完成 —— ${summary} → ${destinationDir}`,
    '打开输出目录'
  );
  if (choice === '打开输出目录') await openWithOs(destinationDir);
}
