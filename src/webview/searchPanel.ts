/**
 * The in-editor 查找 / 替换 panel. Drawn in the webview because VS Code's find
 * widget does not serve custom editors; appended to body (never inside the PM
 * view), non-modal, and all document changes go through the bridge.
 */

import {
  DEFAULT_FLAGS,
  compileQuery,
  findMatches,
  type Match,
  nextMatchIndex,
  previousMatchIndex,
  type SearchFlags,
} from './searchQuery';

export interface SearchPanelBridge {
  /** The text being searched, freshly built from the live document. */
  text(): string;
  /**
 * Drop matches spanning two blocks: replacing them would merge the blocks, so
 * the counter and 替换全部 must walk the same filtered list.
 */
  validMatches(matches: Match[]): Match[];
  /** The editor's current selection, used to seed an empty find field. */
  selectionText(): string;
  /** Text offset of the caret, so a fresh search starts where the reader is. */
  caretOffset(): number;
  /** Put highlights on screen; `current` indexes `matches`, -1 for none. */
  highlight(matches: Match[], current: number): void;
  /** Select and scroll to a match. MUST NOT take focus from the panel. */
  reveal(match: Match): void;
  /** Replace every match in one undoable transaction; $1/$& expand only in regex mode. */
  replace(matches: Match[], replacement: string, flags: SearchFlags): void;
  /** Put the keyboard back where it was before the panel opened. */
  focusEditor(): void;
}

export interface SearchPanelHandle {
  close(): void;
  isOpen(): boolean;
  /** Ctrl+F: show the panel and focus the find field, leaving 替换 as it was. */
  openFind(): void;
  /** Ctrl+H: show the panel, expand 替换 and focus that field. */
  openReplace(): void;
}

let panel: HTMLDivElement | null = null;
let findInput: HTMLInputElement | null = null;
let replaceInput: HTMLInputElement | null = null;
let replaceRow: HTMLDivElement | null = null;
let countEl: HTMLSpanElement | null = null;
let prevBtn: HTMLButtonElement | null = null;
let nextBtn: HTMLButtonElement | null = null;
let replaceOneBtn: HTMLButtonElement | null = null;
let replaceAllBtn: HTMLButtonElement | null = null;

let bridge: SearchPanelBridge | null = null;
let flags: SearchFlags = { ...DEFAULT_FLAGS };
let matches: Match[] = [];
/** Index of the match the user is looking at; -1 when there is none. */
let current = -1;
/** Set while the panel rewrites its own fields, to keep the handlers quiet. */
let quiet = false;

/** Is the panel on screen? Used for the public handle and the refresh hook. */
export function searchPanelOpen(): boolean {
  return Boolean(panel?.isConnected);
}

/** Re-run the search from the field values and repaint everything. */
function refresh(options: { fresh?: boolean } = {}): void {
  if (!panel || !findInput || !bridge) return;
  const query = findInput.value;
  const text = bridge.text();
  const previous = !options.fresh && current >= 0 ? matches[current] : null;
  const caret = bridge.caretOffset();
  const found = findMatches(text, query, flags);
  // Filter BEFORE choosing the current index: the counter, the arrows and
  // 替换全部 must all walk the same list, or the panel promises hits that the
  // replace pass silently skips.
  matches = bridge.validMatches(found);

  if (previous) {
    // The document changed under us (the user typed in it, or we just
    // replaced), so "the match I was reading" is the first one at or after
    // where it stood.
    current = nextMatchIndex(matches, previous.from);
  } else {
    // A fresh search starts at the caret: the panel was opened by someone
    // reading at that spot, so the first hit ahead of them is the useful one.
    // Falling back to 0 (top of the document) is `nextMatchIndex`'s wrap.
    current = nextMatchIndex(matches, caret);
  }

  paint();
  bridge.highlight(matches, current);
  // A NEW query scrolls to its first hit, the way every find box does: typing a
  // query and seeing only "1/17" change while the page sits still is the same
  // "nothing happened" complaint the counter exists to answer. A refresh
  // triggered by an edit does NOT scroll - the user is working in the document
  // and a jump on every keystroke would be hostile.
  const target = matches[current];
  if (options.fresh && target) bridge.reveal(target);
}

/** Counter, button enablement, invalid-regex complaint. */
function paint(): void {
  const query = findInput?.value ?? '';
  const compiled = query.length > 0 ? compileQuery(query, flags) : null;

  if (countEl) {
    if (query.length === 0) countEl.textContent = '';
    else if (!compiled) countEl.textContent = '正则无效';
    else if (matches.length === 0) countEl.textContent = '无结果';
    else countEl.textContent = `${current >= 0 ? current + 1 : 0}/${matches.length}`;
  }

  const usable = matches.length > 0 && compiled !== null;
  if (prevBtn) prevBtn.disabled = !usable;
  if (nextBtn) nextBtn.disabled = !usable;
  if (replaceOneBtn) replaceOneBtn.disabled = !usable;
  if (replaceAllBtn) replaceAllBtn.disabled = !usable;
}

