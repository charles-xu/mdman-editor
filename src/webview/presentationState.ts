/** Bounded presentation state persisted for a hidden webview (selection + scroll). */

export const PRESENTATION_STATE_VERSION = 1 as const;

export interface PresentationState {
  v: typeof PRESENTATION_STATE_VERSION;
  documentVersion: number;
  selection: { from: number; to: number };
  scrollTop: number;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function makePresentationState(
  documentVersion: number,
  selection: { from: number; to: number },
  scrollTop: number
): PresentationState {
  return {
    v: PRESENTATION_STATE_VERSION,
    documentVersion,
    selection: {
      from: Math.max(0, Math.trunc(selection.from)),
      to: Math.max(0, Math.trunc(selection.to)),
    },
    scrollTop: Math.max(0, Math.trunc(scrollTop)),
  };
}

export function parsePresentationState(raw: unknown): PresentationState | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const value = raw as Record<string, unknown>;

  if (value.v !== PRESENTATION_STATE_VERSION) return null;
  if (!isFiniteNumber(value.documentVersion) || value.documentVersion < 0) return null;
  if (!isFiniteNumber(value.scrollTop) || value.scrollTop < 0) return null;

  const selection = value.selection as Record<string, unknown> | undefined;
  if (typeof selection !== 'object' || selection === null) return null;
  // 选区对象本身仍然严格：多一个键说明它不是我们写的那一份，宁可放弃恢复。
  const selectionKeys = Object.keys(selection);
  if (selectionKeys.length !== 2 || !selectionKeys.every(key => key === 'from' || key === 'to')) return null;
  if (!isFiniteNumber(selection.from) || !isFiniteNumber(selection.to)) return null;
  if (selection.from < 0 || selection.to < 0) return null;

  return {
    v: PRESENTATION_STATE_VERSION,
    documentVersion: Math.trunc(value.documentVersion),
    selection: { from: Math.trunc(selection.from), to: Math.trunc(selection.to) },
    scrollTop: Math.trunc(value.scrollTop),
  };
}

/**
 * Clamp into the live document. A restored cursor must never be trusted: the
 * document may have changed on disk while the renderer was destroyed.
 */
export function clampSelection(
  state: { from: number; to: number },
  documentSize: number
): { from: number; to: number } {
  const limit = Math.max(0, documentSize);
  const from = Math.min(Math.max(0, Math.trunc(state.from)), limit);
  const to = Math.min(Math.max(from, Math.trunc(state.to)), limit);
  return { from, to };
}

/**
 * A payload is only restorable for the document version it was captured at, or
 * the immediate version bump caused by the teardown flush. Anything newer means
 * the file moved underneath us and the cursor is meaningless.
 */
export function isRestorable(state: PresentationState, currentDocumentVersion: number): boolean {
  return (
    currentDocumentVersion === state.documentVersion ||
    currentDocumentVersion === state.documentVersion + 1
  );
}

/**
 * Read one key out of the shared webview state bag without touching the others.
 *
 * `vscode.getState` returns whatever the last `setState` wrote, and several
 * features share that single object. Every writer must therefore merge instead
 * of overwrite — a plain `setState({ zoom })` would drop the cursor, and a plain
 * `setState(makePresentationState(...))` would drop the zoom level. This helper
 * is the merge, in one place, so a new feature cannot forget it.
 *
 * The patch type takes `object` rather than an index-signature type so the
 * interfaces here (which have no index signature) can be passed directly.
 */
export function mergeState(current: unknown, patch: object): Record<string, unknown> {
  const base = typeof current === 'object' && current !== null ? (current as Record<string, unknown>) : {};
  return { ...base, ...patch };
}