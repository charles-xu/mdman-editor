/**
 * Toggle a class on each table wrapper when its table is wider than the viewport
 * so CSS can switch between sticky headers (fit) and horizontal scrolling (wide).
 *
 * Measure all wrappers first, then apply classes: writing a class changes styles
 * and reading the next wrapper's width afterwards would force another layout pass.
 */
export function syncTableLayout(host: HTMLElement): void {
  const wrappers = [...host.querySelectorAll<HTMLElement>('.tableWrapper')];
  if (wrappers.length === 0) return;
  const overflowing = wrappers.map(wrapper => {
    const table = wrapper.querySelector('table');
    return table ? table.scrollWidth > wrapper.clientWidth + 1 : null;
  });
  wrappers.forEach((wrapper, index) => {
    const next = overflowing[index];
    if (next !== null) wrapper.classList.toggle('is-table-overflowing', next);
  });
}
