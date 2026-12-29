/** 把一个块滚到滚动容器的正中。 */
export function scrollBlockToCenter(
  host: HTMLElement | null | undefined,
  block: Element | null | undefined,
  behavior: ScrollBehavior = 'smooth'
): void {
  if (!block) return;
  // jsdom 与「块还没布局」两种情形都拿不到有意义的 rect：退化成浏览器的
  // `scrollIntoView`（jsdom 里它是 no-op，测试不会因此崩）。
  const rect = block.getBoundingClientRect();
  if (!host || (rect.top === 0 && rect.bottom === 0)) {
    block.scrollIntoView?.({ block: 'center' });
    return;
  }
  scrollToCenterY(host, rect.top + rect.height / 2, behavior);
}

/**
 * 把屏幕上的某个 Y（视口坐标）滚到滚动容器的正中。
 *
 * 查找跳转用它而不是 `scrollBlockToCenter`：命中是一段**行内文字**，`coordsAtPos`
 * 给出的就是它的上下沿，比先找顶层块再取中点准（`nodeDOM` 在内联位置上拿到的是
 * 文字自己的包装节点，见 `undoHighlight.ts` 里那次 192px 的教训）。
 *
 * 之前查找用的是「只在快出屏时才动」的 40px 边距逻辑，命中如果离屏幕边缘还差
 * 一点就完全不滚动——用户报的「有时候屏幕中找不到」就是这个。
 */
export function scrollToCenterY(
  host: HTMLElement | null | undefined,
  y: number,
  behavior: ScrollBehavior = 'smooth'
): void {
  if (!host) return;
  const hostRect = host.getBoundingClientRect();
  if (hostRect.height <= 0) return;
  const top = host.scrollTop + y - (hostRect.top + hostRect.height / 2);
  if (typeof host.scrollTo === 'function') host.scrollTo({ top, behavior });
  else host.scrollTop = top;
}