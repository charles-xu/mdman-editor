// scripts/lib/docx-numbering.mjs —— Word 自动编号标签复算（numbering.xml + styles.xml）
//
// docx 里标题/题注/注/列项的可见编号（「1.1」「表1」「图1」「注1：」「附录A」「——」）
// 不是正文文字，来自 word/numbering.xml 的 abstractNum 模板（numFmt + lvlText）。
// pandoc 不读这些模板：带 numPr 的段落一律变成普通列表项（表题变成 `1. 标题`、
// 注变成 `1. 注文`、附录变成连续数字章节）。这里按 Word 规则复算每段的编号文字，
// 供 patch-document-xml 写回段落文字（并在段落上取消自动编号）。

/** 解析 numbering.xml：abstractNum 各级定义 + numId → abstractNum / 覆盖项。 */
export function parseNumbering(numberingXml) {
  const abstracts = new Map();
  for (const m of String(numberingXml || '').matchAll(/<w:abstractNum\b[^>]*w:abstractNumId="(\d+)"[^>]*>([\s\S]*?)<\/w:abstractNum>/g)) {
    const lvls = [];
    for (const l of m[2].matchAll(/<w:lvl w:ilvl="(\d+)"[^>]*>([\s\S]*?)<\/w:lvl>/g)) {
      const b = l[2];
      const startRaw = (b.match(/<w:start w:val="(-?\d+)"/) || [])[1];
      const fmt = (b.match(/<w:numFmt w:val="([^"]+)"/) || [])[1] || 'decimal';
      const lvlPPr = (b.match(/<w:pPr>[\s\S]*?<\/w:pPr>/) || [''])[0];
      const lvlLeft = (lvlPPr.match(/<w:ind\b[^>]*w:left="(-?\d+)"/) || [])[1];
      lvls[Number(l[1])] = {
        start: startRaw === undefined ? 1 : Number(startRaw),
        fmt,
        text: (b.match(/<w:lvlText w:val="([^"]*)"/) || [])[1] ?? '',
        suff: (b.match(/<w:suff w:val="([^"]+)"/) || [])[1] || 'tab',
        isLgl: /<w:isLgl\/>/.test(b),
        left: lvlLeft === undefined ? 0 : Number(lvlLeft),
      };
    }
    abstracts.set(m[1], lvls);
  }
  const nums = new Map();
  for (const m of String(numberingXml || '').matchAll(/<w:num w:numId="(\d+)"[^>]*>([\s\S]*?)<\/w:num>/g)) {
    const body = m[2];
    const absId = (body.match(/<w:abstractNumId w:val="(\d+)"/) || [])[1];
    const overrides = new Map();
    for (const o of body.matchAll(/<w:lvlOverride w:ilvl="(\d+)"[^>]*>([\s\S]*?)<\/w:lvlOverride>/g)) {
      const startRaw = (o[2].match(/<w:startOverride w:val="(-?\d+)"/) || [])[1];
      const lvl = o[2].match(/<w:lvl\b[^>]*>([\s\S]*?)<\/w:lvl>/);
      if (startRaw !== undefined) overrides.set(Number(o[1]), { start: Number(startRaw) });
      if (lvl) {
        const b = lvl[1];
        overrides.set(Number(o[1]), {
          ...(overrides.get(Number(o[1])) || {}),
          fmt: (b.match(/<w:numFmt w:val="([^"]+)"/) || [])[1] || undefined,
          text: (b.match(/<w:lvlText w:val="([^"]*)"/) || [])[1] ?? undefined,
        });
      }
    }
    nums.set(m[1], { absId, overrides });
  }
  return { abstracts, nums };
}

