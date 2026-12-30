/** Commands for localizing remote images and jumping to asset references. */
import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { extractAssetRefs, removeAssetTarget, replaceAssetTarget, type AssetRef } from './assetIndex';
import { imageFolderPath, markdownRelativePath, saveImage } from './assets';
import { replaceDocumentText } from './documentEdit';
import { activeMarkdownDocument } from './activeDocument';

const REMOTE = /^https?:\/\//i;
type AssetArg = AssetRef | { ref?: AssetRef };

/** Tree inline/context actions pass the TreeItem; commands accept either it or a raw AssetRef. */
function assetRefOf(arg?: AssetArg): AssetRef | undefined {
  if (!arg) return undefined;
  return 'ref' in arg && arg.ref ? arg.ref : arg as AssetRef;
}

const MAX_BYTES = 20 * 1024 * 1024;
const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
};

function assetFolderFor(document: vscode.TextDocument): string {
  const folder = vscode.workspace.getConfiguration('mdman', document.uri).get<string>('imageFolder', 'assets') || 'assets';
  return imageFolderPath(document.uri, folder);
}

function uniqueOffsets(refs: AssetRef[]): AssetRef[] {
  const seen = new Set<string>();
  return refs.filter(ref => {
    const key = `${ref.destStart}:${ref.destEnd}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function findAssetRef(document: vscode.TextDocument, target?: AssetRef): AssetRef | undefined {
  if (!target) return undefined;
  return extractAssetRefs(document.getText(), path.dirname(document.uri.fsPath)).find(item =>
    item.target === target.target && item.line === target.line && item.destStart === target.destStart
  );
}

function remoteName(url: string, contentType: string): string {
  try {
    const base = path.basename(new URL(url).pathname);
    if (base && /\.[a-z0-9]{2,5}$/i.test(base)) return base;
  } catch {
    // Fall through to a generated name.
  }
  const ext = MIME_EXT[contentType.split(';')[0].trim().toLowerCase()] ?? 'png';
  return `remote-image.${ext}`;
}

async function download(url: string): Promise<{ bytes: Uint8Array; name: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const length = Number(response.headers.get('content-length') || '0');
    if (length > MAX_BYTES) throw new Error('图片超过 20MB 限制');
    const contentType = response.headers.get('content-type') || '';
    if (contentType && !contentType.toLowerCase().startsWith('image/')) {
      throw new Error(`返回内容不是图片（${contentType.split(';')[0]}）`);
    }
    const reader = response.body?.getReader();
    if (!reader) {
      const buffer = new Uint8Array(await response.arrayBuffer());
      if (buffer.byteLength > MAX_BYTES) throw new Error('图片超过 20MB 限制');
      return { bytes: buffer, name: remoteName(url, contentType) };
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) {
        await reader.cancel();
        throw new Error('图片超过 20MB 限制');
      }
      chunks.push(value);
    }
    const buffer = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      buffer.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { bytes: buffer, name: remoteName(url, contentType) };
  } finally {
    clearTimeout(timer);
  }
}

async function pickRemote(document: vscode.TextDocument): Promise<AssetRef | undefined> {
  const refs = extractAssetRefs(document.getText(), path.dirname(document.uri.fsPath)).filter(ref => ref.status === 'remote');
  if (refs.length === 0) {
    void vscode.window.showInformationMessage('MDMan: 当前文档没有远程图片。');
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    refs.map(ref => ({ label: ref.alt || ref.target, description: ref.target, ref })),
    { placeHolder: '选择要下载到本地的远程图片', ignoreFocusOut: true }
  );
  return picked?.ref;
}

export function registerAssetCommands(
  flush: (uri: vscode.Uri) => Promise<void>,
  revealLine: (uri: vscode.Uri, line: number) => boolean
): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand('mdman.asset.open', async (arg?: AssetArg) => {
      const document = activeMarkdownDocument();
      if (!document) return;
      const ref = assetRefOf(arg);
      if (ref && typeof ref.line === 'number') {
        if (revealLine(document.uri, ref.line)) return;
        const line = document.lineAt(Math.max(0, Math.min(document.lineCount - 1, ref.line)));
        const editor = await vscode.window.showTextDocument(document, {
          selection: new vscode.Selection(line.range.start, line.range.end),
          preview: false,
        });
        editor.revealRange(line.range, vscode.TextEditorRevealType.InCenter);
      }
    }),
    vscode.commands.registerCommand('mdman.asset.localizeRemote', async (arg?: AssetArg) => {
      const document = activeMarkdownDocument();
      if (!document) {
        void vscode.window.showWarningMessage('MDMan: 当前没有活动的 Markdown 文档。');
        return;
      }
      await flush(document.uri);
      const argRef = assetRefOf(arg);
      const ref = argRef && typeof argRef.target === 'string' && REMOTE.test(argRef.target) ? argRef : await pickRemote(document);
      if (!ref) return;
      const dir = path.dirname(document.uri.fsPath);
      const current = findAssetRef(document, ref);
      if (!current) {
        void vscode.window.showWarningMessage('MDMan: 找不到这条远程图片引用，文档可能已变化。');
        return;
      }
      try {
        const { bytes, name } = await download(current.target);
        const saved = await saveImage(document.uri, bytes, name, assetFolderFor(document));
        const all = uniqueOffsets(extractAssetRefs(document.getText(), dir).filter(item => item.target === current.target));
        let next = document.getText();
        for (const item of all.sort((a, b) => b.destStart - a.destStart)) {
          next = replaceAssetTarget(next, item, saved.path);
        }
        await replaceDocumentText(document, next);
        void vscode.window.showInformationMessage(`MDMan: 已下载远程图片到 ${saved.path}`);
      } catch (error) {
        void vscode.window.showErrorMessage(
          `MDMan: 下载远程图片失败 — ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }),
    vscode.commands.registerCommand('mdman.asset.relink', async (arg?: AssetArg) => {
      const document = activeMarkdownDocument();
      if (!document) return;
      await flush(document.uri);
      const current = findAssetRef(document, assetRefOf(arg));
      if (!current) {
        void vscode.window.showWarningMessage('MDMan: 找不到这条资源引用，文档可能已变化。');
        return;
      }
      const picked = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        openLabel: '选择要重新链接的文件',
        filters: current.kind === 'image'
          ? { '图片': ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'] }
          : undefined,
      });
      if (!picked || picked.length === 0) return;
      try {
        const bytes = await vscode.workspace.fs.readFile(picked[0]);
        const saved = await saveImage(document.uri, bytes, path.basename(picked[0].fsPath), assetFolderFor(document));
        const next = replaceAssetTarget(document.getText(), current, saved.path);
        await replaceDocumentText(document, next);
        void vscode.window.showInformationMessage(`MDMan: 已重新链接到 ${saved.path}`);
      } catch (error) {
        void vscode.window.showErrorMessage(`MDMan: 重新链接失败 — ${error instanceof Error ? error.message : String(error)}`);
      }
    }),
    vscode.commands.registerCommand('mdman.asset.rename', async (arg?: AssetArg) => {
      const document = activeMarkdownDocument();
      if (!document) return;
      await flush(document.uri);
      const dir = path.dirname(document.uri.fsPath);
      let current = assetRefOf(arg);
      if (!current) {
        const local = extractAssetRefs(document.getText(), dir).filter(ref => ref.status === 'local');
        if (local.length === 0) {
          void vscode.window.showInformationMessage('MDMan: 当前文档没有本地资源可重命名。');
          return;
        }
        const picked = await vscode.window.showQuickPick(
          local.map(ref => ({ label: ref.alt || path.basename(ref.resolved ?? ref.target), description: ref.target, ref })),
          { placeHolder: '选择要重命名的资源', ignoreFocusOut: true }
        );
        current = picked?.ref;
      }
      if (!current || current.status !== 'local' || !current.resolved) {
        void vscode.window.showWarningMessage('MDMan: 只能重命名存在的本地资源。');
        return;
      }
      const oldPath = current.resolved;
      const nextName = await vscode.window.showInputBox({
        prompt: '新文件名（只改同一目录内的文件名）',
        value: path.basename(oldPath),
        validateInput: value => value.trim() && !/[\\/]/.test(value.trim()) ? undefined : '请输入不含路径分隔符的文件名',
        ignoreFocusOut: true,
      });
      if (!nextName?.trim() || nextName.trim() === path.basename(oldPath)) return;
      const nextPath = path.join(path.dirname(oldPath), nextName.trim());
      if (fs.existsSync(nextPath)) {
        void vscode.window.showWarningMessage(`MDMan: 目标已存在：${nextName.trim()}`);
        return;
      }
      try {
        await vscode.workspace.fs.rename(vscode.Uri.file(oldPath), vscode.Uri.file(nextPath), { overwrite: false });
        const nextRef = markdownRelativePath(nextPath, document.uri.fsPath);
        const all = uniqueOffsets(extractAssetRefs(document.getText(), dir).filter(item =>
          item.resolved === oldPath || item.target === current!.target
        ));
        let next = document.getText();
        for (const item of all.sort((a, b) => b.destStart - a.destStart)) next = replaceAssetTarget(next, item, nextRef);
        const ok = await replaceDocumentText(document, next);
        if (!ok) {
          await vscode.workspace.fs.rename(vscode.Uri.file(nextPath), vscode.Uri.file(oldPath), { overwrite: false });
          throw new Error('更新文档引用失败，已恢复文件名');
        }
        void vscode.window.showInformationMessage(`MDMan: 已重命名资源为 ${nextName.trim()}`);
      } catch (error) {
        void vscode.window.showErrorMessage(`MDMan: 重命名资源失败 — ${error instanceof Error ? error.message : String(error)}`);
      }
    }),
    vscode.commands.registerCommand('mdman.asset.deleteUnused', async () => {
      const document = activeMarkdownDocument();
      if (!document) return;
      const folder = assetFolderFor(document);
      if (!fs.existsSync(folder)) {
        void vscode.window.showInformationMessage('MDMan: 资源目录不存在或为空。');
        return;
      }
      const files: string[] = [];
      const walk = (dir: string): void => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else files.push(full);
        }
      };
      walk(folder);
      if (files.length === 0) {
        void vscode.window.showInformationMessage('MDMan: 资源目录为空。');
        return;
      }
      const referenced = new Set<string>();
      const workspace = vscode.workspace.getWorkspaceFolder(document.uri);
      const docs = workspace
        ? await vscode.workspace.findFiles('**/*.{md,mdtxt,markdown,mdown,mkd,mdx,rmd}')
        : [];
      if (docs.length === 0) docs.push(document.uri);
      for (let start = 0; start < docs.length; start += 16) {
        await Promise.all(docs.slice(start, start + 16).map(async uri => {
          try {
            const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
            for (const ref of extractAssetRefs(text, path.dirname(uri.fsPath))) {
              if (ref.resolved) referenced.add(path.normalize(ref.resolved));
            }
          } catch {
            // Ignore unreadable files; deleting is still limited to the asset folder.
          }
        }));
      }
      const unused = files.filter(file => !referenced.has(path.normalize(file)));
      if (unused.length === 0) {
        void vscode.window.showInformationMessage('MDMan: 资源目录没有未引用文件。');
        return;
      }
      const picked = await vscode.window.showQuickPick(
        unused.map(file => ({ label: path.relative(folder, file), file, picked: true })),
        { canPickMany: true, placeHolder: `选择要删除的未引用资源（共 ${unused.length} 个）`, ignoreFocusOut: true }
      );
      if (!picked || picked.length === 0) return;
      const answer = await vscode.window.showWarningMessage(
        `MDMan: 删除 ${picked.length} 个未引用资源？此操作不可撤销。`,
        { modal: true },
        '删除'
      );
      if (answer !== '删除') return;
      for (const item of picked) {
        try { fs.rmSync(item.file, { force: true }); } catch { /* keep going */ }
      }
      void vscode.window.showInformationMessage(`MDMan: 已删除 ${picked.length} 个未引用资源。`);
    }),
    vscode.commands.registerCommand('mdman.asset.removeRef', async (arg?: AssetArg) => {
      const document = activeMarkdownDocument();
      if (!document) return;
      await flush(document.uri);
      const current = findAssetRef(document, assetRefOf(arg));
      if (!current) {
        void vscode.window.showWarningMessage('MDMan: 找不到这条资源引用，文档可能已变化。');
        return;
      }
      const answer = await vscode.window.showWarningMessage(
        `MDMan: 移除缺失资源引用「${current.target}」？（保留显示文字）`,
        { modal: true },
        '移除'
      );
      if (answer !== '移除') return;
      const next = removeAssetTarget(document.getText(), current);
      await replaceDocumentText(document, next);
    }),
  ];
}
