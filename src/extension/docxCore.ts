/**
 * DOCX core: script discovery, template registry, export/import argument
 * construction. Free of the vscode import so node --test can pin it.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TemplateScope } from './templateLocations';

export interface PipelineLocation {
  scriptsDir: string;
}

export interface FsProbe {
  existsSync: (p: string) => boolean;
  isDirectory?: (p: string) => boolean;
}

/** Locate the pipeline bundled with the extension (in-package copy only). */
export function findPipelineScripts(
  fs: FsProbe,
  extensionUriFsPath?: string
): PipelineLocation | null {
  if (!extensionUriFsPath) return null;
  // 固定用正斜杠拼：docxCore.test 按正斜杠字面量断言路径，且 Node 在
  // Windows 上对正斜杠路径的 existsSync/spawn 完全兼容——保持一致最稳。
  const scriptsDir = `${extensionUriFsPath}/resources/document-pipeline/scripts`;
  return fs.existsSync(`${scriptsDir}/md2docx.mjs`) ? { scriptsDir } : null;
}

/** Template names become file names; return null when valid, else the reason. */
export function validateTemplateName(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) return '名称不能为空';
  if (trimmed === '.' || trimmed === '..') return '名称不能是 . 或 ..';
  if (/[\\/]/.test(trimmed)) return '名称不能包含路径分隔符';
  if (/[:*?"<>|]/.test(trimmed)) return '名称不能包含 : * ? " < > |';
  if (trimmed.length > 60) return '名称过长（上限 60 字符）';
  return null;
}

/** Prefill for a template name: the source DOCX stem, or a safe fallback. */
export function suggestedTemplateName(sourceDocx: string): string {
  const stem = path.basename(sourceDocx, path.extname(sourceDocx));
  return validateTemplateName(stem) ? '模板' : stem;
}

/** Re-exported so callers of this module do not need a second import. */
export {
  mergeTemplateLibraries,
  parseTemplateKey,
  shadowedTemplateNames,
  templateKey,
  type TemplateScope,
} from './templateLocations';

export interface TemplateInfo {
  name: string;
  profilePath: string;
  /** Sidecar with header/footer/background parts. Absent means no furniture. */
  pageDir: string | null;
  hasFurniture: boolean;
  mtimeMs: number;
  /** Which library the template lives in. Two libraries can hold the same name. */
  scope: TemplateScope;
}

/** A template is one directory `<name>/style.json` plus an optional `<name>/page/` sidecar. */
export function listTemplates(
  folder: string,
  fs: FsProbe & { readdir: (p: string) => string[]; stat: (p: string) => { mtimeMs: number } },
  scope: TemplateScope = 'project'
): TemplateInfo[] {
  if (!fs.existsSync(folder)) return [];
  const templates: TemplateInfo[] = [];

  for (const entry of fs.readdir(folder)) {
    if (validateTemplateName(entry)) continue;
    const profilePath = `${folder}/${entry}/style.json`;
    if (!fs.existsSync(profilePath)) continue;
    const pageDir = `${folder}/${entry}/page`;
    const hasPage = fs.existsSync(pageDir);
    // 目录存在 ≠ 有家具：空壳 page 目录（例如只写了 theme1.xml）按目录存在判
    // hasFurniture 会让这类模板导出时被 checkFurniture 判成「页眉页脚没注入」，
    // 所以要看目录里真的有 header/footer 部件。
    let hasParts = false;
    if (hasPage) {
      try {
        hasParts = fs.readdir(pageDir).some(f => /^(header|footer)\d*\.xml$/i.test(f));
      } catch {
        hasParts = false;
      }
    }
    templates.push({
      name: entry,
      profilePath,
      pageDir: hasPage ? pageDir : null,
      hasFurniture: hasPage && hasParts,
      mtimeMs: fs.stat(profilePath).mtimeMs,
      scope,
    });
  }

  return templates.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
}

export interface ExtractStyleRequest {
  scriptsDir: string;
  sourceDocx: string;
  profileOut: string;
  furnitureDir?: string;
}

export function buildExtractStyleArgs(request: ExtractStyleRequest): string[] {
  const args = [
    `${request.scriptsDir}/extract-style.mjs`,
    request.sourceDocx,
    '-o',
    request.profileOut,
  ];
  if (request.furnitureDir) args.push(`--furniture-dir=${request.furnitureDir}`);
  return args;
}

export interface ExportOptions {
  scriptsDir: string;
  markdownPath: string;
  outputDocx: string;
  /** Style profile path, or null to use the pipeline's default template. */
  profilePath: string | null;
  toc: boolean;
  /** 目录层级；`0` / undefined = 没设过 → 不传，让模板档案的 `toc.depth` 说话。 */
  tocDepth?: number;
  /** 页面尺寸：空 = 用户没显式设过，不传 --page，让模板说话。 */
  page?: 'a4' | 'letter' | '';
  margins?: string;
  /** 正文字体与字号覆盖（空 / 0 = 不覆盖）；越过模板档案，只改导出的成品。 */
  bodyFontEastAsia?: string;
  bodyFontLatin?: string;
  headingFontEastAsia?: string;
  bodySizeHalfPt?: number;
  /** Review sidecar JSON path; comments are injected as Word comments. */
  reviews?: string;
}

/** --style rebuilds reference.docx from the profile; --json returns a report. */
export function buildMd2DocxArgs(options: ExportOptions): string[] {
  const args = [`${options.scriptsDir}/md2docx.mjs`, options.markdownPath, '-o', options.outputDocx, '--json'];
  if (options.profilePath) {
    args.push(`--style=${options.profilePath}`);
  } else {
    // No profile chosen: do not let md2docx silently pick up a sibling
    // `<name>.style.json` and surprise the user about which template ran.
    args.push('--no-style');
  }
  if (options.toc) {
    args.push('--toc');
    // 0 / undefined = 没设过：不传，md2docx 会退到档案里的 toc.depth，再退到 3。
    // 不能在这里给默认值，否则档案的 toc.depth 永远被盖掉。
    if (options.tocDepth) args.push(`--toc-depth=${options.tocDepth}`);
  }
  // `page` / `margins` 只在**用户显式设过**时才传（readSettings 用 inspect 判的）。
  // 传了就等于「显式覆盖模板」：md2docx 见到 `--page` 会用脚本默认页边距重写 sectPr，
  // 把风格档案里量好的页面设置整块抹掉。空串 = 没设过 = 让模板说话。
  if (options.page) args.push(`--page=${options.page}`);
  if (options.margins) args.push(`--margins=${options.margins}`);
  // 字体/字号覆盖：只在用户真的设过时才传（空串 / 0 = 没设）。与 page 同理 ——
  // 传一个「没设过」的值会让报告里出现一条覆盖记录，读报告的人以为设置生效了。
  if (options.bodyFontEastAsia) args.push(`--body-font=${options.bodyFontEastAsia}`);
  if (options.bodyFontLatin) args.push(`--latin-font=${options.bodyFontLatin}`);
  if (options.headingFontEastAsia) args.push(`--heading-font=${options.headingFontEastAsia}`);
  if (options.bodySizeHalfPt) args.push(`--body-size=${options.bodySizeHalfPt}`);
  if (options.reviews) args.push(`--reviews=${options.reviews}`);
  return args;
}

/** md2docx echoes the command line before its JSON report; locate the last JSON object. */
function locateJson(stdout: string): string | null {
  const starts: number[] = [];
  const bracePattern = /^\{\s*$/gm;
  for (let match = bracePattern.exec(stdout); match; match = bracePattern.exec(stdout)) {
    starts.push(match.index);
  }
  let fallback: string | null = null;
  for (let i = starts.length - 1; i >= 0; i--) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let p = starts[i]; p < stdout.length; p++) {
      const char = stdout[p];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          const segment = stdout.slice(starts[i], p + 1);
          try {
            const value = JSON.parse(segment) as { out?: unknown; docx?: unknown };
            if (value && typeof value.out === 'string') {
              if (value.docx !== undefined) return segment; // 最终报告都带 docx
              fallback = segment; // preflight 只有 out/selfCheck
            }
          } catch {
            break;
          }
        }
      }
    }
  }
  return fallback;
}