/** styles.xml 各段落样式自己的 numPr（numId / ilvl 可分别沿 basedOn 继承）。 */
export function parseStyleNumPr(stylesXml) {
  const map = new Map();
  for (const m of String(stylesXml || '').matchAll(/<w:style [^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)) {
    const pPr = (m[2].match(/<w:pPr>[\s\S]*?<\/w:pPr>/) || [''])[0];
    const np = pPr.match(/<w:numPr>[\s\S]*?<\/w:numPr>/);
    if (!np) continue;
    const numId = (np[0].match(/<w:numId w:val="(\d+)"/) || [])[1];
    const ilvl = (np[0].match(/<w:ilvl w:val="(\d+)"/) || [])[1];
    if (numId === undefined && ilvl === undefined) continue;
    map.set(m[1], { numId, ilvl: ilvl === undefined ? undefined : Number(ilvl) });
  }
  return map;
}

/** 沿 basedOn 取样式的 numPr（numId/ilvl 各自就近继承）。 */
export function resolveStyleNumPr(styleMap, basedOnMap, styleId) {
  let numId;
  let ilvl;
  let cur = styleId;
  const seen = new Set();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const own = styleMap.get(cur);
    if (own) {
      if (numId === undefined && own.numId !== undefined) numId = own.numId;
      if (ilvl === undefined && own.ilvl !== undefined) ilvl = own.ilvl;
    }
    cur = basedOnMap.get(cur);
  }
  return { numId, ilvl };
}

function roman(n, upper) {
  if (n <= 0 || n >= 4000) return String(n);
  const pairs = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
  let out = '';
  let v = n;
  for (const [num, sym] of pairs) while (v >= num) { out += sym; v -= num; }
  return upper ? out.toUpperCase() : out;
}
function letters(n, upper) {
  if (n <= 0) return '';
  let v = n - 1;
  let s = '';
  do { s = String.fromCharCode(97 + (v % 26)) + s; v = Math.floor(v / 26) - 1; } while (v >= 0);
  return upper ? s.toUpperCase() : s;
}
const CN_DIGITS = '零一二三四五六七八九';
function chinese(n) {
  if (n <= 0) return String(n);
  if (n < 10) return CN_DIGITS[n];
  if (n < 20) return '十' + (n % 10 ? CN_DIGITS[n % 10] : '');
  if (n < 100) return CN_DIGITS[Math.floor(n / 10)] + '十' + (n % 10 ? CN_DIGITS[n % 10] : '');
  if (n < 1000) return CN_DIGITS[Math.floor(n / 100)] + '百' + (n % 100 ? (n % 100 < 10 ? '零' + CN_DIGITS[n % 10] : chinese(n % 100).replace(/^一十/, '一十')) : '');
  return String(n);
}

/** numFmt → 显示文字。`none` 表示不显示（占位符展开成空串）。 */
export function formatNumber(n, fmt) {
  switch (fmt) {
    case 'none': return '';
    case 'decimal': return String(n);
    case 'decimalZero': return n < 10 ? '0' + n : String(n);
    case 'lowerLetter': return letters(n, false);
    case 'upperLetter': return letters(n, true);
    case 'lowerRoman': return roman(n, false);
    case 'upperRoman': return roman(n, true);
    case 'chineseCounting':
    case 'chineseCountingThousand':
    case 'ideographTraditional':
    case 'japaneseCounting':
      return chinese(n);
    case 'bullet': return '';
    default: return String(n);
  }
}

/**
 * 逐段复算编号标签。`paragraphs` 是按文档顺序的段落 XML 列表（含表格内段落），
 * 每段通过 `styleOf(p)` / `numPrOf(p)` 取出样式与直写 numPr —— 与 patch 共用同一套。
 * 返回与 paragraphs 等长的数组：该段 Word 里显示的编号文字（含尾随分隔符），无编号为 ''。
 */
