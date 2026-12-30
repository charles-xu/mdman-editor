/** Bounded undo/redo stack for the diagram source textarea. */
export interface EditorHistoryState {
  value: string;
  start: number;
  end: number;
}

export interface EditorHistory {
  init(state: EditorHistoryState): void;
  record(state: EditorHistoryState, coalesce: boolean, now?: number): void;
  undo(): EditorHistoryState | null;
  redo(): EditorHistoryState | null;
  canUndo(): boolean;
  canRedo(): boolean;
}

const COALESCE_MS = 600;
const MAX_STATES = 200;

export function createEditorHistory(): EditorHistory {
  let states: EditorHistoryState[] = [];
  let index = -1;
  let lastRecordedAt = 0;

  return {
    init(state) {
      states = [state];
      index = 0;
      lastRecordedAt = 0;
    },
    record(state, coalesce, now = Date.now()) {
      const canCoalesce = coalesce && lastRecordedAt > 0 && now - lastRecordedAt < COALESCE_MS
        && index > 0 && index === states.length - 1;
      if (canCoalesce) {
        states[index] = state;
      } else {
        states = states.slice(0, index + 1);
        states.push(state);
        if (states.length > MAX_STATES) states = states.slice(-MAX_STATES);
        index = states.length - 1;
      }
      lastRecordedAt = now;
    },
    undo() {
      if (index <= 0) return null;
      index -= 1;
      lastRecordedAt = 0;
      return states[index];
    },
    redo() {
      if (index >= states.length - 1) return null;
      index += 1;
      lastRecordedAt = 0;
      return states[index];
    },
    canUndo: () => index > 0,
    canRedo: () => index < states.length - 1,
  };
}
