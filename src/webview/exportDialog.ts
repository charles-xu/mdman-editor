/**
 * The "导出为 Word" dialog, rendered inside the editor webview.
 *
 * Two shapes, decided by the host:
 *   - ready    -> the form (template / 输出位置) + 导出;
 *   - blocked  -> an install prompt only. A selectable form whose submit button
 *                 cannot do anything is worse than telling the user what to
 *                 install, so the form is not rendered at all in that case.
 *
 * Deliberately two fields, not six. 章节编号跟随文档自己的标题编号开关（工具栏
 * 「编号」或 mdman.headingNumbering），不在对话框里另问一次；目录 / 页面 /
 * 页边距 live in settings: putting them here made the dialog look like the
 * settings page, which is the confusion this dialog was built to remove.
 *
 * Three views, chosen by the host's state: the form, the 新建模板 step, and the
 * blocked prompt. The 新建模板 step exists because asking for the name with
 * `window.showInputBox` put the field at the TOP of the window while this dialog
 * sat in the middle of the editor - the user's complaint was that the field
 * jumps away.
 *
 * Form values are read through `refs`, never by querying the document: during
 * construction the nodes are not attached yet, and a `querySelector` there
 * silently returns null and drops the user's selection.
 */
import type {
  ExportBlocker,
  ExportDialogState,
  ExportDialogValues,
  ExportNewTemplateDraft,
} from '../shared/protocol';

export interface ExportDialogBridge {
  browse(): void;
  newTemplate(): void;
  newTemplatePick(): void;
  newTemplateCreate(name: string, sourcePath: string, scope: 'global' | 'project'): void;
  newTemplateBack(): void;
  abort(): void;
  deleteTemplate(key: string): void;
  submit(values: ExportDialogValues): void;
  cancel(): void;
  openSettings(): void;
}

interface Refs {
  template: HTMLSelectElement;
  output: HTMLInputElement;
  remove: HTMLButtonElement;
}

let backdrop: HTMLDivElement | null = null;
let dialog: HTMLDivElement | null = null;
let body: HTMLDivElement | null = null;
let foot: HTMLDivElement | null = null;
let refs: Refs | null = null;
let statusEl: HTMLElement | null = null;
let goEl: HTMLButtonElement | null = null;
let bridge: ExportDialogBridge | null = null;
let state: ExportDialogState | null = null;
/**
 * The form as the user left it when the 新建模板 step took over. Without this,
 * coming back from the step would rebuild the form from the host's state and
 * silently drop the path they typed or the template they picked.
 */
let formSnapshot: ExportDialogValues | null = null;
/** Busy feedback: the stage the host reported, plus a locally ticked timer. */
let busyStage = '';
let busyStarted = 0;
let busyTimer: ReturnType<typeof setInterval> | null = null;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string | null,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function exportDialogOpen(): boolean {
  return Boolean(backdrop?.isConnected);
}

function collect(): ExportDialogValues {
  if (!refs) {
    // The step / blocked views have no form nodes: hand back the snapshot the
    // form left behind, never the host's defaults - that is how a 返回 wipes
    // what the user typed.
    return (
      formSnapshot ?? {
        templateKey: state?.lastTemplate ?? null,
        outputPath: state?.outputPath ?? '',
      }
    );
  }
  const values: ExportDialogValues = {
    templateKey: refs.template.value === '' ? null : refs.template.value,
    outputPath: refs.output.value.trim(),
  };
  formSnapshot = values;
  return values;
}

function templateOptionLabel(key: string): string {
  const found = state?.templates.find(item => item.key === key);
  if (!found) return key;
  const where = found.scope === 'global' ? '全局' : '项目';
  return found.furniture.length > 0
    ? `${found.name}（${where} · 含${found.furniture.join(' / ')}）`
    : `${found.name}（${where} · 仅字体版式）`;
}

/* ------------------------------------------------------ the 新建模板 step */

/**
 * Name the new template IN the dialog.
 *
 * The old flow was showOpenDialog -> showInputBox. The input box renders at the
 * top of the window (quick-input position), the dialog sits in the middle of
 * the editor, so the field the user must type into appears somewhere they have
 * to hunt for. This step replaces the form in place instead.
 */
