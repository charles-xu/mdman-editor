/** 表格控制条的位置计算（纯函数，无 DOM）。 */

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
