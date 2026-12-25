/**
 * 平铺显示（工具栏「平铺」按钮）：正文撑满可用宽度，左右只保留 16px 呼吸边距。
 *
 * 与默认「居中窄栏」（`.mle-content` 固定 `max-width: 820px` 居中）相对，类似
 * Word 的「Web 版式视图」：表格、图片、Mermaid 图随正文一起变宽，纵向排版不变。
 *
 * 实现只动宿主元素上的一个类，不改文档、不改 Markdown、不进撤销栈。状态按文件
 * 记在 webview state 的 `fillWidth` 键里（与缩放、拼写、编号同一套共享状态袋，
 * 必须用 `mergeState` 合并，不能整体覆盖）。
 */
export const FILL_WIDTH_CLASS = 'is-fill-width';

/** 平铺显示时正文两侧的呼吸边距（px）。 */
export const FILL_WIDTH_PAD = 16;

/** 把平铺开/关套到宿主元素（`.mle-host`）上；CSS 见 theme.css。 */
export function applyFillWidth(host: HTMLElement, on: boolean): void {
  host.classList.toggle(FILL_WIDTH_CLASS, on);
}

/** 当前文件是否开启了平铺显示（默认关）。 */
export function isFillWidthOn(state: unknown): boolean {
  return (state as { fillWidth?: boolean } | undefined)?.fillWidth === true;
}
