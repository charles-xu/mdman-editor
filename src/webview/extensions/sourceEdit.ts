/**
 * In-place source editing shared by mermaid diagrams and math formulas: render
 * by default, expand a source panel on double-click, close on Esc / 完成, and
 * delete from the panel. The Esc key handler lives on a plugin because keydown
 * lands on the contenteditable root, not the NodeView's own DOM.
 */
import { Plugin } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { button, el } from '../dom';

export type SourceEditKind = 'mermaid' | 'plantuml' | 'math';

/** `promote` means search revealed the source without opening the editor. */
export type PanelOpenReason = 'open' | 'promote';

export interface SourceEditEntry {
  kind: SourceEditKind;
  /** The view this panel belongs to; the registry is module-level. */
  view: EditorView;
  /** The node's position; `undefined` once the view is detached from the doc. */
  getPos: () => number | undefined;
  nodeSize: () => number;
  close: () => void;
}

const entries = new Set<SourceEditEntry>();
/** Most recently opened, used when the selection is not inside any of them. */
let lastOpened: SourceEditEntry | null = null;

/**
 * 所有带源码面板的 NodeView 的「打开」入口（无论当前开没开）。
 *
 * `entries` 只装**已经打开**的面板，供 Esc / 计数使用；插入节点后要主动展开
 * 编辑区时面板还没开，所以另登记一份。按 view + kind + 节点位置查找。
 */
export interface SourceEditOpener {
  kind: SourceEditKind;
  view: EditorView;
  getPos: () => number | undefined;
  nodeSize: () => number;
  open: () => void;
}

const openers = new Set<SourceEditOpener>();

export function registerSourceEditOpener(opener: SourceEditOpener): void {
  openers.add(opener);
}

export function unregisterSourceEditOpener(opener: SourceEditOpener): void {
  openers.delete(opener);
}

/** 展开指定位置上那个节点的源码面板；没找到返回 false。 */
export function openSourceEditAt(view: EditorView, kind: SourceEditKind, pos: number): boolean {
  for (const opener of openers) {
    if (opener.view !== view || opener.kind !== kind) continue;
    const start = opener.getPos();
    if (typeof start !== 'number') continue;
    if (pos >= start && pos <= start + opener.nodeSize()) {
      opener.open();
      return true;
    }
  }
  return false;
}

export function registerSourceEdit(entry: SourceEditEntry): void {
  entries.add(entry);
  lastOpened = entry;
}

export function unregisterSourceEdit(entry: SourceEditEntry): void {
  entries.delete(entry);
  if (lastOpened === entry) lastOpened = null;
}

/**
 * How many source editors are open right now - of one kind, or of all of them.
 *
 * The kind filter keeps the two callers' tests meaningful: a mermaid test that
 * asserts "one editor is open" must not be satisfied by an open formula.
 */
export function editingSourceCount(kind?: SourceEditKind): number {
  if (!kind) return entries.size;
  let count = 0;
  for (const entry of entries) if (entry.kind === kind) count += 1;
  return count;
}

/** Close the source editor the selection is inside; else the last-opened one. */
export function closeSourceEdit(view: EditorView, from: number, to: number): boolean {
  let insideSelection: SourceEditEntry | null = null;
  for (const entry of entries) {
    // Only this view's panels: see `SourceEditEntry.view`.
    if (entry.view !== view) continue;
    const pos = entry.getPos();
    if (typeof pos !== 'number') continue;
    if (from >= pos && to <= pos + entry.nodeSize()) {
      insideSelection = entry;
      break;
    }
  }
  const fallback = lastOpened && lastOpened.view === view ? lastOpened : null;
  const target = insideSelection ?? fallback;
  if (!target || !entries.has(target)) return false;
  target.close();
  return true;
}

/** Esc = finish editing (registered on a plugin, shared by all panels). */
export function sourceEditEscapePlugin(): Plugin {
  return new Plugin({
    props: {
      handleKeyDown: (view, event) => {
        if (event.key !== 'Escape') return false;
        const { from, to } = view.state.selection;
        if (!closeSourceEdit(view, from, to)) return false;
        event.preventDefault();
        return true;
      },
    },
  });
}