export interface ExportReport {
  ok: boolean;
  output: string;
  /** Headings/tables/images counted in the produced docx and in the source. */
  docx?: { headingTotal?: number; headings?: Record<string, number>; tables?: number; media?: number; page?: string };
  source?: { headings?: number; tables?: number; images?: number; mermaid?: number };
  pageBreaks?: number;
  warnings?: string[];
  /** 页眉/页脚/背景/水印 - the reason a template exists at all. */
  furniture?: {
    applied?: boolean;
    headers?: string[];
    footers?: string[];
    background?: boolean;
    watermark?: string[];
    theme?: boolean;
    sectPr?: boolean;
  };
  mermaid?: { blocks?: number; rendered?: number; failed?: string[] };
  comments?: { injected?: number; skipped?: number };
  raw?: string;
  exitCode?: number;
  stderr?: string;
}

export function parseExportReport(stdout: string, stderr: string, exitCode: number, output: string): ExportReport {
  if (exitCode !== 0) {
    return { ok: false, output, raw: stdout, exitCode, stderr: stderr || stdout };
  }
  const json = locateJson(stdout);
  if (!json) {
    return { ok: false, output, raw: stdout, exitCode, stderr: '导出脚本没有输出 JSON 报告，可能版本不匹配' };
  }
  try {
    const parsed = JSON.parse(json);
    const warnings: string[] = Array.isArray(parsed.warnings) ? parsed.warnings : [];
    return {
      ok: warnings.length === 0,
      output,
      docx: parsed.docx,
      source: parsed.markdown ?? parsed.source,
      pageBreaks: parsed.pageBreaks,
      warnings,
      furniture: parsed.pageFurniture,
      mermaid: parsed.mermaid,
      comments: parsed.comments,
      raw: stdout,
      exitCode,
    };
  } catch (error) {
    return {
      ok: false,
      output,
      exitCode,
      stderr: `解析导出报告失败：${error instanceof Error ? error.message : String(error)}`,
      raw: stdout,
    };
  }
}