/**
 * Move one match forward or backward, wrapping at the ends.
 *
 * Steps from the match currently shown rather than from the caret: pressing ↓
 * twice must walk two hits. The caret only follows when a hit is revealed, and
 * `reveal` does not steal focus from the find field, so the two stay in step.
 */
function step(direction: 1 | -1): void {
  if (!bridge || matches.length === 0) return;
  const at = current >= 0 ? matches[current] : null;
  const from = at ? at.from : bridge.caretOffset();
  current = direction > 0
    ? nextMatchIndex(matches, at ? from + 1 : from)
    : previousMatchIndex(matches, from);
  paint();
  bridge.highlight(matches, current);
  const match = matches[current];
  if (match) bridge.reveal(match);
}

function replaceCurrent(): void {
  if (!bridge || !replaceInput || current < 0) return;
  const match = matches[current];
  if (!match) return;
  bridge.replace([match], replaceInput.value, flags);
  refresh();
}

function replaceEvery(): void {
  if (!bridge || !replaceInput || matches.length === 0) return;
  bridge.replace(matches, replaceInput.value, flags);
  refresh();
}

/* ------------------------------------------------------------------ build */

function flagButton(label: string, title: string, key: keyof SearchFlags): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'mle-find-btn mle-find-flag';
  button.textContent = label;
  button.title = title;
  button.setAttribute('aria-label', title);
  button.setAttribute('aria-pressed', 'false');
  button.addEventListener('mousedown', event => event.preventDefault());
  button.addEventListener('click', () => {
    flags = { ...flags, [key]: !flags[key] };
    button.classList.toggle('is-active', flags[key]);
    button.setAttribute('aria-pressed', String(flags[key]));
    // NOT `fresh`: toggling 全词 / 正则 re-filters the SAME query, and the user
    // is looking at the hit they picked. Scrolling them to the first one would
    // throw away the position they just chose.
    refresh();
  });
  return button;
}

function button(label: string, title: string, run: () => void): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = 'mle-find-btn';
  element.textContent = label;
  element.title = title;
  element.setAttribute('aria-label', title);
  // Buttons must not take focus: pressing 「下一个」 then carrying on typing in
  // the find field is the normal rhythm, and a button that steals the caret
  // breaks it.
  element.addEventListener('mousedown', event => event.preventDefault());
  element.addEventListener('click', run);
  return element;
}

function field(placeholder: string): HTMLInputElement {
  const element = document.createElement('input');
  element.type = 'text';
  element.className = 'mle-find-input';
  element.placeholder = placeholder;
  element.setAttribute('aria-label', placeholder);
  element.spellcheck = false;
  return element;
}

/** Build the panel once. Lazily, so importing this module creates no DOM. */
function build(b: SearchPanelBridge): HTMLDivElement {
  bridge = b;
  const root = document.createElement('div');
  root.className = 'mle-find';
  root.setAttribute('role', 'search');

  const findRow = document.createElement('div');
  findRow.className = 'mle-find-row';

  const toggleReplace = document.createElement('button');
  toggleReplace.type = 'button';
  toggleReplace.className = 'mle-find-toggle';
  toggleReplace.textContent = '▸';
  toggleReplace.title = '显示替换（Ctrl+H）';
  toggleReplace.setAttribute('aria-label', '显示替换');
  toggleReplace.addEventListener('mousedown', event => event.preventDefault());
  toggleReplace.addEventListener('click', () => setReplaceVisible(!isReplaceVisible()));

  findInput = field('查找');
  countEl = document.createElement('span');
  countEl.className = 'mle-find-count';
  countEl.setAttribute('aria-live', 'polite');

  prevBtn = button('‹', '上一个（Shift+Enter）', () => step(-1));
  nextBtn = button('›', '下一个（Enter）', () => step(1));
  const closeBtn = button('✕', '关闭（Esc）', () => close());

  findRow.append(
    toggleReplace,
    findInput,
    countEl,
    flagButton('Aa', '区分大小写', 'caseSensitive'),
    flagButton('W', '全词匹配', 'wholeWord'),
    flagButton('.*', '正则表达式', 'regex'),
    prevBtn,
    nextBtn,
    closeBtn
  );

  replaceRow = document.createElement('div');
  replaceRow.className = 'mle-find-row mle-find-replace';
  replaceInput = field('替换为');
  replaceOneBtn = button('替换', '替换当前匹配（Enter）', () => replaceCurrent());
  replaceOneBtn.classList.add('mle-find-action');
  replaceAllBtn = button('全部替换', '替换所有匹配（一次撤销）', () => replaceEvery());
  replaceAllBtn.classList.add('mle-find-action');

  const spacer = document.createElement('span');
  spacer.className = 'mle-find-toggle';
  spacer.setAttribute('aria-hidden', 'true');
  replaceRow.append(spacer, replaceInput, replaceOneBtn, replaceAllBtn);

  root.append(findRow, replaceRow);

  // Only the FIND field re-runs the query. Typing in the replace field cannot
  // change which ranges match - the counter, the highlights and the button
  // states all depend on the query and the flags alone - so re-searching on
  // every replacement keystroke would be pure cost. Worse, with `fresh: true`
  // it would also scroll the document away from the hit the user is writing
  // its replacement for.
  findInput.addEventListener('input', () => {
    if (quiet) return;
    // A new query: scroll to its first hit. See `refresh`'s `fresh`.
    refresh({ fresh: true });
  });
  findInput.addEventListener('keydown', event => onFieldKeyDown(event, false));
  replaceInput.addEventListener('keydown', event => onFieldKeyDown(event, true));

  document.body.append(root);
  place(root);
  window.addEventListener('resize', () => {
    if (panel?.isConnected) place(panel);
  });
  return root;
}

