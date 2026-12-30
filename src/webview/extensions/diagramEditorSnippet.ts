/** Snippet Tab-stop session state for the diagram source editor. */
import type { SnippetStop } from './diagramTypes';

export interface SnippetSession {
  stops: SnippetStop[];
  index: number;
}

/** Shift stop offsets after an edit, keeping placeholders attached to their text. */
export function adjustSnippetStops(session: SnippetSession, previous: string, next: string): void {
  const minLength = Math.min(previous.length, next.length);
  let prefix = 0;
  while (prefix < minLength && previous[prefix] === next[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < previous.length - prefix && suffix < next.length - prefix
    && previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix += 1;
  const previousEnd = previous.length - suffix;
  const delta = next.length - previous.length;
  for (const stop of session.stops) {
    if (stop.end <= prefix) continue;
    if (stop.start >= previousEnd) {
      stop.start += delta;
      stop.end += delta;
    } else {
      stop.start = Math.min(stop.start, prefix);
      stop.end = Math.max(prefix, stop.end + delta);
    }
    stop.start = Math.max(0, Math.min(next.length, stop.start));
    stop.end = Math.max(stop.start, Math.min(next.length, stop.end));
  }
}

/** Move to the next/previous stop; `done` means the session should end. */
export function advanceSnippet(session: SnippetSession, direction: 1 | -1): { stop: SnippetStop | null; done: boolean } {
  const nextIndex = session.index + direction;
  if (nextIndex < 0 || nextIndex >= session.stops.length) return { stop: null, done: true };
  const stop = session.stops[nextIndex];
  session.index = nextIndex;
  return { stop, done: stop.number === 0 };
}
