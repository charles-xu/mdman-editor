/** Document-level host actions: image paste persistence, link opening and anchors. */
import * as vscode from 'vscode';
import type { HostToWebview } from '../shared/protocol';
import { defaultImageName, saveImage } from './assets';
import { openWithOs } from './openExternal';
import { findHeadingByFragment } from './anchors';

export interface ImagePasteContext<V> {
  document: vscode.TextDocument;
  view: V;
  post: (view: V, message: HostToWebview) => void;
  options: () => { imageFolder: string };
  webview: vscode.Webview;
}

export async function handleImagePaste<V>(ctx: ImagePasteContext<V>, requestId: string, name: string, dataBase64: string): Promise<void> {
  try {
    // 32 MB of base64 (~24 MB image) is far above any real screenshot.
    const MAX_BASE64 = 32 * 1024 * 1024;
    if (typeof dataBase64 !== 'string' || dataBase64.length > MAX_BASE64) {
      throw new Error('图片过大或数据无效');
    }
    const bytes = Uint8Array.from(Buffer.from(dataBase64, 'base64'));
    const saved = await saveImage(
      ctx.document.uri,
      bytes,
      name || defaultImageName('image/png'),
      ctx.options().imageFolder
    );
    ctx.post(ctx.view, {
      type: 'image.saved',
      requestId,
      path: saved.path,
      previewUri: ctx.webview.asWebviewUri(saved.uri).toString(true),
    });
  } catch (error) {
    ctx.post(ctx.view, {
      type: 'image.saved',
      requestId,
      path: null,
      previewUri: null,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export interface LinkOpenContext {
  document: vscode.TextDocument;
  hasLiveView(uri: vscode.Uri): boolean;
  ensureLiveView(uri: vscode.Uri): Promise<boolean>;
  revealHeading(uri: vscode.Uri, heading: { text: string; level: number; line: number }): boolean;
}

export function revealAnchor(ctx: LinkOpenContext, document: vscode.TextDocument, fragment: string): boolean {
  const heading = findHeadingByFragment(document.getText(), fragment);
  if (!heading) {
    void vscode.window.showWarningMessage(`MDMan: 找不到锚点 #${fragment}`);
    return false;
  }
  return ctx.revealHeading(document.uri, heading);
}

export async function openLink(ctx: LinkOpenContext, href: string): Promise<void> {
  const document = ctx.document;
  if (/^(https?|mailto):/i.test(href)) {
    await vscode.env.openExternal(vscode.Uri.parse(href));
    return;
  }
  // Unknown URL schemes are not opened: handing them to the OS can execute code.
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^file:/i.test(href)) {
    void vscode.window.showWarningMessage(
      `MDMan: 不打开该协议链接（${href.slice(0, 40)}${href.length > 40 ? '…' : ''}）`
    );
    return;
  }
  const hash = href.indexOf('#');
  const fragment = hash >= 0 ? href.slice(hash + 1) : '';
  const pathPart = (hash >= 0 ? href.slice(0, hash) : href).split('?')[0];
  if (!pathPart && fragment) {
    revealAnchor(ctx, document, fragment);
    return;
  }
  const target = vscode.Uri.joinPath(document.uri, '..', pathPart);
  if (/^file:/i.test(href)) {
    await openWithOs(target.fsPath);
    return;
  }
  if (fragment && /\.(?:md|mdtxt|markdown)$/i.test(target.fsPath)) {
    try {
      const targetDocument = await vscode.workspace.openTextDocument(target);
      if (!ctx.hasLiveView(target)) {
        await vscode.commands.executeCommand('vscode.openWith', target, 'mdman.editor');
      }
      await ctx.ensureLiveView(target);
      revealAnchor(ctx, targetDocument, fragment);
    } catch {
      void vscode.window.showWarningMessage(`MDMan: cannot open ${href}`);
    }
    return;
  }
  try {
    await vscode.commands.executeCommand('vscode.open', target);
  } catch {
    void vscode.window.showWarningMessage(`MDMan: cannot open ${href}`);
  }
}
