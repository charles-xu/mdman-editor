/** Viewport watch, source-pane opening and flush orchestration. */
import * as vscode from 'vscode';

interface WatchView {
  ready: boolean;
  watching?: boolean;
}

export interface ViewportHooks {
  additionalFollower?: () => boolean;
}

export function updateViewportWatch<V extends WatchView>(
  document: vscode.TextDocument,
  view: V,
  sourcePanes: { isOpen(view: V): boolean },
  hooks: ViewportHooks,
  pushBasis: (view: V, content: string) => void,
  post: (view: V, message: { type: 'viewport.watch'; watch: boolean }) => void
): void {
  if (!view.ready) return;
  const watch = sourcePanes.isOpen(view) || (hooks.additionalFollower?.() ?? false);
  if (view.watching === watch) return;
  view.watching = watch;
  if (watch) pushBasis(view, document.getText());
  post(view, { type: 'viewport.watch', watch });
}

export function refreshViewportWatch<V extends WatchView>(
  views: Map<string, Set<V>>,
  sourcePanes: { isOpen(view: V): boolean },
  hooks: ViewportHooks,
  pushBasis: (view: V, content: string) => void,
  post: (view: V, message: { type: 'viewport.watch'; watch: boolean }) => void
): void {
  for (const [key, set] of views) {
    const document = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === key);
    if (!document) continue;
    for (const view of set) updateViewportWatch(document, view, sourcePanes, hooks, pushBasis, post);
  }
}

export async function openSourceFor<V extends WatchView>(
  document: vscode.TextDocument | undefined,
  views: Set<V> | undefined,
  sourcePanes: {
    open(document: vscode.TextDocument, line: number | undefined, view: V): Promise<void>;
    lineOf(view: V): number | undefined;
  }
): Promise<boolean> {
  const view = views ? [...views].find(candidate => candidate.ready) : undefined;
  if (!document || !view) return false;
  await sourcePanes.open(document, sourcePanes.lineOf(view), view);
  return true;
}

export async function flushDocument(
  askRendererFlush: () => Promise<void>,
  coordinator: { flush(): Promise<unknown> } | undefined
): Promise<void> {
  await askRendererFlush();
  if (coordinator) await coordinator.flush();
}
