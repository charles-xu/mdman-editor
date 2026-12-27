/**
 * Toggle a class on each table wrapper when its table is wider than the viewport
 * so CSS can switch between sticky headers (fit) and horizontal scrolling (wide).
 */
export function syncTableLayout(host: HTMLElement): void {
  for (const wrapper of host.querySelectorAll<HTMLElement>('.tableWrapper')) {
    const table = wrapper.querySelector('table');
    if (!table) continue;
    const overflowing = table.scrollWidth > wrapper.clientWidth + 1;
    wrapper.classList.toggle('is-table-overflowing', overflowing);
  }
}