function renderNewTemplate(draft: ExportNewTemplateDraft): void {
  if (!body || !foot) return;
  refs = null;
  goEl = null;

  const source = el('div', 'mle-dlg-field');
  const sourceHead = el('div', 'mle-dlg-field-head');
  sourceHead.append(el('span', 'mle-dlg-field-label', '源文件'));
  const repick = el('button', 'mle-dlg-btn', '重新选择…');
  repick.type = 'button';
  repick.title = '换一个 Word 作为样板';
  repick.addEventListener('click', () => bridge?.newTemplatePick());
  sourceHead.append(repick);
  const sourcePath = el('div', 'mle-dlg-path');
  sourcePath.textContent = draft.sourcePath;
  sourcePath.title = draft.sourcePath;
  source.append(sourceHead, sourcePath);

  const nameField = el('div', 'mle-dlg-field');
  const nameHead = el('div', 'mle-dlg-field-head');
  nameHead.append(el('span', 'mle-dlg-field-label', '模板名称'));
  const name = el('input');
  name.type = 'text';
  name.spellcheck = false;
  name.setAttribute('data-field', 'newTemplate');
  name.setAttribute('aria-label', '模板名称');
  name.value = draft.suggestedName;
  nameField.append(nameHead, name);
  nameField.append(
    el('div', 'mle-dlg-field-note', '会成为模板库里的文件名；导出时选它就套用这套字体、版式与页眉页脚。')
  );

  /**
   * 保存到哪：明确问一次，默认「全局」。
   *
   * 全局库和项目库的区别对用户是真实的选择（前者所有项目共用，后者随仓库
   * 提交给团队），默认落哪儿都不能替用户决定，也不能事后才让他发现模板
   * 「跑到别的项目里去了」。没有工作区时项目库这一项就不出现。
   */
  const scopeField = el('div', 'mle-dlg-field');
  const scopeHead = el('div', 'mle-dlg-field-head');
  scopeHead.append(el('span', 'mle-dlg-field-label', '保存到'));
  scopeField.append(scopeHead);
  const scopeRow = el('div', 'mle-dlg-inline');
  const scopeName = `mle-template-scope-${Math.random().toString(36).slice(2, 8)}`;
  // Reserve the fallback BEFORE the radios are built: forcing it afterwards
  // would leave the disabled 项目 radio drawn as checked while the value
  // actually submitted is 全局.
  const projectAvailable = Boolean(state?.projectTemplateFolder);
  let scopeChoice: 'global' | 'project' =
    projectAvailable || draft.scope === 'global' ? draft.scope : 'global';
  const makeScope = (
    value: 'global' | 'project',
    label: string,
    hint: string,
    disabled: boolean
  ): HTMLLabelElement => {
    const radio = el('input');
    radio.type = 'radio';
    radio.name = scopeName;
    radio.value = value;
    radio.setAttribute('data-field', `scope-${value}`);
    radio.checked = scopeChoice === value;
    radio.disabled = disabled;
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      scopeChoice = value;
      hintEl.textContent = currentHint();
    });
    const wrap = el('label', 'mle-dlg-check', label);
    wrap.prepend(radio);
    wrap.title = hint;
    return wrap;
  };
  const currentHint = (): string =>
    scopeChoice === 'project'
      ? `项目库：${state?.projectTemplateFolder ?? ''}（随仓库提交给团队）`
      : `全局库：${state?.templateFolder ?? ''}（所有项目共用）`;
  const globalRadio = makeScope('global', '全局', '所有项目共用，推荐', false);
  const projectRadio = makeScope(
    'project',
    '项目',
    projectAvailable ? '只属于当前工作区，可随仓库提交' : '当前没有打开工作区',
    !projectAvailable
  );
  scopeRow.append(globalRadio, projectRadio);
  const hintEl = el('div', 'mle-dlg-field-hint', currentHint());
  hintEl.setAttribute('data-field', 'scopeHint');
  scopeField.append(scopeRow, hintEl);

  if (draft.error) {
    const error = el('div', 'mle-dlg-field-error', draft.error);
    error.setAttribute('data-field', 'newTemplateError');
    nameField.append(error);
  }

  body.replaceChildren(source, nameField, scopeField);

  const back = el('button', 'mle-dlg-btn', '返回');
  back.type = 'button';
  back.addEventListener('click', () => {
    bridge?.newTemplateBack();
    // Leave the step locally as well: waiting for the host to push a state
    // without `newTemplate` would keep `exportDialogNewTemplateStep()` true
    // even though the form is already back on screen.
    if (state) state = { ...state, newTemplate: undefined };
    renderForm(collect());
    formSnapshot = null;
  });
  const create = el('button', 'mle-dlg-btn is-primary', '创建模板');
  create.type = 'button';
  const commit = (): void => {
    const trimmed = name.value.trim();
    if (!trimmed) {
      showStepError(nameField, '名称不能为空。');
      name.focus();
      return;
    }
    create.setAttribute('disabled', 'disabled');
    setStatus('正在抽取模板…', 'busy');
    bridge?.newTemplateCreate(trimmed, draft.sourcePath, scopeChoice);
  };
  create.addEventListener('click', commit);
  name.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    }
  });
  goEl = create;

  statusEl = statusEl ?? el('div', 'mle-dlg-status');
  foot.replaceChildren(statusEl, back, create);
  if (draft.error) setStatus(draft.error, 'error');
  // The whole point of this step: focus lands on the field, in the dialog,
  // where the user just clicked. Select the prefill so typing replaces it.
  name.focus();
  name.select();
}

