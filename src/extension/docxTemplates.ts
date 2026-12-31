/**
 * The template libraries: reading both stores, and creating / deleting entries.
 *
 * Split from `docxCommands.ts` because the library is a data store, not a
 * command: the dialog, the command palette and "re-export" all read and write
 * it, and none of them owns it. Keeping the store here means the shadowing rule
 * (project library wins on a name clash) is stated once, next to the code that
 * applies it, instead of being implied by the order of calls in a command.
 */
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  buildExtractStyleArgs, listTemplates, mergeTemplateLibraries, parseTemplateKey,
  shadowedTemplateNames, templateKey, validateTemplateName,
  type TemplateInfo,
} from './docxCore';
import {
  globalTemplateFolder, projectTemplateFolder, DEFAULT_TEMPLATE_FOLDER, type TemplateScope,
} from './templateLocations';
import type { DocxSettings } from './docxShared';
import { scriptsDirFor } from './docxPipeline';
import { runScript } from './docxRun';

export function readSettings(
  documentUri?: vscode.Uri,
  extensionUri?: vscode.Uri,
  globalStorageUri?: vscode.Uri
): DocxSettings {
  const cfg = vscode.workspace.getConfiguration('mdman.docx');
  const anchor = documentUri ?? vscode.window.activeTextEditor?.document.uri;
  const base = anchor ? vscode.workspace.getWorkspaceFolder(anchor) : undefined;
  // 两套模板库：
  //   - 全局库（globalStorage 下）= 所有项目共享，新建模板默认落这里；
  //   - 项目库（工作区里的 .mdman/templates）= 跟仓库进 git，供团队共用。
  // mdman.docx.templateFolder 是项目模板库目录。
  const projectFolder = cfg.get<string>('templateFolder', DEFAULT_TEMPLATE_FOLDER);
  const globalFolder = cfg.get<string>('globalTemplateFolder', '');
  return {
    globalTemplateFolder: globalTemplateFolder(globalStorageUri?.fsPath, globalFolder),
    projectTemplateFolder: projectTemplateFolder(projectFolder, base?.uri.fsPath),
    defaultTemplate: cfg.get<string>('defaultTemplate', ''),
    toc: cfg.get<boolean>('toc', false),
    tocDepth: cfg.get<number>('tocDepth', 0),
    // ⚠️ 所有「版式」设置统一口径：**空串 / 0 = 没设过**，一律不传给管线。
    //
    // package.json 里这些项的 default 就是空串 / 0（不是 a4 / 3 这种真值）。这是刻意的：
    // 若默认值是真值，get() 读到的永远非空，调用方只能无条件传参，就会盖掉模板档案。
    // 「空 = 未设置」这一个机制贯穿全部，不再需要 inspect() 区分「用户设成了 a4」与
    // 「默认是 a4」。
    //
    // 判定与传参见 docxCore.buildMd2DocxArgs；不变量测试在 test/docxCore.test.mjs。
    page: cfg.get<string>('page', '') as DocxSettings['page'],
    margins: cfg.get<string>('margins', ''),
    bodyFontEastAsia: cfg.get<string>('bodyFontEastAsia', ''),
    bodyFontLatin: cfg.get<string>('bodyFontLatin', ''),
    headingFontEastAsia: cfg.get<string>('headingFontEastAsia', ''),
    bodySizeHalfPt: cfg.get<number>('bodySizeHalfPt', 0),
    extensionUriFsPath: extensionUri?.fsPath ?? '',
  };
}

/**
 * 模板库读盘：分别列出两套库，再合成对话框看到的那一份清单。
 *
 * **同名时项目库优先**：项目库里的模板是给这个仓库写的，跟着文档一起走；
 * 机器上那份全局模板只是「没更具体的东西时」的后备。合并顺序因此也是项目在前。
 *
 * 为什么不落 `os.tmpdir()`（见 templateLocations.ts 的长注释）：Windows 会清
 * TEMP，模板连同 `.page` sidecar（页眉页脚背景）会一起无声消失。
 */
export function readTemplateLibraries(settings: DocxSettings): {
  global: TemplateInfo[];
  project: TemplateInfo[];
  merged: TemplateInfo[];
  shadowed: string[];
} {
  const fsProbe = {
    existsSync: (p: string) => fs.existsSync(p),
    readdir: (p: string) => fs.readdirSync(p),
    stat: (p: string) => fs.statSync(p),
  };
  const global = listTemplates(settings.globalTemplateFolder, fsProbe, 'global');
  const project = settings.projectTemplateFolder
    ? listTemplates(settings.projectTemplateFolder, fsProbe, 'project')
    : [];
  return {
    global,
    project,
    merged: mergeTemplateLibraries(global, project),
    shadowed: shadowedTemplateNames(global, project),
  };
}

/** Backwards-compatible view: just the merged list. */
export function readTemplates(settings: DocxSettings): TemplateInfo[] {
  return readTemplateLibraries(settings).merged;
}

/** Folder a new template is written to for the given scope. */
function folderForScope(settings: DocxSettings, scope: TemplateScope): string | null {
  if (scope === 'project') return settings.projectTemplateFolder;
  return settings.globalTemplateFolder;
}

/**
 * Step 2 of 新建模板: extract the style profile from a chosen DOCX.
 *
 * Returns the reason instead of throwing when it fails, because the dialog
 * shows that reason inline; the standalone command shows it as an error toast.
 */
