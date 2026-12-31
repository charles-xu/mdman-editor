/** Pure helpers for PDF -> Markdown import. */
import {
  batchAssetsDirForImport,
  batchImportOutputPath,
  defaultImportOutputPath,
  listFilesWithExtension,
  type ListDocxOptions,
} from './docxCore';

export interface PdfToMarkdownRequest {
  scriptsDir: string;
  sourcePdf: string;
  outputMarkdown: string;
  assetsDir?: string;
  title?: string;
}

export function buildPdfToMarkdownArgs(request: PdfToMarkdownRequest): string[] {
  const args = [
    `${request.scriptsDir}/pdf2md.mjs`,
    request.sourcePdf,
    request.outputMarkdown,
  ];
  if (request.assetsDir) args.push(`--assets=${request.assetsDir}`);
  if (request.title) args.push(`--title=${request.title}`);
  return args;
}

export function defaultPdfImportOutputPath(sourcePdf: string): string {
  return defaultImportOutputPath(sourcePdf);
}

export function listPdfFiles(sourceDir: string, options: ListDocxOptions): string[] {
  return listFilesWithExtension(sourceDir, '.pdf', options);
}

export function batchPdfImportOutputPath(destinationDir: string, relativePdfPath: string): string {
  return batchImportOutputPath(destinationDir, relativePdfPath);
}

export function batchPdfAssetsDirForImport(
  outputMarkdownPath: string,
  relativePdfPath: string,
  workspaceRoot: string | null,
  folderSetting = 'assets'
): string {
  const withoutExt = relativePdfPath.replace(/\.[^./\\]+$/, '');
  return batchAssetsDirForImport(outputMarkdownPath, `${withoutExt}.docx`, workspaceRoot, folderSetting);
}

export type PdfImportFailureKind = 'encrypted' | 'protected' | 'scanned' | 'unreadable' | 'empty' | 'other';

export interface PdfImportFailure {
  kind: PdfImportFailureKind;
  reason: string;
}

function failureReason(text: string, pattern: RegExp): string {
  const line = text
    .split(/\r?\n/)
    .map(item => item.trim())
    .find(item => pattern.test(item));
  return line || '';
}

export function classifyPdfImportFailure(
  stdout: string,
  stderr: string,
  exitCode?: number
): PdfImportFailure {
  const text = `${stdout || ''}\n${stderr || ''}`;
  if (/PDF_ENCRYPTED|PasswordException|打开密码|受密码保护|已加密/.test(text)) {
    return { kind: 'encrypted', reason: failureReason(text, /PDF_ENCRYPTED|PasswordException|打开密码|受密码保护|已加密/) };
  }
  if (/PDF_PROTECTED|权限保护|权限限制|E-SafeNet|透明加密|白名单/.test(text)) {
    return { kind: 'protected', reason: failureReason(text, /PDF_PROTECTED|权限保护|权限限制|E-SafeNet|透明加密|白名单/) };
  }
  if (/PDF_SCANNED|扫描|影印|OCR/.test(text)) {
    return { kind: 'scanned', reason: failureReason(text, /PDF_SCANNED|扫描|影印|OCR/) };
  }
  if (/PDF_EMPTY|没有可导入/.test(text)) {
    return { kind: 'empty', reason: failureReason(text, /PDF_EMPTY|没有可导入/) };
  }
  if (/PDF_UNREADABLE|InvalidPDF|无法读取 PDF|损坏|不是有效的 PDF/.test(text)) {
    return { kind: 'unreadable', reason: failureReason(text, /PDF_UNREADABLE|InvalidPDF|无法读取 PDF|损坏|不是有效的 PDF/) };
  }
  if (exitCode === 3) return { kind: 'encrypted', reason: '' };
  if (exitCode === 4) return { kind: 'scanned', reason: '' };
  if (exitCode === 5) return { kind: 'unreadable', reason: '' };
  if (exitCode === 6) return { kind: 'empty', reason: '' };
  return { kind: 'other', reason: '' };
}

export function parsePdfImportReport(stdout: string): { warnings: string[] } {
  const trimmed = String(stdout || '').trim();
  const start = trimmed.lastIndexOf('\n{');
  const candidate = start >= 0 ? trimmed.slice(start + 1) : trimmed;
  try {
    const report = JSON.parse(candidate) as { warnings?: unknown };
    return {
      warnings: Array.isArray(report.warnings)
        ? report.warnings.filter((item): item is string => typeof item === 'string')
        : [],
    };
  } catch {
    return { warnings: [] };
  }
}
