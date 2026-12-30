/** Host document-change routing: echo detection, external sync and close-prompt reverts. */
import * as vscode from 'vscode';
import { sameText } from './providerHelpers';
import type { EditorOptions } from '../shared/protocol';

export interface ChangeView {
  ready: boolean;
  generation: string;
  lastProposed?: string;
  echoSkips: number;
}

export interface DocumentChangeContext<V extends ChangeView> {
  getViews(key: string): Set<V> | undefined;
  hasRecentPaneClose(key: string): boolean;
  shouldRestoreAfterRevert(document: vscode.TextDocument, key: string): boolean;
  restoreRevertedBuffer(document: vscode.TextDocument): Promise<boolean>;
  getApplied(key: string): string | undefined;
  getAppliedSource(key: string): string | undefined;
  setLastGoodText(key: string, text: string): void;
  deleteApplied(key: string): void;
  pushSync(view: V, text: string, version: number, source: 'external' | 'replay'): void;
}

export async function handleContentChange<V extends ChangeView>(
  ctx: DocumentChangeContext<V>,
  event: vscode.TextDocumentChangeEvent,
  views: Set<V>
): Promise<void> {
  const key = event.document.uri.toString();
  if (!event.document.isDirty && ctx.shouldRestoreAfterRevert(event.document, key)) {
    const handled = await ctx.restoreRevertedBuffer(event.document);
    if (handled) return;
  }
  const text = event.document.getText();
  const applied = ctx.getApplied(key);
  const echo = applied !== undefined && applied === text;
  ctx.setLastGoodText(key, text);
  if (echo) {
    const source = ctx.getAppliedSource(key);
    for (const view of views) {
      if (view.ready && view.generation !== source && !sameText(view.lastProposed, text)) {
        ctx.pushSync(view, text, event.document.version, 'external');
      } else if (sameText(view.lastProposed, text)) {
        view.echoSkips += 1;
      }
    }
    return;
  }
  ctx.deleteApplied(key);
  for (const view of views) {
    if (!view.ready) continue;
    if (view.lastProposed !== undefined && sameText(view.lastProposed, text)) {
      view.echoSkips += 1;
      continue;
    }
    ctx.pushSync(view, text, event.document.version, 'external');
  }
}

export function handleDocumentChange<V extends ChangeView>(
  ctx: DocumentChangeContext<V>,
  event: vscode.TextDocumentChangeEvent
): void {
  const key = event.document.uri.toString();
  const views = ctx.getViews(key) ?? new Set<V>();
  if (views.size === 0 && !ctx.hasRecentPaneClose(key)) return;
  if (event.contentChanges.length === 0) {
    if (!event.document.isDirty) void ctx.restoreRevertedBuffer(event.document);
    return;
  }
  void handleContentChange(ctx, event, views);
}

interface SavedView extends ChangeView {
  panel: vscode.WebviewPanel;
  document: vscode.TextDocument;
}

export async function handleDocumentSaved<V extends SavedView>(
  ctx: {
    getViews(key: string): Set<V> | undefined;
    getCoordinator(key: string): { flush(): Promise<unknown> } | undefined;
    setLastGoodText(key: string, text: string): void;
    options(): EditorOptions;
    post(view: V, message: { type: 'options'; options: EditorOptions; resourceBase: string }): void;
    resourceBase(view: V): string;
  },
  document: vscode.TextDocument
): Promise<void> {
  const key = document.uri.toString();
  ctx.setLastGoodText(key, document.getText());
  const coordinator = ctx.getCoordinator(key);
  if (!coordinator) return;
  await coordinator.flush();
  for (const view of ctx.getViews(key) ?? []) {
    if (view.ready) {
      ctx.post(view, {
        type: 'options',
        options: ctx.options(),
        resourceBase: ctx.resourceBase(view),
      });
    }
  }
}