/** Counts are the acceptance check: markdown and docx heading/table/image counts must agree. */
export function compareCounts(report: ExportReport): string[] {
  const problems: string[] = [];
  if (!report.docx || !report.source) return problems;

  const docxHeadings = report.docx.headingTotal ?? countMapValues(report.docx.headings);
  const pairs: Array<[string, number | undefined, number | undefined]> = [
    ['标题', report.source.headings, docxHeadings],
    ['表格', report.source.tables, report.docx.tables],
  ];
  for (const [label, fromSource, toDocx] of pairs) {
    if (typeof fromSource !== 'number' || typeof toDocx !== 'number') {
      problems.push(`${label}计数缺失，无法核对（Markdown ${fromSource}，Word ${toDocx}）`);
      continue;
    }
    // The first H1 becomes the Word Title style, so a difference of one is expected.
    if (Math.abs(fromSource - toDocx) > 1) {
      problems.push(`${label}数量不一致：Markdown ${fromSource}，Word ${toDocx}`);
    }
  }

  // mermaid: the pipeline aborts on a mismatch, but a partial failure must still
  // be reported rather than shipped as a document with missing diagrams.
  const mermaid = report.mermaid;
  if (mermaid && typeof mermaid.blocks === 'number') {
    if ((mermaid.failed ?? []).length > 0) {
      const failedList = mermaid.failed ?? [];
      problems.push(`mermaid 渲染失败 ${failedList.length} 处：${failedList.join(', ')}`);
    } else if (typeof mermaid.rendered === 'number' && mermaid.rendered !== mermaid.blocks) {
      problems.push(`mermaid 块 ${mermaid.blocks} 个，只渲染出 ${mermaid.rendered} 个`);
    }
  }

  return problems;
}