/** Inline validation message for the step; the host still has the final say. */
function showStepError(field: HTMLElement, message: string): void {
  let node = field.querySelector<HTMLElement>('[data-field="newTemplateError"]');
  if (!node) {
    node = el('div', 'mle-dlg-field-error');
    node.setAttribute('data-field', 'newTemplateError');
    field.append(node);
  }
  node.textContent = message;
}

/* ------------------------------------------------------------- blocked view */

function renderBlocked(blocked: ExportBlocker): void {
  if (!body || !foot) return;
  refs = null;
  goEl = null;

  const panel = el('div', 'mle-dlg-block');
  panel.append(el('div', 'mle-dlg-block-title', `⚠ ${blocked.title}`));
  for (const line of blocked.detail.split('\n')) {
    panel.append(el('p', 'mle-dlg-block-detail', line));
  }

  if (blocked.command) {
    const code = el('div', 'mle-dlg-block-code');
    code.append(el('code', null, blocked.command));
    const copy = el('button', 'mle-dlg-btn', '复制命令');
    copy.type = 'button';
    copy.addEventListener('click', () => {
      void navigator.clipboard?.writeText(blocked.command ?? '');
      copy.textContent = '已复制';
      setTimeout(() => {
        copy.textContent = '复制命令';
      }, 1600);
    });
    const actions = el('div', 'mle-dlg-block-actions');
    actions.append(code, copy);
    panel.append(actions);
  }

  if (blocked.url) {
    const line = el('p', 'mle-dlg-block-detail', '官方安装页：');
    line.append(el('code', null, blocked.url));
    panel.append(line);
  }

  if (blocked.setting) {
    const line = el('p', 'mle-dlg-block-detail', '相关设置：');
    line.append(el('code', null, blocked.setting));
    panel.append(line);
  }

  panel.append(
    el(
      'p',
      'mle-dlg-block-detail',
      blocked.command
        ? '装好后重新右键导出即可（若刚装完，可能要重开一次 VS Code 才能刷新 PATH）。'
        : '改好后重新右键导出即可。'
    )
  );

  body.replaceChildren(panel);

  statusEl = el('div', 'mle-dlg-status');
  const settings = blocked.setting ? el('button', 'mle-dlg-btn', '打开设置') : null;
  settings?.addEventListener('click', () => bridge?.openSettings());
  const ok = el('button', 'mle-dlg-btn is-primary', '知道了');
  ok.type = 'button';
  ok.addEventListener('click', () => {
    bridge?.cancel();
    destroy();
  });
  foot.replaceChildren(statusEl, ...(settings ? [settings] : []), ok);
  ok.focus();
}

/* ----------------------------------------------------------------- the form */

/**
 * Build the form for `values`. `values` is explicit rather than read back from
 * the DOM so a template-library refresh cannot lose what the user picked.
 */
