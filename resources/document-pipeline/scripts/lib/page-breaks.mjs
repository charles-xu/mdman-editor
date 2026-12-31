// scripts/lib/page-breaks.mjs —— 分页符标记 -> pandoc 哨兵段落
//
// Markdown 规范里没有分页符：`---` 是主题分隔线（`<hr>`），pandoc 会把它转成
// Word 的横线。分页符是 mdman 的自定义扩展语法，写成独立一行的 HTML 注释
// `<!-- pagebreak -->`：其他 Markdown 阅读器把它当注释忽略，这里在交给 pandoc
// 之前换成哨兵文本 `@@PGBRK@@`，等 pandoc 生成 docx 后再把该段落换成
// `<w:br w:type="page"/>`（见 md2docx.mjs 第 4 步）。
//
// 代码围栏（``` / ~~~）里的同名行是示例文字，不算分页符。

/** 编辑器里插入并序列化出来的规范写法。 */
export const PAGE_BREAK_MARKER = '<!-- pagebreak -->';
/** 交给 pandoc 的临时哨兵；最终文档里不会留下它。 */
export const PAGE_BREAK_SENTINEL = '@@PGBRK@@';

const MARKER_LINE = /^[ \t]{0,3}<!--[ \t]*pagebreak[ \t]*-->[ \t]*$/i;
const FENCE_LINE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/;

/**
 * 把正文里独立一行的分页符标记换成哨兵段落（两侧留空行，保证 pandoc 把它
 * 当成独立段落而不是列表项或段落的续行）。
 *
 * @param {string} body
 * @returns {{ body: string, markers: number }}
 */
export function replacePageBreaks(body) {
  const lines = body.split('\n');
  const out = [];
  /** @type {{ char: string, length: number } | null} */
  let fence = null;
  let markers = 0;

  for (const line of lines) {
    const fenceMatch = FENCE_LINE.exec(line);
    if (fenceMatch) {
      const run = fenceMatch[1];
      if (!fence) {
        fence = { char: run[0], length: run.length };
        out.push(line);
        continue;
      }
      if (run[0] === fence.char && run.length >= fence.length && fenceMatch[2].trim() === '') {
        fence = null;
        out.push(line);
        continue;
      }
    }
    if (!fence && MARKER_LINE.test(line)) {
      markers += 1;
      if (out.length > 0 && out[out.length - 1].trim() !== '') out.push('');
      out.push(PAGE_BREAK_SENTINEL);
      out.push('');
      continue;
    }
    out.push(line);
  }

  return { body: out.join('\n'), markers };
}
