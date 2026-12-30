/** Stateless view-targeted host commands (lint panel, reveals, diagnostics). */
import * as vscode from 'vscode';
import type { Diagnostics, HostToWebview } from '../shared/protocol';

interface ReadyView { ready: boolean }

export function openLintInViews<V extends ReadyView>(
  views: Iterable<V> | undefined,
  post: (view: V, message: HostToWebview) => void
): boolean {
  if (!views) return false;
  let delivered = false;
  for (const view of views) {
    if (!view.ready) continue;
    post(view, { type: 'lint.open' });
    delivered = true;
  }
  return delivered;
}

export function revealLineInViews<V extends ReadyView>(
  views: Iterable<V> | undefined,
  post: (view: V, message: HostToWebview) => void,
  line: number
): boolean {
  if (!views) return false;
  let delivered = false;
  for (const view of views) {
    if (!view.ready) continue;
    post(view, { type: 'reveal.line', line: line + 1, highlight: true });
    delivered = true;
  }
  return delivered;
}

export function revealHeadingInViews<V extends ReadyView>(
  views: Iterable<V> | undefined,
  post: (view: V, message: HostToWebview) => void,
  heading: { text: string; level: number; line: number }
): boolean {
  if (!views) return false;
  let delivered = false;
  for (const view of views) {
    if (!view.ready) continue;
    post(view, {
      type: 'reveal.heading',
      text: heading.text,
      level: heading.level,
      line: heading.line,
    });
    delivered = true;
  }
  return delivered;
}

interface DiagnosticView {
  ready: boolean;
  documentVersion: number;
  errors: string[];
  suppressed: number;
  rewrittenBlocks: number;
  echoSkips: number;
  panel: { webview: vscode.Webview };
}

export function diagnosticsFromViews<V extends DiagnosticView>(
  views: Iterable<V> | undefined,
  viewType: string
): Diagnostics | undefined {
  if (!views) return undefined;
  const view = [...views][0];
  if (!view) return undefined;
  return {
    viewType,
    ready: view.ready,
    documentVersion: view.documentVersion,
    htmlBytes: view.panel.webview.html.length,
    errors: view.errors.slice(),
    suppressed: view.suppressed,
    rewrittenBlocks: view.rewrittenBlocks,
    echoSkips: view.echoSkips,
  };
}

export function resourceBase(webview: vscode.Webview, document: vscode.TextDocument): string {
  const dir = vscode.Uri.joinPath(document.uri, '..');
  return `${webview.asWebviewUri(dir).toString(true)}/`;
}
