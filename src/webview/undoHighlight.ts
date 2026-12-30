/**
 * 「撤销/重做之后，让用户看见刚才动过哪里」。
 *
 * 信息来自 prosemirror-history 的逆 step：插入类 step（撤销删除）直接标出恢复出的
 * `[from, from + slice.size]`；删除类 step（撤销输入）在结果文档里已空，退回落点
 * 附近仍存在的字符。复用查找高亮的装饰器，高亮不进 Markdown、不进撤销栈。
 */

export interface UndoChange {
  /** 撤销/重做后，改动所在的位置区间（可以直接画在结果文档上）。 */
  from: number;
  to: number;
}

/** 删除类 step 的落点：结果文档里该处已空，只能取附近仍存在的字符。 */
interface RawChange {
  /** 结果文档里的落点（映射之后）。 */
  anchor: number;
  /** 附近可取的内容宽度；0 表示按最小宽度取。 */
  replacedSize: number;
}

/**
 * 从一个历史事务里取出「它改了哪一段」。
 *
 * 只认 step 自带的 `from`/`to`/`slice`：`ReplaceStep` 与 `ReplaceAroundStep` 都有，
 * `AddMarkStep`/`RemoveMarkStep` 也有 `from`/`to`（格式改动同样值得指出来）。
 *
 * 关键是**区分插入与删除**：撤销一次删除时，历史事务里的逆 step 是**插入**
 * （`slice.size > 0`），恢复出来的文字就在 `[from, from + slice.size]`，应直接
 * 标它；若一律往左取落点前的内容，前一个块是 mermaid 图时就会标到图上。
 * 纯删除（撤销输入）没有可标的现存内容，才退回落点附近的字符。
 */
export function undoChangeFromTransaction(transaction: {
  doc: { content: { size: number } };
  steps: ReadonlyArray<object>;
  mapping?: {
    map: (pos: number, assoc?: number) => number;
    slice?: (from?: number, to?: number) => { map: (pos: number, assoc?: number) => number };
  };
}): UndoChange | null {
  let from = Number.POSITIVE_INFINITY;
  let to = -1;
  let fallback: RawChange | null = null;
  const mapAfter = (stepIndex: number, pos: number, assoc: number): number => {
    const mapping = transaction.mapping;
    if (!mapping) return pos;
    if (typeof mapping.slice === 'function') {
      // step 的坐标属于该 step 执行前的文档；只映射其后的 step。
      return mapping.slice(stepIndex + 1).map(pos, assoc);
    }
    return mapping.map(pos, assoc);
  };

  for (let i = 0; i < transaction.steps.length; i += 1) {
    const step = transaction.steps[i] as {
      from?: unknown;
      to?: unknown;
      slice?: { size?: unknown };
    };
    const start = step.from;
    const end = step.to;
    if (typeof start !== 'number' || typeof end !== 'number') continue;
    const sliceSize = step.slice?.size;

    if (typeof sliceSize === 'number' && sliceSize > 0) {
      // 插入/替换：结果文档里恢复出的内容就是这一整段，直接标它。
      const a = mapAfter(i, start, -1);
      const b = mapAfter(i, start + sliceSize, 1);
      if (b > a) {
        from = Math.min(from, a);
        to = Math.max(to, b);
      }
    } else if (typeof sliceSize === 'number') {
      // 纯删除：结果文档里这里已经空了，记下落点，最后在附近找仍存在的字符。
      const anchor = mapAfter(i, start, -1);
      if (!fallback) fallback = { anchor, replacedSize: 0 };
    } else if (end > start) {
      // 格式 step（AddMark / RemoveMark）：范围仍在，直接标映射后的区间。
      const a = mapAfter(i, start, -1);
      const b = mapAfter(i, end, 1);
      if (b > a) {
        from = Math.min(from, a);
        to = Math.max(to, b);
      }
    }
  }

  const size = transaction.doc.content.size;
  if (from < to) {
    const clampedFrom = Math.max(1, Math.min(from, size));
    const clampedTo = Math.max(clampedFrom, Math.min(to, size));
    if (clampedTo > clampedFrom) return { from: clampedFrom, to: clampedTo };
  }
  return fallback ? undoHighlightRange(fallback, size) : null;
}

/**
 * 把「落点 + 被替换长度」换算成结果文档里可以画高亮的区间。
 *
 * 撤销把 `replacedSize` 个字符从 `anchor` 处抹掉了，所以那里现在什么都没有。要让人
 * 看见「就是这儿」，只能标出落点附近**仍然存在**的内容：
 *   - 优先取落点前面的 `replacedSize` 个字符（撤销删掉的内容左边那段，通常就是
 *     刚才编辑过的地方）；
 *   - 落点贴着文档开头时改取后面的（例如撤销的是文首的删除）。
 *
 * 一个字符都不剩（空文档）时返回 null：没有东西可标，画个空装饰只会让人更困惑。
 * 越界一律夹回文档内——另一个视图先动过文档时可能发生。
 */
function undoHighlightRange(change: RawChange, docSize: number): UndoChange | null {
  const width = Math.max(1, Math.min(change.replacedSize || 1, 40));
  let from = Math.max(1, Math.min(change.anchor, docSize));
  let to = from;
  // 先往左扩，再往右补，合计不超过 width。
  const left = Math.min(width, from - 1);
  from -= left;
  const right = Math.min(width - left, Math.max(0, docSize - to));
  to += right;
  if (to <= from) return null;
  return { from, to };
}

/**
 * 滚动目标：改动所在顶层节点的起始位置。
 *
 * 为什么不直接对改动位置调 `scrollIntoView`：ProseMirror 对位置的滚动是「最近边缘
 * 对齐」，与大纲点击踩过的是同一个坑（见 `scrollBlockToCenter`）。只有把整个块取出来
 * 居中，用户才真的看得见。
 *
 * 为什么不能直接用 `nodeDOM(change.from)`：在内联位置（段落中间某个字）上拿到的
 * 是那段文字自己的包装节点，不是段落——实测拿它居中会偏 192px。
 */
export function blockPosAt(
  doc: {
    resolve: (pos: number) => { depth: number; before: (depth: number) => number };
  },
  pos: number
): number {
  const $pos = doc.resolve(pos);
  return $pos.depth >= 1 ? $pos.before(1) : pos;
}

const VISUAL_NODE_NAMES = new Set([
  'image', 'mermaid', 'plantuml', 'blockMath', 'table', 'pageBreak', 'horizontalRule', 'preservedHtml',
]);

interface VisualTargetSource {
  state: {
    doc: {
      nodesBetween: (
        from: number,
        to: number,
        visit: (node: { isText: boolean; isLeaf: boolean; type: { name: string } }, pos: number) => void
      ) => void;
    };
  };
  nodeDOM: (pos: number) => Node | null;
}

/** DOM targets for undo overlays: images and diagram blocks need an overlay, not inline decoration. */
export function undoVisualTargets(view: VisualTargetSource, from: number, to: number): HTMLElement[] {
  const targets: HTMLElement[] = [];
  view.state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.isText) return;
    if (!node.isLeaf && !VISUAL_NODE_NAMES.has(node.type.name)) return;
    const dom = view.nodeDOM(pos);
    if (typeof HTMLElement !== 'undefined' && dom instanceof HTMLElement && dom.tagName !== 'BR') {
      targets.push(dom);
    }
  });
  return targets;
}
