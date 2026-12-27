/** Floating form for YAML front-matter metadata (title / author / version / status / reviewer). */
import { META_FIELDS, readMeta, writeMeta, type MetaValues } from './frontmatterForm';

export interface MetaPanelHandle {
  isOpen(): boolean;
  open(): void;
  close(): void;
  toggle(): void;
  refresh(): void;
}

export function createMetaPanel(
  getFrontMatter: () => string | null,
  onSave: (frontMatter: string, created: boolean) => void
): MetaPanelHandle {
  const root = document.createElement('div');
  root.className = 'mle-meta';
  root.hidden = true;

  const head = document.createElement('div');
  head.className = 'mle-meta-head';
  const title = document.createElement('span');
  title.className = 'mle-meta-title';
  title.textContent = '文档属性';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'mle-meta-close';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', '关闭文档属性');
  closeBtn.addEventListener('mousedown', event => event.preventDefault());
  closeBtn.addEventListener('click', () => close());
  head.append(title, closeBtn);

  const form = document.createElement('div');
  form.className = 'mle-meta-form';
  const inputs = new Map<string, HTMLInputElement>();
  for (const field of META_FIELDS) {
    const row = document.createElement('label');
    row.className = 'mle-meta-row';
    const label = document.createElement('span');
    label.className = 'mle-meta-label';
    label.textContent = field.label;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'mle-meta-input';
    input.placeholder = field.placeholder;
    input.setAttribute('data-meta-key', field.key);
    if ('options' in field && field.options) {
      input.setAttribute('list', `mle-meta-${field.key}-list`);
      const datalist = document.createElement('datalist');
      datalist.id = `mle-meta-${field.key}-list`;
      for (const option of field.options) {
        const item = document.createElement('option');
        item.value = option;
        datalist.appendChild(item);
      }
      row.appendChild(datalist);
    }
    row.append(label, input);
    form.appendChild(row);
    inputs.set(field.key, input);
  }

  const hint = document.createElement('div');
  hint.className = 'mle-meta-hint';
  hint.textContent = '未在表单里的其他 front matter 字段会原样保留。';

  const footer = document.createElement('div');
  footer.className = 'mle-meta-foot';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'mle-meta-cancel';
  cancel.textContent = '取消';
  cancel.addEventListener('mousedown', event => event.preventDefault());
  cancel.addEventListener('click', () => close());
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'mle-meta-save';
  save.textContent = '保存';
  save.addEventListener('mousedown', event => event.preventDefault());
  save.addEventListener('click', () => {
    const values = {} as MetaValues;
    for (const field of META_FIELDS) values[field.key] = inputs.get(field.key)?.value ?? '';
    const next = writeMeta(getFrontMatter(), values);
    onSave(next.frontMatter, next.created);
    close();
  });
  footer.append(cancel, save);
  root.append(head, form, hint, footer);
  document.body.appendChild(root);

  const fill = (): void => {
    const values = readMeta(getFrontMatter());
    for (const field of META_FIELDS) {
      const input = inputs.get(field.key);
      if (input) input.value = values[field.key];
    }
  };
  let opened = false;
  function open(): void {
    opened = true;
    root.hidden = false;
    fill();
    inputs.get('title')?.focus();
  }
  function close(): void {
    opened = false;
    root.hidden = true;
  }
  return {
    isOpen: () => opened,
    open,
    close,
    toggle: () => (opened ? close() : open()),
    refresh: () => {
      if (opened) fill();
    },
  };
}