function countMapValues(map: Record<string, number> | undefined): number | undefined {
  if (!map || typeof map !== 'object') return undefined;
  return Object.values(map).reduce((sum, value) => sum + (Number(value) || 0), 0);
}

/** A template with furniture must carry it into the output; report missing parts. */
export interface FurnitureExpectation {
  headers: boolean;
  footers: boolean;
  /** 是否应该把档案里的背景（<w:background>）注进成品。 */
  background?: boolean;
}

/** 选中的模板本来带什么（以档案 pageFurniture 为准），供 checkFurniture 逐个核对。 */
export function furnitureExpectation(template: TemplateInfo | null): boolean | FurnitureExpectation {
  if (!template) return false;
  let profile: { pageFurniture?: { parts?: { name?: string }[]; background?: string | null } } | null = null;
  try {
    profile = JSON.parse(fs.readFileSync(template.profilePath, 'utf8'));
  } catch {
    return template.hasFurniture;
  }
  const furniture = profile?.pageFurniture;
  const parts = Array.isArray(furniture?.parts) ? furniture.parts : [];
  const headers = parts.some(part => /^header/i.test(part?.name ?? ''));
  const footers = parts.some(part => /^footer/i.test(part?.name ?? ''));
  const background = !!furniture?.background;
  if (headers || footers || background) return { headers, footers, background };
  return false;
}

/** @param expect 模板本来带什么：有页眉就查页眉，有页脚就查页脚。 */
export function checkFurniture(
  report: ExportReport,
  templateChosen: boolean,
  expect: boolean | FurnitureExpectation = true
): string[] {
  if (!templateChosen) return [];
  const want: FurnitureExpectation =
    typeof expect === 'object'
      ? expect
      : expect
        ? { headers: true, footers: true }
        : { headers: false, footers: false };
  const wantsAny = want.headers || want.footers || !!want.background;
  const furniture = report.furniture;
  if (!furniture) {
    // 模板没有 .page sidecar：没有家具可注入，null 是正常结果，不是故障。
    return wantsAny ? ['导出报告里没有 pageFurniture 字段，无法确认页眉页脚是否注入'] : [];
  }
  if (furniture.applied !== true) {
    return wantsAny ? ['模板的页眉/页脚/背景没有注入到成品（pageFurniture.applied 非 true）'] : [];
  }

  const problems: string[] = [];
  if (want.headers && (furniture.headers?.length ?? 0) === 0) problems.push('成品没有页眉部件');
  if (want.footers && (furniture.footers?.length ?? 0) === 0) problems.push('成品没有页脚部件');
  if (want.background && furniture.background !== true) problems.push('成品没有应用模板背景');
  if ((want.headers || want.footers) && furniture.sectPr === false) problems.push('成品 sectPr 没有挂上页眉页脚引用，Word 里不会显示');
  return problems;
}

/** Default output path: alongside the Markdown file, with the same stem. */
export function defaultOutputPath(markdownPath: string): string {
  return markdownPath.replace(/\.(mdtxt|md)$/i, '') + '.docx';
}

/** Default import target: alongside the DOCX, with a Markdown extension. */
export function defaultImportOutputPath(sourceDocx: string): string {
  const withoutExt = /\.[^\\/]+$/.test(sourceDocx) ? sourceDocx.replace(/\.[^\\/]+$/, '') : sourceDocx;
  return `${withoutExt}.md`;
}

