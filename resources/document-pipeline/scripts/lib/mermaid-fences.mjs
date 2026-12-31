/**
 * Mermaid 围栏的唯一解析器：md2docx 的计数/替换与 render-mermaid 的抽块渲染共用。
 *
 * 规则按 CommonMark 的围栏语义，外加本项目放宽的两点：
 *  - 围栏可出现在列表项 / 引用里，因此不限制前导缩进；
 *  - 语言名大小写不敏感。
 * 引用块（`> ` 前缀）按层剥掉再判断；名单块不剥，前导缩进已覆盖。
 * 闭合围栏：同种字符、长度不短于开围栏、后面只允许空白；未闭合延伸到文档末尾。
 */

const FENCE_OPEN = /^([ \t]*)(`{3,}|~{3,})[ \t]*([^\s`~]*)/;
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;
const QUOTE_PREFIX = /^[ \t]*(?:>[ \t]?)+/;

/** 剥掉引用前缀（`> ` 的任意层数），返回剩余文本。 */
function stripQuote(text) {
  const match = text.match(QUOTE_PREFIX);
  return match ? text.slice(match[0].length) : text;
}

/**
 * 扫描文档里的指定语言围栏块（全部小写比较）。
 * 返回的每一项：
 *  - `start` / `end`：整个围栏（含开闭两行）在原文中的字符区间，供替换用；
 *  - `code`：内容（已剥掉开围栏的缩进），行尾统一成 `\n`；
 *  - `line`：开围栏所在行号（1-based），报错时用来指位置；
 *  - `closed`：是否有闭围栏。
 */
function scanFences(markdown, languages) {
  const wanted = new Set(languages.map(lang => lang.toLowerCase()));
  const found = [];
  const lineStarts = [0];
  for (let i = 0; i < markdown.length; i++) {
    if (markdown[i] === '\n') lineStarts.push(i + 1);
  }
  const lineEnd = index => {
    const next = lineStarts[index + 1];
    return next === undefined ? markdown.length : next - 1; // 不含 \n
  };

  let line = 0;
  while (line < lineStarts.length) {
    const raw = stripQuote(markdown.slice(lineStarts[line], lineEnd(line)).replace(/\r$/, ''));
    const open = raw.match(FENCE_OPEN);
    if (!open) {
      line += 1;
      continue;
    }
    const [, indent, fence, lang] = open;
    const char = fence[0];
    const openLen = fence.length;
    const startLine = line;
    const bodyLines = [];
    let endLine = line;
    let closed = false;

    for (let scan = line + 1; scan < lineStarts.length; scan++) {
      const inner = stripQuote(markdown.slice(lineStarts[scan], lineEnd(scan)).replace(/\r$/, ''));
      const close = inner.match(FENCE_CLOSE);
      if (close && close[1][0] === char && close[1].length >= openLen) {
        closed = true;
        endLine = scan;
        break;
      }
      bodyLines.push(stripIndent(inner, indent.length));
      endLine = scan;
    }

    const start = lineStarts[startLine];
    const end = closed ? lineStarts[endLine] + markdown.slice(lineStarts[endLine], lineEnd(endLine)).replace(/\r$/, '').length : markdown.length;

    if (wanted.has(lang.toLowerCase())) {
      // 尾随空行去掉：围栏内容尾部空行不改变图，但会让渲染器多算一行。
      while (bodyLines.length && bodyLines[bodyLines.length - 1].trim() === '') bodyLines.pop();
      found.push({
        start,
        end,
        line: startLine + 1,
        closed,
        code: bodyLines.join('\n'),
      });
    }
    // 未闭合：scan 走到文档末尾；跳过，避免死循环。
    line = closed ? endLine + 1 : lineStarts.length;
  }
  return found;
}

/** 扫描 mermaid 围栏。 */
export function scanMermaidFences(markdown) {
  return scanFences(markdown, ['mermaid']);
}

/** 扫描 PlantUML 围栏（```plantuml / ```puml）。 */
export function scanPlantumlFences(markdown) {
  return scanFences(markdown, ['plantuml', 'puml']);
}

/** 剥掉最多 `width` 个前导空格/制表符；内容自己的缩进超出部分保留。 */
function stripIndent(text, width) {
  let taken = 0;
  let i = 0;
  while (i < text.length && taken < width && (text[i] === ' ' || text[i] === '\t')) {
    i += 1;
    taken += 1;
  }
  return text.slice(i);
}

/**
 * 把围栏替换成 `render(fence, index)` 的返回值。
 *
 * **必须传入已经算好的 `fences`**，不要在这里重新扫描：调用方刚用
 * `scanMermaidFences` 数过一遍（并据此校验渲染出的图片数），再扫一次既浪费，
 * 也会让「补两遍扫描 + 比对数量」成为必要——那种自我校验永远成立，是假守卫。
 *
 * 用 `end` 而不是重新拼内容，所以未闭合围栏（延伸到文末）也能正确替换。
 *
 * @param {string} markdown 原文
 * @param {ReturnType<typeof scanMermaidFences>} fences `scanMermaidFences` 的结果
 */
export function replaceFences(markdown, fences, render) {
  let text = '';
  let cursor = 0;
  fences.forEach((fence, index) => {
    text += markdown.slice(cursor, fence.start);
    text += render(fence, index);
    cursor = fence.end;
  });
  text += markdown.slice(cursor);
  return text;
}
