/** Normalize Office clipboard HTML before ProseMirror parses it. */

export interface PasteTransformResult {
  html: string;
  /** Human-readable problems the user should know about. */
  warnings: string[];
  /** True when nothing was changed, so callers can skip the re-serialize. */
  untouched: boolean;
}

export function transformOfficeHtml(html: string): PasteTransformResult {
  if (!/<table[\s>]/i.test(html)) return { html, warnings: [], untouched: true };

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const warnings: string[] = [];
  let promoted = 0;
  let merges = 0;

  for (const table of Array.from(doc.querySelectorAll('table'))) {
    const rows = Array.from(table.querySelectorAll('tr'));
    if (rows.length === 0) continue;

    const hasHeader = table.querySelector('th') !== null;
    if (!hasHeader) {
      const firstRow = rows[0];
      const cells = Array.from(firstRow.querySelectorAll('td'));
      if (cells.length > 0) {
        for (const cell of cells) {
          const replacement = doc.createElement('th');
          for (const attribute of Array.from(cell.attributes)) {
            replacement.setAttribute(attribute.name, attribute.value);
          }
          replacement.innerHTML = cell.innerHTML;
          cell.replaceWith(replacement);
        }
        promoted += 1;
      }
    }

    for (const cell of Array.from(table.querySelectorAll('td, th'))) {
      for (const name of ['rowspan', 'colspan']) {
        const value = Number(cell.getAttribute(name) ?? '1');
        if (Number.isFinite(value) && value > 1) merges += 1;
      }
    }
  }

  if (merges > 0) {
    warnings.push(
      `检测到 ${merges} 处合并单元格（rowspan/colspan）。GFM 管道表无法表达合并，` +
        '内容已保留但网格被展平，请检查结构。'
    );
  }

  const serialized = `<body>${doc.body.innerHTML}</body>`;
  return {
    html: serialized,
    warnings,
    untouched: promoted === 0 && merges === 0,
  };
}
