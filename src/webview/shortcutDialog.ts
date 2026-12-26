/**
 * 快捷键设置面板：列出全部可绑定动作，点输入框后直接按下新组合键即可修改。
 *
 * 只负责收集「与默认不同」的覆盖项（动作 ID → 组合键；空 = 禁用），保存时交给
 * 宿主写入 `mdman.shortcuts`。真正的键位校验 / 去重在 shortcuts.ts 的
 * `configureShortcuts` 里再做一遍，面板这边的重复检查只是即时提示。
 */
import { SHIFTED_BASE, SHORTCUT_BINDINGS, bindingId, isReservedShortcut, normalizeShortcut, shortcutLabelFor, type Binding } from './shortcuts';

let closeActive: (() => void) | null = null;

export function closeShortcutDialog(): void {
  closeActive?.();
}

export function shortcutDialogOpen(): boolean {
  return Boolean(document.querySelector('.mle-shortcut-backdrop'));
}

function isPureModifier(key: string): boolean {
  return key === 'Shift' || key === 'Control' || key === 'Meta' || key === 'Alt' || key === 'CapsLock';
}

function chordFromEvent(event: KeyboardEvent): string {
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  const key = SHIFTED_BASE[event.key] ?? event.key;
  let base: string;
  if (key === 'ArrowUp') base = '↑';
  else if (key === 'ArrowDown') base = '↓';
  else if (key === 'ArrowLeft') base = '←';
  else if (key === 'ArrowRight') base = '→';
  else if (key === ' ') base = 'Space';
  else if (key.length === 1) base = key.toUpperCase();
  else base = key;
  parts.push(base);
  return parts.join('+');
}

export function openShortcutDialog(onSave: (shortcuts: Record<string, string>) => void): void {
  closeActive?.();

  const backdrop = document.createElement('div');
  backdrop.className = 'mle-shortcut-backdrop';
  const panel = document.createElement('div');
  panel.className = 'mle-shortcut-dialog';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', '快捷键设置');

  const header = document.createElement('div');
  header.className = 'mle-shortcut-head';
  const title = document.createElement('h2');
  title.textContent = '快捷键设置';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'mle-shortcut-close';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', '关闭');
  header.append(title, closeBtn);

  const hint = document.createElement('p');
  hint.className = 'mle-shortcut-hint';
  hint.textContent = '点输入框后直接按下新组合键；Backspace / Delete 清空 = 禁用该快捷键；Esc 关闭。重复的键位无法保存。';

  const list = document.createElement('div');
  list.className = 'mle-shortcut-list';
  const error = document.createElement('span');
  error.className = 'mle-shortcut-error';
  error.setAttribute('role', 'alert');
  const inputs = new Map<string, { input: HTMLInputElement; binding: Binding }>();

  for (const binding of SHORTCUT_BINDINGS) {
    const id = bindingId(binding);
    const row = document.createElement('div');
    row.className = 'mle-shortcut-row';
    const label = document.createElement('span');
    label.className = 'mle-shortcut-label';
    label.textContent = binding.label;
    const input = document.createElement('input');
    input.type = 'text';
    input.readOnly = true;
    input.className = 'mle-shortcut-input';
    input.dataset.shortcutId = id;
    input.setAttribute('aria-label', `${binding.label} 快捷键`);
    input.value = shortcutLabelFor(binding);
    input.addEventListener('keydown', event => {
      event.stopPropagation();
      if (isPureModifier(event.key)) {
        event.preventDefault();
        return;
      }
      if (event.key === 'Tab') return;
      event.preventDefault();
      if (event.key === 'Escape') {
        close();
        return;
      }
      if ((event.key === 'Backspace' || event.key === 'Delete') &&
          !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        input.value = '';
        error.textContent = '';
        return;
      }
      input.value = chordFromEvent(event);
      error.textContent = '';
    });
    input.addEventListener('focus', () => input.select());
    row.append(label, input);
    list.append(row);
    inputs.set(id, { input, binding });
  }

  const footer = document.createElement('div');
  footer.className = 'mle-shortcut-foot';
  const spacer = document.createElement('span');
  spacer.className = 'mle-shortcut-spacer';
  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'mle-shortcut-reset';
  resetBtn.textContent = '恢复默认';
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'mle-shortcut-cancel';
  cancelBtn.textContent = '取消';
  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'mle-shortcut-save';
  saveBtn.textContent = '保存';
  footer.append(error, spacer, resetBtn, cancelBtn, saveBtn);

  panel.append(header, hint, list, footer);
  backdrop.append(panel);
  document.body.append(backdrop);

  let disposed = false;
  const onBackdropMouseDown = (event: MouseEvent): void => {
    if (event.target === backdrop) close();
  };
  const onDocKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && event.target !== panel && !panel.contains(event.target as Node)) {
      event.preventDefault();
      close();
    }
  };
  function close(): void {
    if (disposed) return;
    disposed = true;
    backdrop.remove();
    document.removeEventListener('keydown', onDocKeyDown, true);
    if (closeActive === close) closeActive = null;
  }
  closeActive = close;
  backdrop.addEventListener('mousedown', onBackdropMouseDown);
  document.addEventListener('keydown', onDocKeyDown, true);
  closeBtn.addEventListener('click', close);
  cancelBtn.addEventListener('click', close);

  resetBtn.addEventListener('click', () => {
    for (const { input, binding } of inputs.values()) input.value = binding.shortcut;
    error.textContent = '';
  });

  saveBtn.addEventListener('click', () => {
    const overrides: Record<string, string> = {};
    const used = new Map<string, string>();
    for (const [id, { input, binding }] of inputs) {
      const raw = input.value.trim();
      const canonical = normalizeShortcut(raw);
      if (canonical === null) {
        error.textContent = `无法识别的快捷键：${raw}`;
        input.focus();
        return;
      }
      if (canonical !== '') {
        const ownDefault = canonical === binding.keys;
        if (!ownDefault && isReservedShortcut(canonical)) {
          error.textContent = `快捷键「${raw}」与系统 / 编辑器默认快捷键冲突（复制、粘贴、替换、保存等），请换一个`;
          input.focus();
          return;
        }
        const other = used.get(canonical);
        if (other) {
          error.textContent = `快捷键「${raw}」重复：${other} 与 ${binding.label}`;
          input.focus();
          return;
        }
        used.set(canonical, binding.label);
      }
      if (canonical === binding.keys) continue; // 与默认一致，不写进覆盖项
      overrides[id] = canonical === '' ? '' : raw;
    }
    close();
    onSave(overrides);
  });

  // 面板里任意输入框自动聚焦第一个，键盘用户可以直接开始改。
  const first = list.querySelector('input') as HTMLInputElement | null;
  first?.focus();
}