function renderForm(values: ExportDialogValues): void {
  if (!body || !foot) return;
  const templates = state?.templates ?? [];

  // --- 模板 ---------------------------------------------------------------
  const templateRow = el('div', 'mle-dlg-inline');
  const template = el('select', 'mle-dlg-input');
  template.setAttribute('data-field', 'template');
  template.setAttribute('aria-label', '模板');
  const none = el('option');
  none.value = '';
  none.textContent = '不使用模板（Word 默认样式，无页眉页脚）';
  template.append(none);
  for (const item of templates) {
    const option = el('option');
    option.value = item.key;
    option.textContent = templateOptionLabel(item.key);
    option.title = item.profilePath;
    template.append(option);
  }
  // A template that no longer exists falls back to "none" instead of silently
  // substituting a different style.
  template.value =
    values.templateKey && templates.some(t => t.key === values.templateKey) ? values.templateKey : '';
  templateRow.append(template);

  const create = el('button', 'mle-dlg-btn', '新建…');
  create.type = 'button';
  create.title = '从一个带页眉页脚的 Word 里抽一个新模板';
  create.addEventListener('click', () => {
    collect();
    bridge?.newTemplate();
  });
  templateRow.append(create);

  const remove = el('button', 'mle-dlg-btn is-danger', '删除');
  remove.type = 'button';
  remove.disabled = !values.templateKey;
  remove.title = '删除当前选中的模板';
  remove.addEventListener('click', () => {
    const key = refs?.template.value || '';
    if (key) bridge?.deleteTemplate(key);
  });
  template.addEventListener('change', () => {
    if (refs) refs.remove.disabled = refs.template.value === '';
  });
  templateRow.append(remove);

  const templateField = el('div', 'mle-dlg-field');
  const templateHead = el('div', 'mle-dlg-field-head');
  templateHead.append(el('span', 'mle-dlg-field-label', '模板'));
  templateField.append(templateHead, templateRow);
  // 两套库并存时，「模板从哪来」必须说清楚：同一个模板名在两套库里是两份文件，
  // 下拉项里已经标了「全局 / 项目」，这里再把两个目录摊开。
  const libraryHint = el(
    'div',
    'mle-dlg-field-note',
    state?.projectTemplateFolder
      ? `项目库优先于全局库 · 全局：${state.templateFolder} · 项目：${state.projectTemplateFolder}`
      : `全局库：${state?.templateFolder ?? '（未配置）'}`
  );
  libraryHint.setAttribute('data-field', 'templateLibraries');
  templateField.append(libraryHint);
  if ((state?.shadowedTemplates ?? []).length > 0) {
    templateField.append(
      el(
        'div',
        'mle-dlg-field-note',
        `全局库里同名但未列出（项目库优先）：${(state?.shadowedTemplates ?? []).join('、')}`
      )
    );
  }

  // --- 输出 ---------------------------------------------------------------
  const output = el('input', 'mle-dlg-input');
  output.type = 'text';
  output.spellcheck = false;
  output.setAttribute('data-field', 'output');
  output.value = values.outputPath;
  const browse = el('button', 'mle-dlg-btn', '浏览…');
  browse.type = 'button';
  browse.addEventListener('click', () => bridge?.browse());
  const outputRow = el('div', 'mle-dlg-inline');
  outputRow.append(output, browse);
  const outputField = el('div', 'mle-dlg-field');
  const outputHead = el('div', 'mle-dlg-field-head');
  outputHead.append(el('span', 'mle-dlg-field-label', '输出到'));
  outputField.append(outputHead, outputRow);

  body.replaceChildren(templateField, outputField);
  refs = { template, output, remove };

  const cancel = el('button', 'mle-dlg-btn', '取消');
  cancel.type = 'button';
  cancel.addEventListener('click', () => {
    bridge?.cancel();
    destroy();
  });
  const go = el('button', 'mle-dlg-btn is-primary', '导出');
  go.type = 'button';
  go.addEventListener('click', () => {
    const picked = collect();
    if (!picked.outputPath) {
      setStatus('请填写输出文件路径。', 'error');
      return;
    }
    // setBusy(true) swaps the footer for the ticking status + 中止, so the
    // submit must not leave a stale "正在导出…" behind.
    setBusy(true);
    bridge?.submit(picked);
  });
  statusEl = statusEl ?? el('div', 'mle-dlg-status');
  foot.replaceChildren(statusEl, cancel, go);
  goEl = go;
}

