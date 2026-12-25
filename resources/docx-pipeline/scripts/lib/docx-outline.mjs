// scripts/lib/docx-outline.mjs —— 解析 docx 的标题大纲（含样式继承）与书签映射
//
// 中文规范模板常把标题写成自定义样式（「HR标题1」「标准文件_章标题」），大纲级别
// 写在样式自己的 <w:pPr><w:outlineLvl> 里、或者靠 basedOn 从父样式继承；段落本身
// 往往没有 pPr 的 outlineLvl。只认段落直写 outlineLvl 或样式名 heading N 的实现
// 会把整篇标题当普通段落/列表（实测：一份 64 个标题的国标文档只识别出 1 个标题）。
//
// 另外 Word 自动目录（TOC 域）的链接目标是 `_TocXXXXXXXX` / `BookMarkN` 这类书签，
// 不是标题文字；要还原成 Markdown 内部链接，需要先从 document.xml 建立
// 书签名 → 标题文字的映射。

/** 解析 styles.xml：样式继承（basedOn）、自身 outlineLvl、样式名/标题样式 id。 */
export function parseOutlineStyles(stylesXml) {
  const styles = new Map();
  const headingId = {};
  for (const m of stylesXml.matchAll(/<w:style [^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)) {
    const id = m[1];
    const block = m[2];
    const name = (block.match(/<w:name w:val="([^"]+)"/) || [])[1] || '';
    const basedOn = (block.match(/<w:basedOn w:val="([^"]+)"/) || [])[1] || null;
    const pPr = (block.match(/<w:pPr>[\s\S]*?<\/w:pPr>/) || [''])[0];
    const outlineRaw = (pPr.match(/<w:outlineLvl w:val="(\d+)"/) || [])[1];
    const numPr = (pPr.match(/<w:numPr>[\s\S]*?<\/w:numPr>/) || [''])[0];
    const numId = (numPr.match(/<w:numId w:val="(\d+)"/) || [])[1];
    styles.set(id, {
      id,
      name,
      basedOn,
      outline: outlineRaw === undefined ? undefined : Number(outlineRaw),
      isTitle: /^(?:title|subtitle|标题|副标题)$/i.test(name.trim()),
      numId,
    });
    const lvl = name.match(/^(?:heading|标题)\s*([1-9])$/i);
    if (lvl) headingId[Number(lvl[1]) - 1] = id;
  }
  return { styles, headingId };
}

/**
 * 沿 pStyle → basedOn 求有效大纲级别（0 基，0..8）。outlineLvl=9 表示正文，返回 undefined。
 */
export function effectiveOutline(styles, styleId) {
  const seen = new Set();
  let cur = styleId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const st = styles.get(cur);
    if (!st) return undefined;
    if (st.outline !== undefined) return st.outline <= 8 ? st.outline : undefined;
    cur = st.basedOn;
  }
  return undefined;
}

export function isTitleStyle(styles, styleId) {
  return !!styleId && !!styles.get(styleId)?.isTitle;
}

/**
 * 样式链上的有效编号 id（`<w:numPr><w:numId>`），没有则 undefined。
 * `numId=0` 是「取消编号」，沿链到此为止，返回 '0'。
 */
export function styleNumberingId(styles, styleId) {
  const seen = new Set();
  let cur = styleId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const st = styles.get(cur);
    if (!st) return undefined;
    if (st.numId !== undefined) return st.numId;
    cur = st.basedOn;
  }
  return undefined;
}

/**
 * 段落的有效编号 id：段落直写 numPr 优先（numId=0 即取消，不继承样式），
 * 否则沿样式链取。用于判断文档标题到底有没有 Word 自动编号。
 */
export function paragraphNumberingId(styles, pXml) {
  const pPr = (pXml.match(/<w:pPr>[\s\S]*?<\/w:pPr>/) || [''])[0];
  const numPr = pPr.match(/<w:numPr>[\s\S]*?<\/w:numPr>/);
  if (numPr) {
    const numId = (numPr[0].match(/<w:numId w:val="(\d+)"/) || [])[1];
    if (numId !== undefined) return numId;
  }
  const st = paragraphStyleId(pXml);
  return st ? styleNumberingId(styles, st) : undefined;
}

/** 段落是否真的带 Word 自动编号（numId 非 0）。没有编号的文档不能凭空补章节号。 */
export function paragraphHasAutoNumbering(styles, pXml) {
  const id = paragraphNumberingId(styles, pXml);
  return id !== undefined && id !== '0';
}