function onFieldKeyDown(event: KeyboardEvent, inReplaceField: boolean): void {
  if (event.isComposing) {
    event.stopPropagation();
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    event.stopPropagation();
    if (inReplaceField) replaceCurrent();
    else step(event.shiftKey ? -1 : 1);
    return;
  }
  if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    if (!inReplaceField && isReplaceVisible() && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      replaceInput?.focus();
      replaceInput?.select();
      return;
    }
    if (inReplaceField && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      focusFindField();
      return;
    }
  }
  // Everything else belongs to the field. The editor's listeners are on
  // `view.dom` (which does not contain the panel), but the window-level ones
  // (Ctrl+S, the Ctrl+. spelling fix) would otherwise fire while the user is
  // typing a search term - so the key is stopped here, not there.
  event.stopPropagation();
}

function focusFindField(): void {
  findInput?.focus();
  findInput?.select();
}

function isReplaceVisible(): boolean {
  return replaceRow?.classList.contains('is-visible') ?? false;
}

function setReplaceVisible(visible: boolean): void {
  if (!replaceRow) return;
  replaceRow.classList.toggle('is-visible', visible);
  const toggle = panel?.querySelector<HTMLElement>('.mle-find-toggle');
  if (toggle) {
    toggle.textContent = visible ? '▾' : '▸';
    toggle.setAttribute('aria-label', visible ? '隐藏替换' : '显示替换');
  }
  // Focus follows the intent: Ctrl+H means "I want to type a replacement".
  if (visible) {
    replaceInput?.focus();
    replaceInput?.select();
  } else {
    focusFindField();
  }
}

/** Park the panel at the top-right of the content area, measured from .mle-host. */
function place(element: HTMLElement): void {
  const hostRect = document.querySelector('.mle-host')?.getBoundingClientRect();
  const pad = 10;
  const top = hostRect && hostRect.height > 0 ? hostRect.top + pad : pad + 40;
  const right = hostRect && hostRect.width > 0
    ? Math.max(pad, window.innerWidth - hostRect.right + pad)
    : pad;
  element.style.top = `${Math.round(top)}px`;
  element.style.right = `${Math.round(right)}px`;
}

function close(): void {
  if (!panel) return;
  bridge?.highlight([], -1);
  panel.remove();
  panel = null;
  findInput = null;
  replaceInput = null;
  replaceRow = null;
  countEl = null;
  prevBtn = null;
  nextBtn = null;
  replaceOneBtn = null;
  replaceAllBtn = null;
  matches = [];
  current = -1;
  // Flags reset with the panel: the buttons are rebuilt from scratch next time,
  // so leaving `regex: true` behind would arm the next search with a mode whose
  // button is showing as off - a silent, invisible difference between what the
  // panel does and what it looks like it does. `DEFAULT_FLAGS` is the single
  // place that decides what "off" means.
  flags = { ...DEFAULT_FLAGS };
  bridge?.focusEditor();
}

export function createSearchPanel(b: SearchPanelBridge): SearchPanelHandle {
  const show = (replace: boolean): void => {
    const fresh = !panel?.isConnected;
    const hadQuery = (findInput?.value.length ?? 0) > 0;
    if (fresh) panel = build(b);
    // Seed the query with the editor's selection, once, on a fresh open: 选中
    // 一个词再按 Ctrl+F is the most common way a find box is opened, and making
    // the user retype it is the same "the control is somewhere else" complaint
    // the rest of this editor exists to remove.
    if (fresh && findInput && findInput.value === '') {
      const seed = b.selectionText();
      if (seed.length > 0 && !seed.includes('\n')) {
        quiet = true;
        findInput.value = seed;
        quiet = false;
      }
    }
    // Reveal the replace row, but do NOT hide one the user opened by hand:
    // Ctrl+F is "find", not "collapse what I was doing".
    if (replace) setReplaceVisible(true);
    // A panel that is already up with the same query: Ctrl+F again means "put
    // me back in the field", so re-running the search would only cost the user
    // their current position. Re-running while the query is empty is what makes
    // the first press produce a result list at all.
    if (replace || fresh || !hadQuery) refresh();
    if (replace) {
      replaceInput?.focus();
      replaceInput?.select();
    } else {
      focusFindField();
    }
  };

  return {
    openFind: () => show(false),
    openReplace: () => show(true),
    close,
    isOpen: searchPanelOpen,
  };
}

/** Re-run the search when the document changes under the panel. */
export function refreshSearchPanel(): void {
  if (searchPanelOpen()) refresh();
}