export function computeNumberingLabels({ numbering, styleMap, basedOnMap, paragraphs, styleOf, styleNumPr }) {
  const counters = new Map(); // numId -> number[]
  const out = new Array(paragraphs.length);
  for (let k = 0; k < paragraphs.length; k++) out[k] = { text: '', textual: false };
  const labels = out;
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    const styleId = styleOf ? styleOf(p) : (p.match(/<w:pStyle w:val="([^"]+)"/) || [])[1];
    const direct = styleNumPr ? styleNumPr(p) : directNumPr(p);
    if (direct && direct.cancel) continue;
    let numId = direct ? direct.numId : undefined;
    let ilvl = direct ? direct.ilvl : undefined;
    if (numId === undefined || ilvl === undefined) {
      const fromStyle = resolveStyleNumPr(styleMap || new Map(), basedOnMap || new Map(), styleId);
      if (numId === undefined) numId = fromStyle.numId;
      if (ilvl === undefined) ilvl = fromStyle.ilvl;
    }
    if (numId === undefined || numId === '0') continue;
    const num = numbering.nums.get(String(numId));
    if (!num) continue;
    const lvls = numbering.abstracts.get(num.absId);
    if (!lvls) continue;
    const lvlIdx = ilvl === undefined ? 0 : Number(ilvl);
    const override = num.overrides.get(lvlIdx) || {};
    const def = { ...(lvls[lvlIdx] || lvls[0] || {}), ...(override.fmt ? { fmt: override.fmt } : {}), ...(override.text !== undefined ? { text: override.text } : {}) };
    if (!counters.has(String(numId))) counters.set(String(numId), []);
    const c = counters.get(String(numId));
    const start = override.start !== undefined ? override.start : (def.start ?? 1);
    c[lvlIdx] = c[lvlIdx] === undefined ? start : c[lvlIdx] + 1;
    for (let k = lvlIdx + 1; k < 9; k++) c[k] = undefined;
    if (def.fmt === 'bullet') { labels[i] = { text: '', textual: false }; continue; }
    const text = def.text || '';
    const expanded = text.replace(/%([1-9])/g, (_, d) => {
      const k = Number(d) - 1;
      const ldef = lvls[k] || {};
      const lFmt = (num.overrides.get(k) && num.overrides.get(k).fmt) || ldef.fmt || 'decimal';
      let v = c[k];
      if (v === undefined) {
        const lStart = (num.overrides.get(k) && num.overrides.get(k).start) ?? ldef.start ?? 1;
        v = lStart;
      }
      let fmt = lFmt;
      if (def.isLgl && k !== lvlIdx && fmt !== 'decimal' && fmt !== 'none') fmt = 'decimal';
      if (k === lvlIdx && def.fmt) fmt = def.fmt;
      if (k === lvlIdx && def.fmt === 'none') return '';
      return formatNumber(v, fmt);
    });
    const shown = expanded.replace(/[\uE000-\uF8FF]/g, '•');
    labels[i] = { text: shown, textual: labelIsTextual(def.text) };
  }
  return labels;
}

function directNumPr(p) {
  const pPr = (p.match(/<w:pPr>[\s\S]*?<\/w:pPr>/) || [''])[0];
  const np = pPr.match(/<w:numPr>[\s\S]*?<\/w:numPr>/);
  if (!np) return null;
  const numId = (np[0].match(/<w:numId w:val="(\d+)"/) || [])[1];
  const ilvl = (np[0].match(/<w:ilvl w:val="(\d+)"/) || [])[1];
  if (numId === '0') return { cancel: true };
  if (numId === undefined && ilvl === undefined) return null;
  return { numId, ilvl: ilvl === undefined ? undefined : Number(ilvl) };
}

/**
 * 这段编号是否应该把标签写进正文文字（而不是保留为 Markdown 列表）：
 * 模板里带文字前缀/符号的（表1、图1、注1：、附录A、——、示例1：、Table 1、Figure 1…），
 * pandoc 的 GFM 列表表达不了；纯数字定界（%1. / %1) / %1、 / （%1） / 项目符号）保留为列表。
 */
export function labelIsTextual(text) {
  const literal = String(text || '').replace(/%\d/g, '');
  if (!literal) return false;
  if (/^\s*(?:表|图|注|附录|附\s*录|示例|Table|Figure)\s*/i.test(literal)) return true;
  if (/^[—–\-─]{2,}\s*$/.test(literal)) return true; // %1—— / ──
  return false;
}