/**
 * Word 自动目录段落（TOC 域结果）：样式名 `toc 1`…`toc 9` / `TOC 标题1`，
 * 或 styleId `TOC1`、`TOC2`…。它们的内容是目录域缓存（标题文字 + 页码），
 * 转 Markdown 时应整段丢弃（verify.mjs 也把 TOC 样式算作已忽略的目录条目）。
 */
export function isTocStyle(styles, styleId) {
  if (!styleId) return false;
  if (/^TOC\d*$/i.test(styleId)) return true;
  const name = (styles.get(styleId)?.name || '').trim();
  return /^toc\s*(?:heading|标题)?\s*\d*$/i.test(name) || /^目录\s*\d*$/.test(name);
}

export function decodeXmlText(s) {
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** 段落文本：w:t 与 w:delText 都读（修订删除的标题也要算）。 */
export function paragraphText(pXml) {
  return [...pXml.matchAll(/<(?:w:t|w:delText)(?: [^>]*)?>([\s\S]*?)<\/(?:w:t|w:delText)>/g)]
    .map((m) => decodeXmlText(m[1]))
    .join('');
}

export function paragraphStyleId(pXml) {
  return (pXml.match(/<w:pStyle w:val="([^"]+)"/) || [])[1] || null;
}

/**
 * 段落的有效大纲级别（段落直写优先，其次样式继承）；不是标题返回 undefined。
 *
 * 另外考虑段落直写的 `<w:numPr><w:ilvl>`：Word 多级列表的层级可以比批注样式
 * 的 outlineLvl 更深（实测：样式 heading 1，但章节小节段落带 `numPr ilvl=1`，
 * Word 里显示成 4.1、目录也按二级列出）。剥掉 numPr 之前
 * 必须把这个层级记下来，否则小节会被当成一级标题、层级全错。
 * `numId=0` 表示「取消编号」，不算有效编号。
 */
export function paragraphOutlineLevel(styles, pXml) {
  const pPr = (pXml.match(/<w:pPr>[\s\S]*?<\/w:pPr>/) || [''])[0];
  const direct = (pPr.match(/<w:outlineLvl w:val="(\d+)"/) || [])[1];
  let base;
  if (direct !== undefined) base = Number(direct) <= 8 ? Number(direct) : undefined;
  else {
    const st = paragraphStyleId(pXml);
    if (!st) return undefined;
    if (isTitleStyle(styles, st)) return undefined;
    base = effectiveOutline(styles, st);
  }
  if (base === undefined) return undefined;
  const num = pPr.match(/<w:numPr>[\s\S]*?<\/w:numPr>/);
  if (num) {
    const numId = (num[0].match(/<w:numId w:val="(\d+)"/) || [])[1];
    const ilvl = (num[0].match(/<w:ilvl w:val="(\d+)"/) || [])[1];
    if (numId !== '0' && ilvl !== undefined) {
      const deeper = Number(ilvl);
      if (deeper > base && deeper <= 8) return deeper;
    }
  }
  return base;
}

/**
 * 从 document.xml 建「书签名 → 标题文字」映射。
 *
 * Word 的 TOC 域链接到书签（`_Toc123` / `BookMark5`）：书签通常在标题段本身，
 * 但也常落在标题前一个空的占位段落上（实测国标模板的附录书签就在空样式段里）。
 * 因此把「非标题空段落」里出现的书签暂存，挂到后面第一个真正的标题上；
 * 遇到非空普通段落则清空暂存，避免错误穿透。
 */
export function extractBookmarkHeadingMap(docXml, styles) {
  const map = new Map();
  let pending = [];
  const paras = docXml.match(/<w:p(?: [^>]*)?>[\s\S]*?<\/w:p>/g) || [];
  for (const p of paras) {
    const bms = [...p.matchAll(/<w:bookmarkStart\b[^>]*w:name="([^"]+)"/g)].map((m) => m[1]);
    const text = paragraphText(p).trim();
    const lvl = paragraphOutlineLevel(styles, p);
    if (lvl !== undefined && text) {
      for (const bm of [...pending, ...bms]) map.set(bm, text);
      pending = [];
      continue;
    }
    if (!text) {
      pending.push(...bms);
    } else {
      pending = [];
    }
  }
  return map;
}
