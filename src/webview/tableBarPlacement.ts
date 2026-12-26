/**
 * 表格控制条的位置计算（纯函数，无 DOM）。
 *
 * 为什么单独一个文件：真实摆放依赖布局引擎（`getBoundingClientRect`），而 jsdom
 * 不做布局，捏造矩形反而能精确覆盖边界情形（表格顶滚出视口、视口比控制条还窄……）。
 * 与 `zoom.ts` 的 `ZoomSurface` 同一个理由：把「算什么」与「量什么」分开，算的部分
 * 就能被钉住。
 *
 * 口径：**贴在表格上沿上方，右边缘与表格右边缘对齐** —— 在表头上方，不挡正在编辑的单元格。
 *
 * 表格操作用得最多的是增删行列，而那些在右键菜单里更顺手（见 README）。所以
 * 控制条退回固定锚点，只当发现性入口。
 *
 * 夹取只夹**上界**（`hostTop`：不许钻到工具栏底下），**不夹下界**：
 *   - 表格在视口里 → 贴它上方 `TABLE_GAP`；
 *   - 表格顶滚出视口 → 钉在工具栏下方，控件不会跟着消失；
 *   - 表格还在视口**下面**（没滚到）→ 控制条跟着待在视口外，自然看不见。
 * 下界若也夹（`min(above, innerHeight - height)`），表格在下方时控制条会被按在窗口
 * 底边上，看上去像贴在一条不相干的表格上——实测就是这么错的（gap 变成 704px）。
 */

/** 控制条与表格上沿之间的空隙。 */
export const TABLE_GAP = 6;

/** 距视口边缘的最小留白。 */
export const EDGE_PAD = 4;

export interface Rect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface BarPlacementInput {
  /** 控制条自身的尺寸（`offsetWidth` / `offsetHeight`）。 */
  bar: { width: number; height: number };
  /** 光标所在那张表的视口矩形。 */
  table: Rect;
  /** 滚动容器顶部的视口 y。 */
  hostTop: number;
  viewport: { width: number; height: number };
}

export interface BarPlacement {
  left: number;
  top: number;
}

export function placeTableBar(input: BarPlacementInput): BarPlacement {
  const { bar, table, hostTop, viewport } = input;
  return {
    top: Math.max(hostTop + 2, table.top - bar.height - TABLE_GAP),
    left: Math.max(EDGE_PAD, Math.min(table.right - bar.width, viewport.width - bar.width - EDGE_PAD)),
  };
}
