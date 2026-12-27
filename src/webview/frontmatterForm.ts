/** Read/update the five design-doc metadata fields in YAML front matter. */
export const META_FIELDS = [
  { key: 'title', label: '标题', placeholder: '文档标题' },
  { key: 'author', label: '作者', placeholder: '作者 / 负责人' },
  { key: 'version', label: '版本', placeholder: 'v1.0' },
  { key: 'status', label: '状态', placeholder: '草稿 / 评审中 / 已发布', options: ['草稿', '评审中', '已发布', '已归档'] },
  { key: 'reviewer', label: '评审人', placeholder: '评审人' },
] as const;

export type MetaKey = (typeof META_FIELDS)[number]['key'];
export type MetaValues = Record<MetaKey, string>;

const EMPTY: MetaValues = { title: '', author: '', version: '', status: '', reviewer: '' };

function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) return value.slice(1, -1);
  }
  return value;
}

function quoteIfNeeded(value: string): string {
  if (value === '') return '';
  if (/[:#\[\]{},&*!|>'"%@`]/.test(value) || /^\s|\s$/.test(value)) return JSON.stringify(value);
  return value;
}

export function readMeta(frontMatter: string | null): MetaValues {
  const values: MetaValues = { ...EMPTY };
  if (!frontMatter) return values;
  for (const line of frontMatter.split(/\r?\n/)) {
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase() as MetaKey;
    if (key in values) values[key] = unquote(match[2].trim());
  }
  return values;
}

export function writeMeta(
  frontMatter: string | null,
  values: MetaValues
): { frontMatter: string; created: boolean } {
  const nl = frontMatter?.includes('\r\n') ? '\r\n' : '\n';
  if (frontMatter === null) {
    const lines: string[] = [];
    for (const field of META_FIELDS) {
      const value = values[field.key].trim();
      if (value) lines.push(`${field.key}: ${quoteIfNeeded(value)}`);
    }
    return {
      frontMatter: `---${nl}${lines.length ? `${lines.join(nl)}${nl}` : ''}---${nl}`,
      created: true,
    };
  }
  const lines = frontMatter.split(/\r?\n/);
  // Locate the closing delimiter line (last line equal to the opener before trailing empty).
  let closing = -1;
  for (let i = lines.length - 1; i >= 1; i -= 1) {
    const trimmed = lines[i].trim();
    if (trimmed === '---' || trimmed === '~~~' || trimmed === '...') {
      closing = i;
      break;
    }
  }
  if (closing < 0) return { frontMatter, created: false };

  const remaining = new Set<MetaKey>(META_FIELDS.map(field => field.key));
  for (let i = 1; i < closing; i += 1) {
    const match = /^([A-Za-z0-9_-]+)\s*:/.exec(lines[i]);
    if (!match) continue;
    const key = match[1].toLowerCase() as MetaKey;
    if (!remaining.has(key)) continue;
    remaining.delete(key);
    const value = values[key].trim();
    lines[i] = `${key}:${value ? ` ${quoteIfNeeded(value)}` : ''}`;
  }
  const appended: string[] = [];
  for (const field of META_FIELDS) {
    if (!remaining.has(field.key)) continue;
    const value = values[field.key].trim();
    if (value) appended.push(`${field.key}: ${quoteIfNeeded(value)}`);
  }
  lines.splice(closing, 0, ...appended);
  return { frontMatter: lines.join(nl), created: false };
}
