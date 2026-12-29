/** Image pipeline: pasted/dropped bytes -> file on disk -> Markdown-ready path. */
import * as vscode from 'vscode';
import * as path from 'path';
import { pathToFileURL } from 'node:url';
import { extensionFor, hasImageExtension, sanitizeName } from './imageNames';

export { extensionFor, sanitizeName, hasImageExtension } from './imageNames';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function defaultImageName(mime: string): string {
  const d = new Date();
  return `image-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(
    d.getMinutes()
  )}${pad(d.getSeconds())}.${extensionFor(mime)}`;
}

/** Resolve the configured image folder to an absolute path. */
export function imageFolderPath(documentUri: vscode.Uri, folder: string): string {
  const docDir = path.dirname(documentUri.fsPath);
  if (folder.includes('${projectRoot}')) {
    const root = vscode.workspace.getWorkspaceFolder(documentUri);
    const base = root ? root.uri.fsPath : docDir;
    const rel = folder.replace(/\$\{projectRoot\}/g, '').replace(/^[\\/]+/, '');
    return path.join(base, rel);
  }
  if (path.isAbsolute(folder)) return folder;
  return path.join(docDir, folder || 'assets');
}

/** Percent-encode each path segment so spaces and CJK survive in Markdown links. */
export function markdownRelativePath(targetPath: string, documentPath: string): string {
  const rel = path.relative(path.dirname(documentPath), targetPath).split(path.sep).join('/');
  if (rel.startsWith('..') || path.isAbsolute(rel)) return pathToFileURL(targetPath).href;
  return rel.split('/').map(encodeURIComponent).join('/');
}

async function uniqueUri(dir: vscode.Uri, name: string): Promise<vscode.Uri> {
  const ext = path.extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let i = 0; i < 100; i += 1) {
    const candidate = vscode.Uri.joinPath(dir, i === 0 ? name : `${stem}-${i}${ext}`);
    try {
      await vscode.workspace.fs.stat(candidate);
    } catch {
      return candidate;
    }
  }
  return vscode.Uri.joinPath(dir, `${stem}-${Date.now()}${ext}`);
}

export interface SavedImage {
  /** Ready to drop into `![]()`. */
  path: string;
  uri: vscode.Uri;
}

export async function saveImage(
  documentUri: vscode.Uri,
  bytes: Uint8Array,
  name: string,
  folderSetting: string
): Promise<SavedImage> {
  const safe = sanitizeName(name);
  // The renderer supplies the name, so it must not be able to make the host
  // write `.sh`, `.html`, `.cmd` … anywhere. Force an image extension.
  const fileName = hasImageExtension(safe) ? safe : `${safe}.png`;
  const dir = vscode.Uri.file(imageFolderPath(documentUri, folderSetting));
  await vscode.workspace.fs.createDirectory(dir);
  const uri = await uniqueUri(dir, fileName);
  await vscode.workspace.fs.writeFile(uri, bytes);
  return { uri, path: markdownRelativePath(uri.fsPath, documentUri.fsPath) };
}
