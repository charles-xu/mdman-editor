/**
 * In-place source editing, shared by the two nodes that have it: mermaid
 * diagrams and math formulas.
 *
 * Both show the rendered thing by default and expand a source panel on
 * double-click, both close on Esc / 「完成」, and both can be deleted from that
 * panel. Keeping the registry and the bar in ONE place is what stops the two
 * from drifting: written separately, the math one had ended up as a floating
 * box anchored at the caret - a different interaction for the same gesture,
 * which is exactly what the user reported.
 *
 * Why a registry instead of a keydown listener on the NodeView's own DOM: the
 * event never reaches it. In a real browser the target of a keydown is the
 * element holding focus, and entering edit mode calls `editor.commands.focus()`,
 * so focus is on the contenteditable ROOT (`view.dom`). The NodeView's `dom` is
 * a DESCENDANT of that root and events bubble upward, so a listener there fires
 * zero times - the user sees "the hint says Esc, but only the button works".
 * The plugin below is attached where the event actually lands.
 */
import { Plugin } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

export type SourceEditKind = 'mermaid' | 'plantuml' | 'math';

/**
 * Why a panel is being opened.
 *
 * `promote` exists because search can reveal the mermaid source WITHOUT opening
 * the editor (a pure CSS `:has()` rule). The moment the user interacts with that
 * revealed source it must become a real edit session, or the panel collapses
 * under their caret as soon as the text no longer matches the query.
 */
export type PanelOpenReason = 'open' | 'promote';

export interface SourceEditEntry {
  kind: SourceEditKind;
  /**
   * The view this panel belongs to.
   *
   * The registry is module-level because the key handler is, and one webview can
   * hold more than one view - the mermaid/typing self-tests build a scratch
   * editor. Without this, a stale entry from another view could be mistaken for
   * the one the user is looking at, and Esc would close the wrong panel (or,
   * worse, nothing at all).
   */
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

/**
 * Close the source editor the selection is inside; failing that, the one opened
 * last. Returns whether anything was closed - the caller must not swallow Esc
 * when nothing was, or the key stops working everywhere else.
 *
 * One at a time on purpose: with two editors open (double-clicking two diagrams
 * does that), Esc closes the one the user is looking at rather than all of them.
 */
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

/**
 * Esc = finish editing.
 *
 * Created per extension and added by each of them; both call the same shared
 * `closeSourceEdit`, so whichever handler runs first closes exactly one editor
 * and the other finds nothing left to do. Sharing one registry is what makes
 * that safe - two independent registries would close two editors on one Esc.
 */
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
  /**
   * Runs AFTER the classes flip and the entry is registered.
   *
   * `reason` distinguishes a fresh open from a **promotion**: the mermaid panel
   * is temporarily revealed by search hits (a CSS `:has()` rule), and once the
   * user starts typing in it that reveal must become real editing state —
   * otherwise the panel vanishes the moment the edit stops matching the query.
   * A promotion must NOT move the caret: the user clicked where they wanted it.
   */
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

/**
 * The open/close state machine both source panels share.
 *
 * Why this is a controller and not just the two class toggles each NodeView
 * writes for itself: the panels had drifted. Math tracked "is it open" in a
 * local boolean and captured it before flipping (so closing could still
 * commit); mermaid read `dom.classList.contains('is-editing')` instead. Same
 * question, two answers - and a third panel written by copying mermaid would
 * have inherited the version that loses edits. One implementation means the
 * "capture before flip" rule cannot be forgotten.
 *
 * The local boolean, not the class, is the source of truth here for the same
 * reason: the class is shared with CSS (`ignoreMutation` lets us touch it) and
 * reading it back means asking the DOM what we already know.
 */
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

/**
 * The strip above a source panel: a hint on the left, actions on the right.
 *
 * The delete button is part of the panel rather than only of the full-window
 * viewer, because deleting is what the user reaches for right after deciding
 * the block is wrong - and hunting for a toolbar while reading the source is
 * the same "the control is somewhere else" problem the panel exists to solve.
 *
 * `mousedown` is suppressed on every button: pressing one would otherwise blur
 * the editor and drop the selection that tells the panel which node it edits.
 */
export function buildSourceBar(options: SourceBarOptions): SourceBar {
  const bar = document.createElement('div');
  bar.className = options.className ? `mle-source-bar ${options.className}` : 'mle-source-bar';

  const hint = document.createElement('span');
  hint.className = 'mle-source-hint';
  hint.textContent = options.hint;

  const actions = document.createElement('div');
  actions.className = 'mle-source-actions';

  const done = document.createElement('button');
  done.type = 'button';
  done.className = 'mle-source-done';
  done.textContent = '完成';
  done.addEventListener('mousedown', event => event.preventDefault());
  done.addEventListener('click', options.onDone);

  actions.append(done);

  let remove: HTMLButtonElement | null = null;
  if (options.onDelete) {
    remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'mle-source-remove';
    remove.textContent = options.deleteLabel ?? '删除';
    remove.addEventListener('mousedown', event => event.preventDefault());
    remove.addEventListener('click', options.onDelete);
    actions.append(remove);
  }

  bar.append(hint, actions);
  return { bar, done, remove };
}
