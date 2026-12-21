/**
 * DOCX export core: script discovery, template registry, argument construction.
 *
 * Deliberately free of the `vscode` import so `node --test` can pin the
 * argument shapes and the path-validation rules. The vscode layer only collects
 * user choices and calls these. `node:path` is a runtime dependency here (pure
 * string joins would mix / and \ on Windows), which the fake-fs tests accept.
 *
 * Where the docx scripts live: the extension ships the full pipeline inside
 * `resources/docx-pipeline/` (see resources/docx-pipeline/README),
 * so export works out-of-the-box and needs no external install. A user-configured
 * `mdman.docx.skillPath` overrides that (escape hatch for a custom checkout).
 * The old `.pi/agent` skill locations are kept as last-resort fallbacks so an
 * existing workspace keeps working even after the extension update.
 */

import * as fs from 'node:fs';
import type { TemplateScope } from './templateLocations';

export interface SkillLocation {
  scriptsDir: string;
  skillDir: string;
}

export interface FsProbe {
  existsSync: (p: string) => boolean;
  isDirectory?: (p: string) => boolean;
}

/**
 * Candidate locations, in priority order.
 *
 * The docx pipeline now ships INSIDE the extension (`resources/docx-pipeline`,
 * this reflects `__dirname`/`extensionUri` at runtime). That is the default and
 * needs no external install. A configured path always wins - it is the escape
 * hatch for a custom checkout. The old `.pi/agent` skill paths remain as last-
 * resort fallbacks for anyone still running an older install.
 */
export function skillCandidates(
  configured: string,
  home: string,
  extensionUriFsPath?: string
): string[] {
  const out: string[] = [];
  const push = (p: string | undefined): void => {
    if (p && !out.includes(p)) out.push(p);
  };
  push(configured || undefined);
  push(process.env.MDMAN_DOCX_SKILL || undefined);
  // In-package pipeline: `resources/docx-pipeline` ships inside the VSIX.
  // 固定用正斜杠拼：docxCore.test 按正斜杠字面量断言候选路径，且 Node 在
  // Windows 上对正斜杠路径的 existsSync/spawn 完全兼容——保持一致最稳。
  if (extensionUriFsPath) push(`${extensionUriFsPath}/resources/docx-pipeline`);
  push(`${home}/.pi/agent/packages/pi-docx-markdown/skills/docx-markdown`);
  push(`${home}/.pi/agent/skills/docx-markdown`);
  return out;
}

export function findSkillScripts(
  configured: string,
  home: string,
  fs: FsProbe,
  extensionUriFsPath?: string
): SkillLocation | null {
  for (const candidate of skillCandidates(configured, home, extensionUriFsPath)) {
    const scriptsDir = /scripts$/.test(candidate)
      ? candidate
      : `${candidate}/scripts`;
    const probe = `${scriptsDir}/md2docx.mjs`;
    if (fs.existsSync(probe)) {
      return { scriptsDir, skillDir: pathDirname(scriptsDir) };
    }
  }
  return null;
}

function pathDirname(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '');
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return index > 0 ? trimmed.slice(0, index) : trimmed;
}

/**
 * Template names become file names, so they must not smuggle a path.
 * Returns null when the name is acceptable, otherwise the reason.
 */
