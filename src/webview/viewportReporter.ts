/**
 * 视口行号上报：把「富文本视图顶部现在是文件第几行」告诉宿主。
 *
 * 一条消息驱动所有跟随者：源码窗格（另一个编辑器组）、大纲树，以及经由宿主
 * 回来的源码窗格自身滚动。渲染层看不到它们，也不需要看到；宿主负责扇出。
 *
 * 三道闸门让它不至于成为每个文档的常驻开销：
 *   - `watch` —— 宿主在真的有东西在听之后才打开。没有源码窗格、大纲也收着时，
 *     滚动什么都不发；
 *   - 下面按帧合并：一帧内无论来多少次滚动事件，只发一条消息；
 *   - 上次报过的行。上报的行是块内**插值**出来的（见 `topVisibleSourceLine`），
 *     所以这里只会压掉四舍五入后同一行的帧 —— 也就是不足半行的移动。
 */
export interface ViewportReporterOptions {
  /** 滚动容器。 */
  host: HTMLElement;
  /** 视口顶部对应的文件行；拿不到时返回 undefined。 */
  currentLine(): number | undefined;
  /** 把行号发给宿主。 */
  post(line: number): void;
}

export interface ViewportReporter {
  /**
   * 宿主 -> 渲染层：有东西在（或不再在）跟随我们的视口。
   *
   * 进来时重置 `lastPostedLine` 很重要：沉默一阵之后宿主手上的行号已经过期，
   * 下一次上报必须发出去，哪怕块从那以后没有变过。
   */
  watch(on: boolean): void;
  /** 新的渲染层（init）默认不跟随任何东西，等宿主发 `viewport.watch`。 */
  reset(): void;
}

export function createViewportReporter(options: ViewportReporterOptions): ViewportReporter {
  const { host, currentLine, post } = options;
  let watching = false;
  let lastPostedLine: number | undefined;
  let frame: number | undefined;

  function report(): void {
    const line = currentLine();
    if (line === undefined) return;
    if (line === lastPostedLine) return;
    lastPostedLine = line;
    post(line);
  }

  host.addEventListener(
    'scroll',
    () => {
      if (!watching) return;
      if (frame !== undefined) return;
      // 一帧一条消息；其余由宿主合并。
      frame = requestAnimationFrame(() => {
        frame = undefined;
        report();
      });
    },
    { passive: true }
  );

  return {
    watch(on: boolean): void {
      if (on === watching) return;
      watching = on;
      if (!on) return;
      lastPostedLine = undefined;
      report();
    },
    reset(): void {
      watching = false;
      lastPostedLine = undefined;
    },
  };
}
