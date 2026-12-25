/**
 * Top formatting toolbar for the rich editor.
 *
 * Why it exists: the rich view is a custom editor (webview) — there is no VS
 * Code title bar for common formatting. A newcomer who does not know the
 * shortcuts yet has no discoverable way to apply bold/italic/headings. The
 * toolbar gives a clickable surface, and every button's hover tooltip shows the
 * equivalent shortcut, so it also teaches the keymap.
 *
 * Design rules:
 *  - Buttons are driven by the same `Binding` entries as the keyboard, so a
 *    toolbar click and the keystroke can never disagree about what a command is.
 *  - The toolbar is a plain DOM row appended to the editor host, never inside
 *    ProseMirror's view tree (a foreign child there would break the view).
 *  - Hidden state is a class toggle + persisted via the webview state so it
 *    survives tab switches; the context menu offers "显示编辑工具栏" to re-show.
 */

export interface ToolbarButton {
  /** Unique id, used as the button's aria-label / data-id. */
  id: string;
  label: string;
  /** Shortcut hint shown in the hover tooltip, e.g. "Ctrl+B". */
  hint: string;
  /** Active-state matcher: returns true to render the button pressed. */
  isActive: () => boolean;
  /** Disabled state (e.g. no editor / no selection). */
  isDisabled?: () => boolean;
  /**
   * 文字随状态变化的按钮（缩放百分比就是）：`refresh()` 时用它重写按钮文字与
   * 提示。静态按钮不设，省一次 DOM 写入。
   */
  dynamicLabel?: () => { label: string; hint?: string };
  run: () => void;
}

export interface ToolbarGroup {
  name: string;
  buttons: ToolbarButton[];
}

export interface ToolbarHandle {
  /** The root element, so `main.ts` can append it inside the host. */
  el: HTMLDivElement;
  isVisible(): boolean;
  show(): void;
  hide(): void;
  toggle(): void;
  /** Re-evaluate active/disabled states (called after selection/format change). */
  refresh(): void;
  dispose(): void;
}

const HIDDEN_CLASS = 'mle-tb-hidden';

/**
 * Build the toolbar. `groups` is the full definition; `onHide` lets the caller
 * persist the hidden state.
 */
export function createToolbar(
  groups: ToolbarGroup[],
  onHide: (hidden: boolean) => void,
  initiallyVisible = true,
  hideShortcut = 'Ctrl+Alt+H'
): ToolbarHandle {
  const el = document.createElement('div');
  el.className = 'mle-toolbar';
  if (!initiallyVisible) el.classList.add(HIDDEN_CLASS);

  // 按钮组放在一个居中的内层行里；「隐藏」按钮是行内最后一个按钮。
  const row = document.createElement('div');
  row.className = 'mle-tb-row';

  for (const group of groups) {
    const g = document.createElement('div');
    g.className = 'mle-tb-group';
    for (const btn of group.buttons) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mle-tb-btn';
      b.setAttribute('data-id', btn.id);
      b.setAttribute('aria-label', btn.label);
      b.setAttribute('data-tooltip', `${btn.label}${btn.hint ? ` (${btn.hint})` : ''}`);
      b.textContent = btn.label;
      /**
       * `mousedown` must not steal focus.
       *
       * Pressing a button moves focus out of the contenteditable. ProseMirror's
       * selection is synced from the DOM, so how a command behaves after that
       * depends on the browser and on whether a selection sync ran in between -
       * exactly the kind of thing that shows up as "the button did nothing" on
       * one machine and works on another. Blocking the default keeps focus (and
       * the selection) in the editor; `click` still fires normally.
       *
       * The table controls already do this (`tableControls.ts`); formatting
       * buttons were simply missed.
       */
      b.addEventListener('mousedown', (event) => event.preventDefault());
      b.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (b.classList.contains('is-disabled')) return;
        btn.run();
      });
      g.append(b);
    }
    row.append(g);
  }

  // 最后一个按钮：隐藏编辑工具栏（右键编辑器可重新显示；快捷键可自定义）。
  const hideGroup = document.createElement('div');
  hideGroup.className = 'mle-tb-group';
  const hideBtn = document.createElement('button');
  hideBtn.type = 'button';
  hideBtn.className = 'mle-tb-btn mle-tb-hide';
  hideBtn.setAttribute('data-id', 'hide-toolbar');
  hideBtn.setAttribute('aria-label', '隐藏编辑工具栏');
  // 与格式按钮同一套自绘提示（CSS `::after`），所以这里也走 data-tooltip，
  // 不再用 title——两套提示的来源不同会让出现速度与外观不一致。
  hideBtn.setAttribute(
    'data-tooltip',
    `隐藏编辑工具栏（${hideShortcut ? `${hideShortcut}，` : ''}右键编辑器可重新显示）`
  );
  hideBtn.textContent = '隐藏';
  hideBtn.addEventListener('mousedown', (event) => event.preventDefault());
  hideBtn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    hide();
  });
  hideGroup.append(hideBtn);
  row.append(hideGroup);

  el.append(row);

  // Active/disabled refresh — cheap: only on demand via `refresh()`.
  const refresh = (): void => {
    for (const group of groups) {
      for (const btn of group.buttons) {
        const node = el.querySelector(`[data-id="${btn.id}"]`) as HTMLButtonElement | null;
        if (!node) continue;
        node.classList.toggle('is-active', !!btn.isActive());
        node.classList.toggle('is-disabled', !!btn.isDisabled?.());
        // 动态文字（缩放百分比）：提示也要跟着改，否则悬停写着「110%」而按钮上是 100%。
        if (btn.dynamicLabel) {
          const next = btn.dynamicLabel();
          if (node.textContent !== next.label) node.textContent = next.label;
          const hint = next.hint ?? btn.hint;
          const tooltip = `${next.label}${hint ? ` (${hint})` : ''}`;
          if (node.getAttribute('data-tooltip') !== tooltip) {
            node.setAttribute('data-tooltip', tooltip);
            node.setAttribute('aria-label', next.label);
          }
        }
      }
    }
  };

  const show = (): void => {
    el.classList.remove(HIDDEN_CLASS);
    onHide?.(false);
    refresh();
  };
  const hide = (): void => {
    el.classList.add(HIDDEN_CLASS);
    onHide?.(true);
  };
  const toggle = (): void => {
    if (el.classList.contains(HIDDEN_CLASS)) show();
    else hide();
  };

  refresh();

  return { el, isVisible: () => !el.classList.contains(HIDDEN_CLASS), show, hide, toggle, refresh, dispose: () => el.remove() };
}

export function isToolbarHidden(el: HTMLElement): boolean {
  return el.classList.contains(HIDDEN_CLASS);
}