export interface DocxToMarkdownRequest {
  /** Optional review sidecar JSON output for Word comments. */
  reviews?: string;
  scriptsDir: string;
  sourceDocx: string;
  outputMarkdown: string;
  /** Absolute folder for extracted images (defaults in the script to assets/ beside output). */
  assetsDir?: string;
  /** Intermediate build folder (the extension passes a temp dir and removes it after). */
  buildDir?: string;
  /** Skip writing a sibling .style.json; template import goes through the template library. */
  noStyle?: boolean;
}

export function buildDocxToMarkdownArgs(request: DocxToMarkdownRequest): string[] {
  const args = [
    `${request.scriptsDir}/docx2md.mjs`,
    request.sourceDocx,
    request.outputMarkdown,
  ];
  if (request.assetsDir) args.push(`--assets=${request.assetsDir}`);
  if (request.buildDir) args.push(`--build=${request.buildDir}`);
  if (request.noStyle) args.push('--no-style');
  if (request.reviews) args.push(`--reviews=${request.reviews}`);
  return args;
}

/** Where imported DOCX images land (absolute); same rules as pasted images. */
export function assetsDirForImport(
  outputMarkdownPath: string,
  workspaceRoot: string | null,
  folderSetting = 'assets'
): string {
  const docDir = path.dirname(outputMarkdownPath);
  const folder = folderSetting || 'assets';
  if (folder.includes('${projectRoot}')) {
    const base = workspaceRoot ?? docDir;
    const rel = folder.replace(/\$\{projectRoot\}/g, '').replace(/^[\\/]+/, '');
    return path.join(base, rel);
  }
  if (path.isAbsolute(folder)) return folder;
  return path.join(docDir, folder);
}

/** 判断导入失败是否属于文档不可读/加密/受保护，便于宿主给出准确提示。 */
export function classifyImportFailure(stdout: string, stderr: string): {
  kind: 'encrypted' | 'protected' | 'unreadable' | 'other';
  reason: string;
} {
  const text = `${stdout || ''}\n${stderr || ''}`;
  if (/encrypted-package|EncryptedPackage|打开密码|用密码进行加密/.test(text)) {
    return { kind: 'encrypted', reason: extractFailureReason(text) };
  }
  if (/encrypted-irm|DRMEncryptedDataSpace|RMS \/ IRM|敏感度标签/.test(text)) {
    return { kind: 'encrypted', reason: extractFailureReason(text) };
  }
  if (/legacy-doc|Word 97-2003/.test(text)) {
    return { kind: 'unreadable', reason: extractFailureReason(text) };
  }
  if (/documentProtection|writeProtection|编辑保护|只读编辑保护/.test(text)) {
    return { kind: 'protected', reason: extractFailureReason(text) };
  }
  if (/无法读取 DOCX|无法从 DOCX 抽取|不是有效的 zip|未找到 EOCD|not-docx/.test(text)) {
    return { kind: 'unreadable', reason: extractFailureReason(text) };
  }
  return { kind: 'other', reason: '' };
}

function extractFailureReason(text: string): string {
  const line = text.split(/\r?\n/).map(line => line.trim()).find(line =>
    /无法读取 DOCX|无法从 DOCX 抽取|打开密码|RMS \/ IRM|Word 97-2003|不是有效的 zip|未找到 EOCD|documentProtection/.test(line)
  );
  return line || '';
}

/** Options offered after picking a DOCX: template library depends on project state. */
export type TemplateImportChoice =
  | { action: 'discard'; label: string; description: string }
  | { action: 'save'; scope: TemplateScope; label: string; description: string };

