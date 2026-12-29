/** 编辑区缩放（Ctrl+滚轮 / 工具栏 A− A+ / 点百分比复位）。 */

/** 缩放档位。粗粒度序列（与浏览器一致），避免用户停在 137% 这种没意义的值上。 */
export const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5] as const;

export const MIN_ZOOM = ZOOM_STEPS[0];
export const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1];

/**
 * 把任意输入收进合法档位。持久化状态来自上一个版本的 webview，可能过期或损坏，
 * 所以这里必须能吃下 `undefined` / `NaN` / 字符串 / 越界值，且**永远返回可用值**。
 * 返回 1（100%）是安全兜底：最坏情况是缩放没恢复，而不是文档以 0% 渲染成空白。
 */
export function clampZoom(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 1;
  if (n <= MIN_ZOOM) return MIN_ZOOM;
  if (n >= MAX_ZOOM) return MAX_ZOOM;
  // 吸附到最近的档位，「1.0000001」这类浮点残渣不该成为一个独立档位。
  let best: number = ZOOM_STEPS[0];
  for (const step of ZOOM_STEPS) if (Math.abs(step - n) < Math.abs(best - n)) best = step;
  return best;
}

/** 下一档 / 上一档。到顶到底时返回当前值（调用方据此禁用按钮）。 */
export function stepZoom(current: number, direction: 1 | -1): number {
  const now = clampZoom(current);
  const index = ZOOM_STEPS.indexOf(now as (typeof ZOOM_STEPS)[number]);
  const next = index + direction;
  if (next < 0 || next >= ZOOM_STEPS.length) return now;
  return ZOOM_STEPS[next];
}

/** 显示成 `110%`。整数百分比，不留小数点——它是个标签，不是测量值。 */
export function zoomLabel(zoom: number): string {
  return `${Math.round(clampZoom(zoom) * 100)}%`;
}

/**
 * 触控板/鼠标滚轮累积器：把一串 deltaY 攒成整数步数（返 0 = 这一步不动）。
 *
 * 为什么需要它：触控板一次手势会连发几十个 wheel 事件（每个 deltaY 常只有 1~3），
 * 若「来一个事件推一格」，手指一抖就冲到 500%。鼠标滚轮一格 deltaY 是 100 或 120，
 * 应当一步一档。所以：大步长（≥threshold）直接算一步；小步长先累加，攒够才算一步。
 *
 * 纯闭包而不是「函数 + 外部变量」，是为了测试能直接把各种 deltaY 序列喂进来核对
 * 总步数，不必复刻调用方的状态管理。
 */
export function createWheelAccumulator(threshold = 40): (deltaY: number) => number {
  let acc = 0;
  return (deltaY: number): number => {
    // ±Infinity / NaN 是坏掉的事件，不是「一个很大的滚动」。当成一步会让缩放直接
    // 跳到边界，用户看到「滚了一下突然 500%」；当成 0 只是这一次不动，无害。
    if (!Number.isFinite(deltaY) || deltaY === 0) return 0;
    if (Math.abs(deltaY) >= threshold) return deltaY > 0 ? 1 : -1;
    acc += deltaY;
    if (Math.abs(acc) < threshold) return 0;
    const steps = acc > 0 ? 1 : -1;
    // 攒够就清零，而不是减掉阈值：零头丢掉是刻意的，一次手势滑多远，落点都只由
    // 成整的步数决定（不会因为多滑了 2px 就多走一档）。
    acc = 0;
    return steps;
  };
}

/**
 * 滚动容器 + 内容根的最小接口。抽成接口是为了能在 jsdom 里用假实现测补偿逻辑：
 * 真实 rect 换算依赖布局引擎，jsdom 不做布局，捏造数值反而能精确控制边界情形
 * （锚点消失、scrollTop 被夹取、缩放前后内容高度不变）。
 */
export interface ZoomSurface {
  /** 应用缩放。调用方自己保证 zoom===1 时清掉内联样式。 */
  setZoom(zoom: number): void;
  getScrollTop(): number;
  setScrollTop(value: number): void;
}

/**
 * 锚点：一个**文档位置**，不是 DOM 元素。
 *
 * 用文档位置而不是元素，是因为 mermaid 图、图片这些 NodeView 会在重排时被销毁
 * 重建，元素句柄一转眼就失效；而 ProseMirror 的位置在同一次缩放里是稳定的。
 * `captureAnchor` 负责「按视口中心算出一个位置」，返回的 `measure` 必须**每次现算**
 * 该位置当前的屏幕偏移——它会在缩放前、每次补偿后再各调一次。
 */
export interface ZoomAnchor {
  measure(): number | null;
}

export interface ZoomResult {
  /** 最终生效的档位。 */
  zoom: number;
  /** 锚点残差（实际 px）。0 表示钉住了；null 表示没锚点（只换了档位）。 */
  residual: number | null;
  /** 补偿用了几轮（诊断用；正常情况下 1 轮就够）。 */
  passes: number;
}

/**
 * 换缩放档位，并把锚点钉在滚动容器里的同一个位置上。
 *
 * 锚点公式**不推导**，而是「先缩放、再量一次、补偿一次」：实测推导式
 * `(st + v) * z新/z旧 − v` 在 1→1.5 时差 12px（容器 padding / scrollTop 与 rect 的
 * 取整都会进这个误差），而补偿法在 1↔3 各方向上的残差都 ≤0.5px，且天然把这些项
 * 全含进去。多轮是给「被夹取」留的余量：滚到文档顶部时 scrollTop 不能为负，锚点
 * 必然保不住，此时第一轮被夹到 0、第二轮不再变化，于是退出。
 */
export function applyZoom(
  surface: ZoomSurface,
  next: number,
  captureAnchor: (() => ZoomAnchor | null) | null,
  options: { maxPasses?: number; tolerance?: number } = {}
): ZoomResult {
  const zoom = clampZoom(next);
  const maxPasses = Math.max(1, Math.trunc(options.maxPasses ?? 3));
  const tolerance = options.tolerance ?? 0.5;

  const anchor = captureAnchor ? captureAnchor() : null;
  // 缩放前就拿不到锚点（空文档、光标在文档外）：只换档位，不动滚动位置。与浏览器
  // 「从视口顶部缩放」一致，好过凭猜测乱滚。
  if (!anchor) {
    surface.setZoom(zoom);
    return { zoom, residual: null, passes: 0 };
  }

  const before = anchor.measure();
  surface.setZoom(zoom);
  if (before === null) return { zoom, residual: null, passes: 0 };

  let residual = 0;
  let passes = 0;
  for (let i = 1; i <= maxPasses; i += 1) {
    const now = anchor.measure();
    // 锚点在缩放后失效：拿它的假 rect 去补偿会把滚动位置扔到文档开头。宁可放弃锚定。
    if (now === null) return { zoom, residual: null, passes };
    const delta = now - before;
    residual = delta;
    passes = i;
    if (Math.abs(delta) <= tolerance) break;
    surface.setScrollTop(surface.getScrollTop() + delta);
  }
  return { zoom, residual, passes };
}
