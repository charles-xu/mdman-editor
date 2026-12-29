/**
 * HTML / EPUB export: pure argument shaping and report parsing.
 *
 * Kept free of `vscode` so `node --test` can pin the exact CLI arguments and
 * failure messages, the same way `docxCore.ts` does for Word export.
 */
export type WebExportFormat = 'html' | 'epub';
export type PdfPageSize = 'a4' | 'letter';
export type PdfMargins = 'normal' | 'narrow' | 'none';

export const WEB_EXPORT_LABELS: Record<WebExportFormat, string> = {
  html: 'HTML',
  epub: 'EPUB',
};

/** Default output path: alongside the Markdown file, same stem. */
export function defaultWebOutputPath(markdownPath: string, format: WebExportFormat): string {
  return markdownPath.replace(/\.(mdtxt|md)$/i, '') + `.${format}`;
}

export function defaultPdfOutputPath(markdownPath: string): string {
  return markdownPath.replace(/\.(mdtxt|md)$/i, '') + '.pdf';
}

export interface PdfExportArgsOptions {
  scriptsDir: string;
  markdownPath: string;
  outputPath: string;
  pageSize?: PdfPageSize;
  margins?: PdfMargins;
  pageNumbers?: boolean;
}

export function buildPdfExportArgs(options: PdfExportArgsOptions): string[] {
  const args = [
    `${options.scriptsDir}/md2pdf.mjs`,
    options.markdownPath,
    '-o',
    options.outputPath,
    `--page-size=${options.pageSize ?? 'a4'}`,
    `--margins=${options.margins ?? 'normal'}`,
    '--json',
  ];
  if (options.pageNumbers === false) args.push('--no-page-numbers');
  return args;
}

export interface WebExportArgsOptions {
  scriptsDir: string;
  markdownPath: string;
  outputPath: string;
}

export function buildWebExportArgs(format: WebExportFormat, options: WebExportArgsOptions): string[] {
  const script = format === 'html' ? 'md2html.mjs' : 'md2epub.mjs';
  const args = [`${options.scriptsDir}/${script}`, options.markdownPath, '-o', options.outputPath, '--json'];
  return args;
}

export interface WebExportSourceCounts {
  headings: number;
  tables: number;
  mermaid: number;
  plantuml: number;
  pageBreaks: number;
}

export interface WebExportOutputStats {
  headings: number;
  tables: number;
  images: number;
  bytes: number;
  xhtml?: number;
  entries?: number;
}

export interface WebExportReport {
  ok: boolean;
  format: WebExportFormat | 'pdf';
  out: string;
  title: string;
  source: WebExportSourceCounts;
  output: WebExportOutputStats;
  warnings: string[];
  error?: string;
}

function emptyReport(format: WebExportFormat | 'pdf', out: string): WebExportReport {
  return {
    ok: false,
    format,
    out,
    title: '',
    source: { headings: 0, tables: 0, mermaid: 0, plantuml: 0, pageBreaks: 0 },
    output: { headings: 0, tables: 0, images: 0, bytes: 0 },
    warnings: [],
  };
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function parseWebExportReport(
  stdout: string,
  stderr: string,
  exitCode: number,
  outputPath: string,
  format: WebExportFormat | 'pdf'
): WebExportReport {
  const base = emptyReport(format, outputPath);
  if (exitCode !== 0) {
    const detail = (stderr || stdout || '').trim();
    return { ...base, error: detail || `导出脚本退出码 ${exitCode}` };
  }
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start < 0 || end < start) {
    return { ...base, error: '导出脚本没有输出 JSON 报告' };
  }
  try {
    const parsed = JSON.parse(stdout.slice(start, end + 1)) as Record<string, unknown>;
    const source = (parsed.source ?? {}) as Record<string, unknown>;
    const output = (parsed.output ?? {}) as Record<string, unknown>;
    const warnings = Array.isArray(parsed.warnings) ? parsed.warnings.map(String) : [];
    if (parsed.ok !== true) {
      return { ...base, warnings, error: warnings.join('；') || '导出脚本报告失败' };
    }
    return {
      ok: true,
      format,
      out: typeof parsed.out === 'string' && parsed.out ? parsed.out : outputPath,
      title: typeof parsed.title === 'string' ? parsed.title : '',
      source: {
        headings: num(source.headings),
        tables: num(source.tables),
        mermaid: num(source.mermaid),
        plantuml: num(source.plantuml),
        pageBreaks: num(source.pageBreaks),
      },
      output: {
        headings: num(output.headings),
        tables: num(output.tables),
        images: num(output.images),
        bytes: num(output.bytes),
        xhtml: typeof output.xhtml === 'number' ? output.xhtml : undefined,
        entries: typeof output.entries === 'number' ? output.entries : undefined,
      },
      warnings,
    };
  } catch (error) {
    return { ...base, error: `解析导出报告失败：${error instanceof Error ? error.message : String(error)}` };
  }
}