/* -------------------------------------------------------------- plumbing */

function setStatus(text: string, kind: '' | 'error' | 'busy'): void {
  if (!statusEl) return;
  statusEl.textContent = text;
  statusEl.classList.toggle('is-error', kind === 'error');
  statusEl.classList.toggle('is-busy', kind === 'busy');
}

/**
 * Busy feedback lives in the dialog, not only in the corner notification.
 *
 * A DOCX export runs pandoc plus headless-Chrome mermaid rendering: measured
 * 10s for one small diagram, tens of seconds for a real document. With a static
 * "正在导出…" and every control greyed out, that reads as hung. The ticking
 * seconds plus the current stage are what say "still working", and 中止 makes
 * the wait escapable.
 */
function renderBusyFoot(): void {
  if (!foot) return;
  statusEl = statusEl ?? el('div', 'mle-dlg-status');
  const stop = el('button', 'mle-dlg-btn is-danger', '中止');
  stop.type = 'button';
  stop.setAttribute('data-role', 'abort');
  stop.title = '终止正在运行的导出';
  stop.addEventListener('click', () => {
    stop.setAttribute('disabled', 'disabled');
    setStatus('正在中止…', 'busy');
    bridge?.abort();
  });
  foot.replaceChildren(statusEl, stop);
  tickBusy();
  if (busyTimer) clearInterval(busyTimer);
  busyTimer = setInterval(tickBusy, 1000);
}

function tickBusy(): void {
  if (!statusEl || !busyStarted) return;
  const seconds = Math.round((Date.now() - busyStarted) / 1000);
  // The stage is only worth showing when it says more than "exporting".
  const stage = busyStage && busyStage !== '正在导出…' ? ` · ${busyStage}` : '';
  setStatus(`正在导出… ${seconds}s${stage}`, 'busy');
}

function stopBusyTimer(): void {
  if (busyTimer) clearInterval(busyTimer);
  busyTimer = null;
  busyStarted = 0;
  busyStage = '';
}

function setBusy(busy: boolean): void {
  if (!backdrop) return;
  backdrop.classList.toggle('is-busy', busy);
  if (busy) {
    busyStarted = Date.now();
    renderBusyFoot();
  } else {
    stopBusyTimer();
    // Put the normal footer back; it is rebuilt from the current view.
    if (state?.blocked) renderBlocked(state.blocked);
    else if (state?.newTemplate) renderNewTemplate(state.newTemplate);
    else renderForm(collect());
  }
  const controls = backdrop.querySelectorAll<HTMLElement>('select, input');
  for (const node of controls) {
    if (busy) node.setAttribute('disabled', 'disabled');
    else node.removeAttribute('disabled');
  }
}

function destroy(): void {
  stopBusyTimer();
  backdrop?.remove();
  backdrop = null;
  dialog = null;
  body = null;
  foot = null;
  refs = null;
  statusEl = null;
  goEl = null;
  bridge = null;
  state = null;
  formSnapshot = null;
}

/** Focus trap must not land on a disabled control. */
function isReachable(node: HTMLElement): boolean {
  return !node.hasAttribute('disabled');
}

function fromState(s: ExportDialogState): ExportDialogValues {
  return { templateKey: s.lastTemplate, outputPath: s.outputPath };
}

