/** In-editor right-click menu (appended to body, keyboard navigable, submenu support). */

import { el } from './dom';

export interface ContextMenuItem {
  id: string;
  label: string;
  /** Right-aligned hint, e.g. a shortcut. Purely informational. */
  hint?: string;
  /** Rendered as a rule; never focusable. */
  separator?: boolean;
  disabled?: boolean;
  /** Danger items get the error foreground (delete, discard). */
  danger?: boolean;
  /** Nested items; the row opens a submenu instead of running a command. */
  children?: ContextMenuItem[];
  run?: () => void;
}

export interface ContextMenuHandle {
  close(): void;
  isOpen(): boolean;
}

let active: HTMLDivElement | null = null;
let teardown: (() => void) | null = null;

/** Is a menu on screen right now? Used to decide who owns the keyboard. */
export function contextMenuOpen(): boolean {
  return Boolean(active?.isConnected);
}

function dismiss(): void {
  teardown?.();
  teardown = null;
  active?.remove();
  active = null;
}

interface MenuEntry {
  row: HTMLElement;
  item: ContextMenuItem;
}

/**
 * Show `items` at viewport coordinates (x, y).
 *
 * The menu is measured after insertion and then clamped, so a right-click near
 * the right or bottom edge still shows every entry instead of overflowing.
 */