export function validateTemplateName(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) return '名称不能为空';
  if (trimmed === '.' || trimmed === '..') return '名称不能是 . 或 ..';
  if (/[\\/]/.test(trimmed)) return '名称不能包含路径分隔符';
  if (/[:*?"<>|]/.test(trimmed)) return '名称不能包含 : * ? " < > |';
  if (trimmed.length > 60) return '名称过长（上限 60 字符）';
  return null;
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

/**
 * A template is `<name>.style.json` plus an optional `<name>.page/` sidecar.
 * The sidecar is what carries 页眉/页脚/背景水印 - a profile without it exports
 * with correct fonts but no furniture, so the listing must say so explicitly.
 */
export function listTemplates(
  folder: string,
  fs: FsProbe & { readdir: (p: string) => string[]; stat: (p: string) => { mtimeMs: number } },
  scope: TemplateScope = 'project'
): TemplateInfo[] {
  if (!fs.existsSync(folder)) return [];
  const entries = fs.readdir(folder);
  const templates: TemplateInfo[] = [];

  for (const entry of entries) {
    if (!entry.endsWith('.style.json')) continue;
    const name = entry.slice(0, -'.style.json'.length);
    if (validateTemplateName(name)) continue;
    const profilePath = `${folder}/${entry}`;
    const pageDir = `${folder}/${name}.page`;
    const hasPage = fs.existsSync(pageDir);
    // 目录存在 ≠ 有家具：早期版本给「无页眉页脚」的源文档也造了空壳 `.page/`
    // （只写了个 theme1.xml），按目录存在判 hasFurniture 会让这类模板导出时被
    // checkFurniture 判成「页眉页脚没注入」。所以要看目录里真的有 header/footer 部件。
    let hasParts = false;
    if (hasPage) {
      try {
        hasParts = fs.readdir(pageDir).some(f => /^(header|footer)\d*\.xml$/i.test(f));
      } catch {
        hasParts = false;
      }
    }
    templates.push({
      name,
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
}

export function buildExtractStyleArgs(request: ExtractStyleRequest): string[] {
  return [
    `${request.scriptsDir}/extract-style.mjs`,
    request.sourceDocx,
    '-o',
    request.profileOut,
  ];
}

export interface ExportOptions {
  scriptsDir: string;
  markdownPath: string;
  outputDocx: string;
  /** Style profile path, or null to use the skill's default template. */
  profilePath: string | null;
  toc: boolean;
  /** 目录层级；`0` / undefined = 没设过 → 不传，让模板档案的 `toc.depth` 说话。 */
  tocDepth?: number;
  /**
   * 页面尺寸；`undefined` 或空串 = 用户没显式设过 → **不传 `--page`，让模板说话**。
   * 传了就会连页边距一起用脚本默认值重写，抹掉模板档案里的页面设置。
   */
  page?: 'a4' | 'letter' | '';
  margins?: string;
  /** 正文字体与字号覆盖（空 / 0 = 不覆盖）；越过模板档案，只改导出的成品。 */
  bodyFontEastAsia?: string;
  bodyFontLatin?: string;
  headingFontEastAsia?: string;
  bodySizeHalfPt?: number;
}

/**
 * `--style` makes md2docx rebuild a reference.docx from the profile; `--json`
 * gives us a machine-readable report instead of prose to parse.
 */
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
    // 曾经这里 `get('tocDepth', 3)` + truthy 判断，默认值 3 恒真 → 档案的
    // toc.depth 永远被盖掉 —— 与「设置 > 模板 > 出厂」正好相反。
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
  return args;
}

/**
 * md2docx echoes the pandoc command line before the JSON report, and that line
 * can contain braces.
 *
 * It may also print TWO objects: a preflight report (`selfCheck: "OK"`, emitted
 * when a style profile is being patched) followed by the final report. Slicing
 * from the first `{` to the last `}` would merge both plus the command echo and
 * fail `JSON.parse`. So walk every line-start `{`, close it with brace counting
 * (honouring strings), and take the LAST segment that parses and carries `out`.
 */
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

/**
 * The counts in the report are the real acceptance check: the skill documents
 * that markdown and docx heading/table/image counts should agree. A silent loss
 * shows up here before the user opens Word.
 *
 * Note `docx.headings` is a MAP of level to count (`{H2: 3}`); the scalar is
 * `docx.headingTotal`. Reading `docx.headings` as a number silently skips the
 * whole comparison, which is worse than failing.
 */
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

  // mermaid: the skill aborts on a mismatch, but a partial failure must still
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

/**
 * A template was chosen for its furniture. If the export did not carry it over,
 * the document is silently wrong - Word will show no header, no footer, no page
 * background - so this is a failure, not a note.
 *
 * 但「模板本来就没有页眉页脚」不是失败：用户可以从任意 docx 建模板，包括一份
 * 只有样式的干净文档（扩展在建模板时就知道这点，会提示「未检出页眉页脚（源 Word
 * 里可能就没有）」并把它当合法模板收下）。报告里 `pageFurniture: null` 同时出现在
 * 两种情况下 ——「模板有家具却没注入」和「模板压根没家具」—— 区分它们只能看
 * 模板自己的 sidecar 目录在不在。`expectFurniture` 就是这件事的答案。
 */
export interface FurnitureExpectation {
  headers: boolean;
  footers: boolean;
  /** 是否应该把档案里的背景（<w:background>）注进成品。 */
  background?: boolean;
}

/**
 * 选中的模板**本来带什么**，供 checkFurniture 按带的东西逐个核对。
 *
 * 以档案的 pageFurniture 为准（md2docx 就是按它决定注不注）：
 *   - 有 header 部件 → 要求成品有页眉；有 footer 部件 → 要求页脚；只有其中一个的模板
 *     （很常见：只有页码页脚）不再因为「缺另一个」被判失败；
 *   - 只有背景（<w:background>）→ 要求背景确实应用；
 *   - 什么都没有 → false：报告里 pageFurniture 为 null 是正常结果。
 * 档案读不出来但清单说有 sidecar 时，退回严格口径（宁可报，不可默默放过）。
 */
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

/**
 * @param expect - 模板**本来**带什么：有页眉就要查到页眉，有页脚就要查到页脚。
 *   `true` = 老的严格口径（两者都要），`false` = 没选模板/模板无装饰。
 *   只带页眉（或只带页脚、只有背景）的模板不该因为「缺另一半」被判失败。
 */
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