export async function createTemplateFromSource(
  settings: DocxSettings,
  sourceDocx: string,
  name: string,
  scope: TemplateScope
): Promise<{ template: TemplateInfo | null; error: string }> {
  const invalid = validateTemplateName(name);
  if (invalid) return { template: null, error: invalid };

  const folder = folderForScope(settings, scope);
  if (!folder) {
    return { template: null, error: '当前没有打开工作区，无法保存到项目模板库。请改用「全局」，或先打开一个文件夹。' };
  }
  // 同名模板的处理必须分两种：
  //   - 在**另一套库**里重名：合并清单只能显示一份，而**项目库优先**，所以
  //     写进全局库的同名模板永远轮不到 —— 等于创建一个看不见的文件，
  //     删除时也选不到它。直接拒绝，让用户改名。
  //   - 在**同一套库**里重名：那是覆盖，会连 `.page` sidecar 一起替换，必须问。
  const libraries = readTemplateLibraries(settings);
  const sameScope = (scope === 'global' ? libraries.global : libraries.project).find(
    template => template.name === name
  );
  const otherScope = (scope === 'global' ? libraries.project : libraries.global).find(
    template => template.name === name
  );
  // Only ONE direction is a problem: a new GLOBAL template whose name is taken
  // by a project one would never be listed (project wins the merge), so that
  // file would be invisible and undeletable. A new PROJECT template shadowing a
  // global one is exactly the intended precedence, so it is allowed.
  if (otherScope && otherScope.scope === 'project' && !sameScope) {
    // Writing into the global library while the project one already holds the
    // name is worse than it sounds: project wins the merge, so that global file
    // would never be listed or exportable.
    return {
      template: null,
      error: `已有项目模板「${name}」。项目库优先，写进全局库的同名模板不会被列出。请换个名字，或先删除原来那个。`,
    };
  }
  if (sameScope) {
    const confirm = await vscode.window.showWarningMessage(
      `模板「${name}」已存在，继续会覆盖它（含页眉页脚 sidecar）。`,
      { modal: true },
      '覆盖'
    );
    if (confirm !== '覆盖') return { template: null, error: '已取消：模板未被覆盖。' };
  }

  const scriptsDir = scriptsDirFor(settings);
  if (!scriptsDir) return { template: null, error: '找不到 docx 管线脚本（resources/document-pipeline），无法抽取模板。请重装扩展。' };

  await fs.promises.mkdir(folder, { recursive: true });
  const templateDir = path.join(folder, name);
  // Extract into a temporary sibling first: if extraction fails, an existing
  // template with the same name must stay intact instead of being deleted
  // before we know the new one is usable.
  const tempDir = path.join(folder, `.${name}.tmp-${process.pid}-${Date.now()}`);
  const profileOut = path.join(tempDir, 'style.json');
  const sidecarDir = path.join(tempDir, 'page');
  await fs.promises.rm(tempDir, { recursive: true, force: true });
  await fs.promises.mkdir(tempDir, { recursive: true });

  let result;
  try {
    result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `正在从 DOCX 抽取模板「${name}」（${scope === 'global' ? '全局' : '项目'}）…` },
      () => runScript(buildExtractStyleArgs({ scriptsDir, sourceDocx, profileOut, furnitureDir: sidecarDir }))
    );
  } catch (error) {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
    return { template: null, error: `模板「${name}」创建失败。${error instanceof Error ? error.message : String(error)}` };
  }

  if (result.exitCode !== 0 || !fs.existsSync(profileOut)) {
    const detail = (result.stderr || result.stdout).slice(0, 400);
    await fs.promises.rm(tempDir, { recursive: true, force: true });
    return {
      template: null,
      error: result.killed
        ? '抽取已中止。'
        : `模板「${name}」创建失败。${detail}`,
    };
  }
  await fs.promises.rm(templateDir, { recursive: true, force: true });
  await fs.promises.rename(tempDir, templateDir);

  const hasFurniture = fs.existsSync(sidecarDir)
    && fs.readdirSync(sidecarDir).some(f => /^(header|footer)\d*\.xml$/i.test(f));
  const template = readTemplates(settings).find(item => item.name === name) ?? null;
  return {
    template,
    error: hasFurniture ? '' : '未检出页眉页脚（源 Word 里可能就没有）。',
  };
}

/**
 * Delete one template, addressed by its `scope:name` key.
 *
 * The key is what makes 删除 hit the file the user was looking at: the merged
 * listing drops a GLOBAL template shadowed by a project one, so a name-only
 * lookup could resolve to a file that is not even in the list.
 */
export async function removeTemplate(settings: DocxSettings, key: string): Promise<void> {
  const target = readTemplates(settings).find(template => templateKey(template) === key);
  if (!target) {
    const parsed = parseTemplateKey(key);
    void vscode.window.showInformationMessage(`模板「${parsed?.name ?? key}」已经不在了。`);
    return;
  }
  const where = target.scope === 'global' ? '全局' : '项目';
  const confirm = await vscode.window.showWarningMessage(
    `删除${where}模板「${target.name}」?整个模板目录（style.json 与 page/ sidecar）都会移除。`,
    { modal: true },
    '删除'
  );
  if (confirm !== '删除') return;
  await fs.promises.rm(path.dirname(target.profilePath), { recursive: true, force: true });
  void vscode.window.showInformationMessage(`模板「${target.name}」已删除。`);
}


export { parseTemplateKey };