export function showContextMenu(
  x: number,
  y: number,
  items: ContextMenuItem[],
  onClosed?: () => void
): ContextMenuHandle {
  dismiss();

  const root = el('div', 'mle-ctx');
  root.setAttribute('role', 'menu');
  root.setAttribute('tabindex', '-1');

  const itemOf = new WeakMap<HTMLElement, ContextMenuItem>();
  const rootEntries: MenuEntry[] = [];
  let rootIndex = 0;

  let sub: { parentRow: HTMLElement; panel: HTMLDivElement; entries: MenuEntry[]; index: number } | null = null;
  let level: 'root' | 'sub' = 'root';

  const buildRow = (item: ContextMenuItem): HTMLElement => {
    const row = el('div', 'mle-ctx-item');
    if (item.danger) row.classList.add('is-danger');
    if (item.disabled) row.classList.add('is-disabled');
    const hasChildren = Boolean(item.children && item.children.length > 0);
    if (hasChildren) row.classList.add('has-submenu');
    row.setAttribute('role', 'menuitem');
    row.setAttribute('data-id', item.id);
    if (hasChildren) {
      row.setAttribute('aria-haspopup', 'true');
      row.setAttribute('aria-expanded', 'false');
    }

    row.append(el('span', 'mle-ctx-label', item.label));

    if (hasChildren) {
      const arrow = el('span', 'mle-ctx-arrow', '▸');
      arrow.setAttribute('aria-hidden', 'true');
      row.append(arrow);
    } else if (item.hint) {
      row.append(el('span', 'mle-ctx-hint', item.hint));
    }
    itemOf.set(row, item);
    return row;
  };

  const fill = (container: HTMLElement, entries: MenuEntry[], list: ContextMenuItem[]): void => {
    for (const item of list) {
      if (item.separator) {
        const rule = el('div', 'mle-ctx-sep');
        rule.setAttribute('role', 'separator');
        container.append(rule);
        continue;
      }
      const row = buildRow(item);
      container.append(row);
      entries.push({ row, item });
    }
  };

  fill(root, rootEntries, items);
  if (rootEntries.length === 0) return { close: dismiss, isOpen: () => false };

  document.body.append(root);

  // Measure-then-clamp: an unclamped menu at the bottom edge hides its own items.
  const rect = root.getBoundingClientRect();
  const pad = 6;
  const left = Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad));
  const top = Math.max(pad, Math.min(y, window.innerHeight - rect.height - pad));
  root.style.left = `${left}px`;
  root.style.top = `${top}px`;

  const firstEnabled = (entries: MenuEntry[]): number => {
    const at = entries.findIndex(entry => !entry.row.classList.contains('is-disabled'));
    return at < 0 ? 0 : at;
  };
  rootIndex = firstEnabled(rootEntries);

  const paint = (): void => {
    rootEntries.forEach((entry, i) => {
      entry.row.classList.toggle('is-active', level === 'root' && i === rootIndex);
    });
    if (sub) {
      const open = sub;
      open.entries.forEach((entry, i) => {
        entry.row.classList.toggle('is-active', level === 'sub' && i === open.index);
      });
    }
    const activeRow = level === 'sub' && sub
      ? sub.entries[sub.index]?.row
      : rootEntries[rootIndex]?.row;
    // jsdom has no scrollIntoView; the menu must still be testable there.
    activeRow?.scrollIntoView?.({ block: 'nearest' });
  };

  const closeSubmenu = (): void => {
    if (!sub) return;
    sub.panel.remove();
    sub.parentRow.classList.remove('has-open-submenu');
    sub.parentRow.setAttribute('aria-expanded', 'false');
    sub = null;
    if (level === 'sub') level = 'root';
  };

  const clampSubmenu = (parent: HTMLElement, panel: HTMLDivElement): void => {
    const panelRect = panel.getBoundingClientRect();
    if (panelRect.width === 0 && panelRect.height === 0) return;
    const parentRect = parent.getBoundingClientRect();
    if (parentRect.right + panelRect.width > window.innerWidth - pad) panel.classList.add('is-left');
    if (parentRect.top + panelRect.height > window.innerHeight - pad) {
      const shift = window.innerHeight - pad - (parentRect.top + panelRect.height);
      panel.style.top = `${Math.min(-5, shift)}px`;
    }
  };

  const entryForRow = (row: HTMLElement): MenuEntry | null => {
    const inSub = row.closest('.mle-ctx-sub') !== null;
    const pool = inSub ? sub?.entries ?? [] : rootEntries;
    return pool.find(entry => entry.row === row) ?? null;
  };

  const openSubmenu = (entry: MenuEntry, focusSubmenu: boolean): void => {
    if (!entry.item.children || entry.item.children.length === 0) return;
    if (sub && sub.parentRow === entry.row) {
      if (focusSubmenu) level = 'sub';
      paint();
      return;
    }
    closeSubmenu();
    const panel = document.createElement('div');
    panel.className = 'mle-ctx mle-ctx-sub is-open';
    panel.setAttribute('role', 'menu');
    const entries: MenuEntry[] = [];
    fill(panel, entries, entry.item.children);
    entry.row.append(panel);
    entry.row.classList.add('has-open-submenu');
    entry.row.setAttribute('aria-expanded', 'true');
    sub = { parentRow: entry.row, panel, entries, index: firstEnabled(entries) };
    clampSubmenu(entry.row, panel);
    if (focusSubmenu) level = 'sub';
    paint();
  };

  const step = (entries: MenuEntry[], current: number, delta: number): number => {
    let next = current;
    for (let guard = 0; guard < entries.length; guard += 1) {
      next = (next + delta + entries.length) % entries.length;
      if (!entries[next].row.classList.contains('is-disabled')) return next;
    }
    return current;
  };

  const entriesAt = (): MenuEntry[] => (level === 'sub' && sub ? sub.entries : rootEntries);
  const indexAt = (): number => (level === 'sub' && sub ? sub.index : rootIndex);
  const setIndexAt = (next: number): void => {
    if (level === 'sub' && sub) sub.index = next;
    else rootIndex = next;
  };

  const runEntry = (entry: MenuEntry): void => {
    if (entry.row.classList.contains('is-disabled')) return;
    if (entry.item.children && entry.item.children.length > 0) return;
    close();
    entry.item.run?.();
  };

  const onMouseOver = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    const row = target?.closest?.('.mle-ctx-item') as HTMLElement | null;
    if (!row || !root.contains(row)) return;
    const entry = entryForRow(row);
    if (!entry || entry.row.classList.contains('is-disabled')) return;
    if (row.closest('.mle-ctx-sub')) {
      if (!sub) return;
      level = 'sub';
      sub.index = sub.entries.indexOf(entry);
      paint();
      return;
    }
    level = 'root';
    rootIndex = rootEntries.indexOf(entry);
    paint();
    if (entry.item.children && entry.item.children.length > 0) openSubmenu(entry, false);
    else closeSubmenu();
  };

  const onClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    const row = target?.closest?.('.mle-ctx-item') as HTMLElement | null;
    if (!row || !root.contains(row)) return;
    const entry = entryForRow(row);
    if (!entry) return;
    if (entry.item.children && entry.item.children.length > 0) {
      openSubmenu(entry, false);
      return;
    }
    runEntry(entry);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    const entries = entriesAt();
    if (entries.length === 0) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (level === 'sub' && sub) {
        closeSubmenu();
        level = 'root';
        paint();
      } else {
        close();
      }
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setIndexAt(step(entries, indexAt(), event.key === 'ArrowDown' ? 1 : -1));
      paint();
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      if (level !== 'root') return;
      const entry = rootEntries[rootIndex];
      if (entry?.item.children?.length) openSubmenu(entry, true);
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (level === 'sub') {
        closeSubmenu();
        level = 'root';
        paint();
      }
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const entry = entries[indexAt()];
      if (!entry) return;
      if (entry.item.children && entry.item.children.length > 0) openSubmenu(entry, true);
      else runEntry(entry);
    }
  };

  // Capture phase + outside test: a click that opens the menu must not close it
  // again on the same gesture, and clicking the document must.
  const onDocMouseDown = (event: MouseEvent): void => {
    if (!root.contains(event.target as Node)) close();
  };
  const onDocContextMenu = (event: MouseEvent): void => {
    if (!root.contains(event.target as Node)) close();
  };
  const onScrollOrResize = (): void => close();
  const onBlur = (): void => close();
  const onKeyUp = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') close();
  };

  root.addEventListener('mouseover', onMouseOver);
  root.addEventListener('click', onClick);
  root.addEventListener('keydown', onKeyDown);
  root.addEventListener('keyup', onKeyUp);
  root.focus({ preventScroll: true });
  paint();

  function close(): void {
    document.removeEventListener('mousedown', onDocMouseDown, true);
    document.removeEventListener('contextmenu', onDocContextMenu, true);
    window.removeEventListener('scroll', onScrollOrResize, true);
    window.removeEventListener('resize', onScrollOrResize);
    window.removeEventListener('blur', onBlur);
    dismiss();
    onClosed?.();
  }

  document.addEventListener('mousedown', onDocMouseDown, true);
  document.addEventListener('contextmenu', onDocContextMenu, true);
  window.addEventListener('scroll', onScrollOrResize, true);
  window.addEventListener('resize', onScrollOrResize);
  window.addEventListener('blur', onBlur);

  teardown = () => {
    document.removeEventListener('mousedown', onDocMouseDown, true);
    document.removeEventListener('contextmenu', onDocContextMenu, true);
    window.removeEventListener('scroll', onScrollOrResize, true);
    window.removeEventListener('resize', onScrollOrResize);
    window.removeEventListener('blur', onBlur);
  };
  active = root;

  return { close, isOpen: () => root.isConnected };
}

/** Bind right-click on `host` to a menu built fresh for every gesture. */
export function attachContextMenu(
  host: HTMLElement,
  build: ((x: number, y: number) => ContextMenuItem[]) | ContextMenuItem[],
  onClosed?: () => void
): { dispose(): void; isOpen(): boolean; close(): void } {
  let handle: ContextMenuHandle | null = null;
  const onContextMenu = (event: MouseEvent): void => {
    // A second right-click replaces the open menu rather than doing nothing.
    event.preventDefault();
    const items = typeof build === 'function' ? build(event.clientX, event.clientY) : build;
    if (items.length === 0) return;
    handle?.close();
    handle = showContextMenu(event.clientX, event.clientY, items, () => {
      handle = null;
      onClosed?.();
    });
  };
  host.addEventListener('contextmenu', onContextMenu);
  return {
    dispose: () => {
      host.removeEventListener('contextmenu', onContextMenu);
      handle?.close();
      handle = null;
    },
    isOpen: () => handle?.isOpen() ?? false,
    close: () => {
      handle?.close();
      handle = null;
    },
  };
}
