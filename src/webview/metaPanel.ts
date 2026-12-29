/** Floating form for YAML front-matter metadata (title / author / version / status / reviewer). */
import { button, el } from './dom';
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
  const root = el('div', 'mle-meta');
  root.hidden = true;

  const head = el('div', 'mle-meta-head');
  const closeBtn = button('mle-meta-close', '×', () => close());
  closeBtn.setAttribute('aria-label', '关闭文档属性');
  closeBtn.addEventListener('mousedown', event => event.preventDefault());
  head.append(el('span', 'mle-meta-title', '文档属性'), closeBtn);

  const form = el('div', 'mle-meta-form');
  const inputs = new Map<string, HTMLInputElement>();
  for (const field of META_FIELDS) {
    const row = el('label', 'mle-meta-row');
    const input = el('input', 'mle-meta-input');
    input.type = 'text';
    input.placeholder = field.placeholder;
    input.setAttribute('data-meta-key', field.key);
    if ('options' in field && field.options) {
      input.setAttribute('list', `mle-meta-${field.key}-list`);
      const datalist = el('datalist');
      datalist.id = `mle-meta-${field.key}-list`;
      for (const option of field.options) {
        const item = el('option');
        item.value = option;
        datalist.appendChild(item);
      }
      row.appendChild(datalist);
    }
    row.append(el('span', 'mle-meta-label', field.label), input);
    form.appendChild(row);
    inputs.set(field.key, input);
  }

  const footer = el('div', 'mle-meta-foot');
  const cancel = button('mle-meta-cancel', '取消', () => close());
  const save = button('mle-meta-save', '保存', () => {
    const values = {} as MetaValues;
    for (const field of META_FIELDS) values[field.key] = inputs.get(field.key)?.value ?? '';
    const next = writeMeta(getFrontMatter(), values);
    onSave(next.frontMatter, next.created);
    close();
  });
  for (const node of [cancel, save]) {
    node.addEventListener('mousedown', event => event.preventDefault());
  }
  footer.append(cancel, save);
  root.append(
    head,
    form,
    el('div', 'mle-meta-hint', '未在表单里的其他 front matter 字段会原样保留。'),
    footer
  );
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
