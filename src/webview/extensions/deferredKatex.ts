/** KaTeX loaded on first formula instead of living in the entry bundle. */
import type { KatexOptions } from 'katex';

/** Only `render` is used; keeping the type minimal stops drift from the real API. */
type KatexLike = {
  render(tex: string, element: HTMLElement, options?: KatexOptions): void;
};

let real: KatexLike | null = null;
let loading: Promise<void> | null = null;
const readyListeners = new Set<() => void>();

/** True once the real module is usable, so callers can render synchronously. */
export function isKatexReady(): boolean {
  return real !== null;
}

/** Kick off the chunk load; safe to call repeatedly. Resolves on failure too. */
export function loadKatex(): Promise<void> {
  if (real) return Promise.resolve();
  loading ??= (import('katex') as Promise<{ default?: KatexLike } & KatexLike>)
    .then(module => {
      real = (module.default ?? module) as KatexLike;
      for (const listener of readyListeners) listener();
      readyListeners.clear();
    })
    .catch(() => {
      // A failed chunk must not brick math forever: the next render retries.
      loading = null;
    });
  return loading;
}

/**
 * Run `listener` when the real module is ready (immediately if it already is).
 * Formula NodeViews use this to repaint after showing their source as a
 * placeholder.
 */
export function listenForKatexReady(listener: () => void): void {
  if (real) {
    listener();
    return;
  }
  readyListeners.add(listener);
  void loadKatex();
}

/**
 * Render a formula if KaTeX is loaded; otherwise show the source and let the
 * caller repaint through `listenForKatexReady`. Returns whether it rendered.
 */
export function renderKatexIfReady(
  tex: string,
  element: HTMLElement,
  options?: KatexOptions
): boolean {
  if (!real) {
    element.textContent = tex;
    void loadKatex();
    return false;
  }
  real.render(tex, element, options);
  return true;
}