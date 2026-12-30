/** Request/response and flush plumbing between the host and one webview view. */
import * as vscode from 'vscode';
import type { HostToWebview } from '../shared/protocol';

export interface RequestView {
  ready: boolean;
  panel: vscode.WebviewPanel;
  pending: Map<string, (value: unknown) => void>;
}

export function settleView(view: RequestView, requestId: string, value: unknown): void {
  const done = view.pending.get(requestId);
  if (!done) return;
  view.pending.delete(requestId);
  done(value);
}

export function requestView<V extends RequestView, T>(
  view: V,
  prefix: string,
  message: (requestId: string) => HostToWebview,
  timeoutMs: number,
  fallback: () => T,
  post: (view: V, message: HostToWebview) => void,
  makeId: (prefix: string) => string
): Promise<T> {
  const requestId = makeId(prefix);
  return new Promise<T>(resolve => {
    const timer = setTimeout(() => {
      view.pending.delete(requestId);
      resolve(fallback());
    }, timeoutMs);
    view.pending.set(requestId, value => {
      clearTimeout(timer);
      resolve(value as T);
    });
    post(view, message(requestId));
  });
}

export function runSelfTestOnViews<V extends RequestView, T>(
  views: Iterable<V> | undefined,
  prefix: string,
  message: (requestId: string) => HostToWebview,
  timeoutMs: number,
  fallback: () => T,
  post: (view: V, message: HostToWebview) => void,
  makeId: (prefix: string) => string
): Promise<T> {
  const view = [...(views ?? [])][0];
  if (!view || !view.ready) throw new Error('no ready MDMan view for this document');
  return requestView(view, prefix, message, timeoutMs, fallback, post, makeId);
}

export function askRendererFlush<V extends RequestView>(
  views: Iterable<V> | undefined,
  post: (view: V, message: HostToWebview) => void,
  makeId: (prefix: string) => string
): Promise<void> {
  const visible = [...(views ?? [])].filter(view => view.ready && view.panel.visible);
  if (visible.length === 0) return Promise.resolve();
  return Promise.all(
    visible.map(view =>
      requestView(
        view,
        'flush',
        requestId => ({ type: 'save.flush', requestId }),
        1000,
        () => undefined,
        post,
        makeId
      )
    )
  ).then(() => undefined);
}

export function runKeysSelfTest<V extends RequestView>(
  views: Iterable<V> | undefined,
  cases: import('../shared/protocol').SelfTestCase[],
  post: (view: V, message: HostToWebview) => void,
  makeId: (prefix: string) => string
): Promise<unknown[]> {
  return runSelfTestOnViews(
    views, 'selftest-keys',
    requestId => ({ type: 'selftest.keys', requestId, cases }),
    25000, () => [], post, makeId
  );
}

export function runMermaidSelfTest<V extends RequestView>(
  views: Iterable<V> | undefined,
  sources: string[],
  post: (view: V, message: HostToWebview) => void,
  makeId: (prefix: string) => string
): Promise<import('../shared/protocol').SelfTestMermaidResultMessage['results']> {
  return runSelfTestOnViews(
    views, 'selftest-mermaid',
    requestId => ({ type: 'selftest.mermaid', requestId, sources }),
    25000, () => [], post, makeId
  );
}

export function runTypingSelfTest<V extends RequestView>(
  views: Iterable<V> | undefined,
  sequences: string[],
  post: (view: V, message: HostToWebview) => void,
  makeId: (prefix: string) => string
): Promise<unknown[]> {
  return runSelfTestOnViews(
    views, 'selftest',
    requestId => ({ type: 'selftest.typing', requestId, sequences }),
    20000, () => [], post, makeId
  );
}