export function openExportDialog(next: ExportDialogState, handler: ExportDialogBridge): void {
  destroy();
  state = next;
  bridge = handler;

  backdrop = el('div', 'mle-dlg-backdrop');
  dialog = el('div', 'mle-dlg');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');

  const head = el('div', 'mle-dlg-head');
  head.append(el('span', 'mle-dlg-title', '导出为 Word'));
  head.append(el('span', 'mle-dlg-file', next.fileName));
  const x = el('button', 'mle-dlg-x', '×');
  x.type = 'button';
  x.title = '关闭（Esc）';
  x.addEventListener('click', () => {
    bridge?.cancel();
    destroy();
  });
  head.append(x);

  body = el('div', 'mle-dlg-body');
  foot = el('div', 'mle-dlg-foot');
  statusEl = el('div', 'mle-dlg-status');
  dialog.append(head, body, foot);
  backdrop.append(dialog);
  document.body.append(backdrop);

  if (next.blocked) renderBlocked(next.blocked);
  else if (next.newTemplate) renderNewTemplate(next.newTemplate);
  else renderForm(fromState(next));
  if (next.notice) setStatus(next.notice, 'error');

  const shell = backdrop;
  shell.addEventListener('mousedown', event => {
    if (event.target === shell) {
      if (shell.classList.contains('is-busy')) return;
      bridge?.cancel();
      destroy();
    }
  });
  shell.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      // Mid-export, Esc means "stop this", not "hide the evidence". The dialog
      // stays up so the user sees the abort land.
      if (backdrop?.classList.contains('is-busy')) {
        const stop = foot?.querySelector<HTMLElement>('[data-role="abort"]');
        stop?.click();
        return;
      }
      bridge?.cancel();
      destroy();
      return;
    }
    if (event.key === 'Enter' && (event.target as HTMLElement | null)?.tagName !== 'BUTTON') {
      event.preventDefault();
      goEl?.click();
      return;
    }
    if (event.key !== 'Tab' || !dialog) return;
    const items = Array.from(dialog.querySelectorAll<HTMLElement>('button, select, input')).filter(isReachable);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const activeNode = document.activeElement as HTMLElement | null;
    if (!activeNode || !dialog.contains(activeNode)) {
      event.preventDefault();
      first.focus();
      return;
    }
    if (event.shiftKey && activeNode === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && activeNode === last) {
      event.preventDefault();
      first.focus();
    }
  });

  if (!next.blocked && !next.newTemplate) refs?.template.focus();
}

/**
 * Refresh after the host changed the template library or the dialog step.
 *
 * `revision` is what distinguishes the two cases: a plain refresh must preserve
 * the user's edits, but "I just created a template for you" is a deliberate
 * re-selection and must actually show up - otherwise 新建 looks like it did
 * nothing.
 */
export function updateExportDialog(next: ExportDialogState): void {
  if (!backdrop) {
    openExportDialog(next, bridge ?? noopBridge());
    return;
  }
  const wasBlocked = Boolean(state?.blocked);
  const hostChangedSelection = next.revision !== (state?.revision ?? 0);
  const keep = wasBlocked || hostChangedSelection ? fromState(next) : collect();
  state = next;

  if (next.blocked) {
    renderBlocked(next.blocked);
  } else if (next.newTemplate) {
    // Entering the step keeps the form exactly as it was; `collect()` already
    // snapshotted it on the way in.
    renderNewTemplate(next.newTemplate);
  } else {
    const stillThere = keep.templateKey && next.templates.some(t => t.key === keep.templateKey);
    renderForm({ ...keep, templateKey: stillThere ? keep.templateKey : null });
    formSnapshot = null;
  }
  if (next.notice) setStatus(next.notice, 'error');
}

function noopBridge(): ExportDialogBridge {
  return {
    browse() {},
    newTemplate() {},
    newTemplatePick() {},
    newTemplateCreate() {},
    newTemplateBack() {},
    abort() {},
    deleteTemplate() {},
    submit() {},
    cancel() {},
    openSettings() {},
  };
}

export function setExportDialogBusy(busy: boolean, label?: string): void {
  if (!backdrop) return;
  if (label) busyStage = label;
  setBusy(busy);
  if (!busy) setStatus('', '');
}

/** Stage change while busy: the ticking timer re-renders it into the status. */
export function setExportDialogProgress(label: string): void {
  busyStage = label;
  if (backdrop?.classList.contains('is-busy')) tickBusy();
}

export function reportExportDialog(ok: boolean, message?: string): void {
  if (!backdrop) return;
  setBusy(false);
  if (ok) {
    destroy();
    return;
  }
  setStatus(message || '导出失败，请查看通知。', 'error');
}

/** Test seam: the values the form currently holds. */
export function exportDialogValues(): ExportDialogValues {
  return collect();
}

/** Test seam: which shape is on screen. */
export function exportDialogBlocked(): boolean {
  return Boolean(state?.blocked);
}

/** Test seam: is the 新建模板 step showing? */
export function exportDialogNewTemplateStep(): boolean {
  return Boolean(state?.newTemplate) && !state?.blocked;
}