export function templateImportChoices(hasProjectLibrary: boolean): TemplateImportChoice[] {
  const choices: TemplateImportChoice[] = [];
  if (hasProjectLibrary) {
    choices.push({
      action: 'save',
      scope: 'project',
      label: '$(folder-library) 存到项目模板库（本地）',
      description: '只属于当前工作区，可随仓库提交',
    });
  }
  choices.push({
    action: 'save',
    scope: 'global',
    label: '$(globe) 存到全局模板库',
    description: hasProjectLibrary
      ? '所有项目共享'
      : '当前是单文件（未打开工作区），模板只能存到全局库',
  });
  choices.push({
    action: 'discard',
    label: '$(circle-slash) 丢弃模板，只导入 Markdown',
    description: '不抽取 Word 的样式、页眉、页脚与背景',
  });
  return choices;
}

export interface ListDocxOptions {
  /** 是否递归子目录。 */
  recursive: boolean;
  /** 绝对目录路径，遍历时跳过（例如目的地就在源目录里面）。 */
  excludeDir?: string | null;
}

/** 列出目录下指定扩展名的文件（相对源目录的 POSIX 路径，按名称排序）。 */
export function listFilesWithExtension(
  sourceDir: string,
  extension: string,
  options: ListDocxOptions
): string[] {
  const root = path.resolve(sourceDir);
  const exclude = options.excludeDir ? path.resolve(options.excludeDir) : null;
  const suffix = extension.startsWith('.') ? extension : `.${extension}`;
  // Windows 路径大小写不敏感：用户从对话框选出来的目的地路径大小写可能与遍历读到的
  // 目录项不一致，纯字符串比较会漏剪枝。
  const samePath = (a: string, b: string): boolean =>
    a === b || (process.platform === 'win32' && a.toLowerCase() === b.toLowerCase());
  const found: string[] = [];
  const walk = (dir: string, relDir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!options.recursive) continue;
        if (exclude && samePath(abs, exclude)) continue;
        walk(abs, relDir ? `${relDir}/${entry.name}` : entry.name);
      } else if (entry.isFile()) {
        if (/^~\$/i.test(entry.name)) continue;
        if (!entry.name.toLowerCase().endsWith(suffix.toLowerCase())) continue;
        found.push(relDir ? `${relDir}/${entry.name}` : entry.name);
      }
    }
  };
  walk(root, '');
  return found.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true }));
}

/** 列出目录下的 .docx 文件（相对源目录的 POSIX 路径，按名称排序）。 */
export function listDocxFiles(sourceDir: string, options: ListDocxOptions): string[] {
  return listFilesWithExtension(sourceDir, '.docx', options);
}

/** 批量导入时某份 .docx 的输出路径：保留相对目录结构，扩展名换 .md。 */
export function batchImportOutputPath(destinationDir: string, relativeDocxPath: string): string {
  const normalized = relativeDocxPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = normalized.split('/').filter(part => part.length > 0 && part !== '.');
  if (parts.length === 0 || parts.some(part => part === '..')) {
    throw new Error(`非法的相对路径：${relativeDocxPath}`);
  }
  const file = parts[parts.length - 1];
  const mdName = /\.[^./]+$/.test(file) ? file.replace(/\.[^./]+$/, '.md') : `${file}.md`;
  return path.join(destinationDir, ...parts.slice(0, -1), mdName);
}

/** 批量导入时每份文档的图片目录：在 imageFolder 规则下按文档再分一层。 */
export function batchAssetsDirForImport(
  outputMarkdownPath: string,
  relativeDocxPath: string,
  workspaceRoot: string | null,
  folderSetting = 'assets'
): string {
  const base = assetsDirForImport(outputMarkdownPath, workspaceRoot, folderSetting);
  const folder = folderSetting || 'assets';
  const relNoExt = relativeDocxPath.replace(/\\/g, '/').replace(/\.docx$/i, '');
  const parts = relNoExt.split('/').filter(part => part.length > 0 && part !== '.' && part !== '..');
  if (parts.length === 0) return base;
  const sharedRoot = folder.includes('${projectRoot}') || path.isAbsolute(folder);
  return path.join(base, ...(sharedRoot ? parts : [parts[parts.length - 1]]));
}
