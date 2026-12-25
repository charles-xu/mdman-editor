/**
 * 缩放控制器：Ctrl+滚轮、工具栏按钮与持久化状态共用的会话状态。
 *
 * 为什么放在这里而不是 zoom.ts 里：zoom.ts 只提供纯计算（档位吸附、边界、
 * 补偿），**当前是多少**属于会话状态，与选区、滚动位置是同一类东西。
 */
import type { Editor } from '@tiptap/core';
import { mergeState } from './presentationState';
import {
  applyZoom,
  clampZoom,
  createWheelAccumulator,
  stepZoom,
  type ZoomAnchor,
  type ZoomSurface,
} from './zoom';

/** 只用到 webview state 这一面，方便单测传入内存实现。 */
export interface ZoomStorage {
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
}

export interface ZoomControllerOptions {
  storage: ZoomStorage;
  host: HTMLElement;
  getEditor: () => Editor | undefined;
  /** 档位变化（或到顶空操作）后刷新界面，比如工具栏按钮状态。 */
  onChange: () => void;
}

export interface ZoomController {
  readonly level: number;
  /** 换档位并落盘。所有入口（按钮 / 滚轮）都走这里，保证刷新与持久化不遗漏。 */
  apply(next: number): void;
  /** 恢复上一次会话的档位；在编辑器建好之后调用一次。 */
  restore(): void;
}

export function createZoomController(options: ZoomControllerOptions): ZoomController {
  const { storage, host, getEditor, onChange } = options;
  let level = 1;

  /**
   * 缩放作用的对象：滚动容器是 `.mle-host`，被缩放的是内容根 `.mle-content`。
   *
   * 为什么不缩放 `.mle-host` 自己：它会连容器的 padding 一起放大（实测
   * padding-left 32px 在 zoom=2 时吃掉 64px 实际宽度），可用宽度被自己的留白挤掉。
   * 缩放内容根则只让内容变大，滚动容器的语义一字不变。
   */
  const surface: ZoomSurface = {
    setZoom(zoom: number): void {
      const content = getEditor()?.view.dom as HTMLElement | undefined;
      if (!content) return;
      // 100% 时清掉内联样式，而不是写个 `zoom:1`：留一个恒等于 1 的 zoom 会让
      // 元素自成层叠上下文，某些主题下的阴影/粘性定位表现会变。
      if (zoom === 1) content.style.removeProperty('zoom');
      else content.style.setProperty('zoom', String(zoom));
    },
    getScrollTop: () => host.scrollTop,
    setScrollTop: (value: number) => { host.scrollTop = value; },
  };

  /**
   * 锚点：视口中心那一处内容在**文档里的位置**，而不是某个 DOM 元素。
   *
   * 用文档位置而不是元素，是因为 mermaid 图与图片这些 NodeView 会在重排时被销毁
   * 重建，元素句柄一转眼就失效；而 ProseMirror 的文档位置在同一次缩放里稳定，
   * `coordsAtPos` 又会在缩放后给出新的屏幕坐标（已实测 zoom=1~3 精确命中）。
   */
  function captureAnchor(): ZoomAnchor | null {
    const editor = getEditor();
    if (!editor) return null;
    const hostRect = host.getBoundingClientRect();
    if (hostRect.height <= 0) return null;
    const centerY = hostRect.top + hostRect.height / 2;
    // 取内容根的实际中心：默认是 820 窄栏（居中，中心 = 宿主中心），平铺模式下
    // 正文撑满宽度，仍是内容根自己的中心。写死 820 会让平铺时偏到左半边。
    const contentRect = (editor.view.dom as HTMLElement).getBoundingClientRect();
    const centerX = contentRect.width > 0
      ? contentRect.left + contentRect.width / 2
      : hostRect.left + Math.min(hostRect.width, 820) / 2;
    let pos: number | null = null;
    try {
      pos = editor.view.posAtCoords({ left: centerX, top: centerY })?.pos ?? null;
    } catch {
      pos = null;
    }
    if (pos === null) return null;
    const anchorPos = pos;
    return {
      measure(): number | null {
        const live = getEditor();
        if (!live) return null;
        try {
          const coords = live.view.coordsAtPos(anchorPos);
          if (!coords) return null;
          // jsdom 无布局，coordsAtPos 返回全 0；那不是「在顶部」，是「不知道」。
          if (coords.top === 0 && coords.bottom === 0 && coords.left === 0) return null;
          return coords.top - host.getBoundingClientRect().top;
        } catch {
          return null;
        }
      },
    };
  }

  function persist(): void {
    storage.setState(mergeState(storage.getState<unknown>(), { zoom: level }));
  }

  function apply(next: number): void {
    const result = applyZoom(surface, next, captureAnchor);
    if (result.zoom === level && result.passes === 0 && result.residual === null) {
      // 档位没变（已经到顶/到底）：仍然刷一次，避免按钮停在错误状态。
      onChange();
      return;
    }
    level = result.zoom;
    persist();
    onChange();
  }

  /**
   * Ctrl+滚轮缩放（用户点名要的浏览器习惯）。
   *
   * 必须 `preventDefault`：不拦的话 VS Code 会把这次滚轮转发给编辑器做普通滚动，
   * 于是「按住 Ctrl 滚一下」= 缩放 + 滚动一起发生，落点不可预期。
   * 包装器仍留给不带 Ctrl 的滚轮——那是正常滚动。
   *
   * 只在 webview 里拦，不动 VS Code 自己的 Ctrl+滚轮（那个由宿主处理，管的是
   * 整个窗口的缩放）；两者语义不冲突：用户在编辑器里滚，缩的就是编辑器。
   */
  const wheelToStep = createWheelAccumulator();
  host.addEventListener(
    'wheel',
    event => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const steps = wheelToStep(event.deltaY);
      if (steps === 0) return;
      // 向上滚（deltaY < 0）放大，与浏览器一致。
      apply(stepZoom(level, steps < 0 ? 1 : -1));
    },
    { passive: false }
  );

  return {
    get level() {
      return level;
    },
    apply,
    restore(): void {
      level = clampZoom(storage.getState<{ zoom?: unknown }>()?.zoom);
      surface.setZoom(level);
    },
  };
}