export interface SourcePanelOptions {
  /**
   * The element the `is-editing` / `is-preview` classes go on. Both nodes use
   * their NodeView's `dom`.
   */
  root: HTMLElement;
  kind: SourceEditKind;
  view: EditorView;
  getPos: () => number | undefined;
  nodeSize: () => number;
  /** Runs after the classes flip and the entry is registered. */
  onEnter?: (wasEditing: boolean, reason: PanelOpenReason) => void;
  /**
   * Runs after the entry leaves the registry. `wasEditing` is the state from
   * BEFORE the flip, which is what `commit`-style cleanup needs: a guard that
   * re-read the new state would see `false` and silently drop the user's edit
   * (that was the first version of the math panel - Esc discarded the change).
   */
  onLeave?: (wasEditing: boolean) => void;
}

export interface SourcePanel {
  /** The registry entry; pass to `editingSourceCount` / `closeSourceEdit` tests. */
  readonly entry: SourceEditEntry;
  isEditing(): boolean;
  open(): void;
  /**
   * Turn a CSS-only reveal (search hits) into a real edit session without
   * touching the caret. Idempotent: calling it while already editing does
   * nothing, so it is safe to fire on every keystroke/focus.
   */
  promote(): void;
  close(): void;
  /**
   * Drop the entry WITHOUT running `onLeave`: for a NodeView being destroyed,
   * where committing to a node that no longer exists would be wrong. A destroyed
   * NodeView that stayed in the registry makes Esc try to close a panel whose
   * `getPos()` is undefined - from the user's side, "Esc does nothing".
   */
  destroy(): void;
}

/** The open/close state machine both source panels share. */
export function createSourcePanel(options: SourcePanelOptions): SourcePanel {
  let editing = false;

  const entry: SourceEditEntry = {
    kind: options.kind,
    view: options.view,
    getPos: options.getPos,
    nodeSize: options.nodeSize,
    close: () => set(false),
  };

  const set = (next: boolean, reason: PanelOpenReason = 'open'): void => {
    const wasEditing = editing;
    if (next === wasEditing) {
      // Idempotent: a second `open()` is not a second open. Still let the caller
      // react (mermaid re-syncs its line numbers from the node here).
      if (next) options.onEnter?.(true, reason);
      return;
    }
    editing = next;
    options.root.classList.toggle('is-editing', next);
    options.root.classList.toggle('is-preview', !next);
    if (next) registerSourceEdit(entry);
    else unregisterSourceEdit(entry);
    if (next) options.onEnter?.(wasEditing, reason);
    else options.onLeave?.(wasEditing);
  };

  return {
    entry,
    isEditing: () => editing,
    open: () => set(true),
    promote: () => set(true, 'promote'),
    close: () => set(false),
    destroy: () => {
      if (!editing) return;
      editing = false;
      unregisterSourceEdit(entry);
    },
  };
}

export interface SourceBarOptions {
  /** Extra class for the bar, so callers can style/query their own variant. */
  className?: string;
  hint: string;
  onDone: () => void;
  /** Omitted when the node cannot be deleted from the panel. */
  onDelete?: () => void;
  deleteLabel?: string;
}

export interface SourceBar {
  bar: HTMLElement;
  done: HTMLButtonElement;
  remove: HTMLButtonElement | null;
}

/** The strip above a source panel: hint on the left, 完成 / 删除 on the right. */
export function buildSourceBar(options: SourceBarOptions): SourceBar {
  const bar = el('div', options.className ? `mle-source-bar ${options.className}` : 'mle-source-bar');
  const hint = el('span', 'mle-source-hint', options.hint);
  const actions = el('div', 'mle-source-actions');

  const done = button('mle-source-done', '完成', options.onDone);
  done.addEventListener('mousedown', event => event.preventDefault());
  actions.append(done);

  let remove: HTMLButtonElement | null = null;
  if (options.onDelete) {
    remove = button('mle-source-remove', options.deleteLabel ?? '删除', options.onDelete);
    remove.addEventListener('mousedown', event => event.preventDefault());
    actions.append(remove);
  }

  bar.append(hint, actions);
  return { bar, done, remove };
}
