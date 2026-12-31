// scripts/lib/page-furniture.mjs —— 页眉 / 页脚 / 背景水印的提取与注入
//
// 为什么单独做：pandoc 生成 docx 时是从零写 document.xml 的，参考模板里的页眉页脚不一定带过来，
// 背景（<w:background>）更是必然丢失。所以：
//   docx -> md 时：把页眉页脚部件、它们引用的图片、section 引用关系、背景设置抽出来，
//                  落到 sidecar 目录（<档案名>.page/），档案 JSON 里只记相对路径与引用表；
//   md -> docx 时：pandoc 出件后，把部件复制回去、补 [Content_Types] 与 rels、
//                  在 sectPr 里挂 headerReference/footerReference（必须排在 pgSz 之前）。
import fs from 'node:fs';
import path from 'node:path';
import { readZip, writeZip } from './zip.mjs';

const BS = String.fromCharCode(92);
const RT = {
  header: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header',
  footer: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer',
};

/** 从 docx 抽出页面装饰；opts.dir 给定时把部件与图片落盘 */
export function extractPageFurniture(docxPath, opts = {}) {
  const parts = readZip(fs.readFileSync(docxPath));
  const doc = (parts.get('word/document.xml') || Buffer.from('')).toString('utf8');
  const docRels = (parts.get('word/_rels/document.xml.rels') || Buffer.from('')).toString('utf8');

  const target = new Map(); // rId -> word/header2.xml
  for (const m of docRels.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = m[0];
    const id = (tag.match(/Id="([^"]+)"/) || [])[1];
    const tgt = (tag.match(/Target="([^"]+)"/) || [])[1];
    const type = (tag.match(/Type="[^"]*\/(\w+)"/) || [])[1];
    if (id && tgt && (type === 'header' || type === 'footer')) target.set(id, 'word/' + tgt.replace(/^\/?word\//, '').replace(/^\//, ''));
  }

  // 逐节收集引用：后面的节覆盖前面的节（Word 里未声明的节会继承上一节）
  const refs = { header: {}, footer: {} };
  let titlePg = false;
  for (const s of doc.matchAll(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/g)) {
    for (const m of s[0].matchAll(/<w:(header|footer)Reference\s+w:type="(\w+)"[^>]*r:id="([^"]+)"/g)) {
      const t = target.get(m[3]);
      if (t) refs[m[1]][m[2]] = t.replace(/^word\//, '');
    }
    if (/<w:titlePg\b/.test(s[0])) titlePg = true;
  }

  const used = new Set([...Object.values(refs.header), ...Object.values(refs.footer)].filter(Boolean));
  const collected = [];
  const mediaFiles = new Map(); // 落盘名 media/xxx -> Buffer
  for (const name of used) {
    const xml = (parts.get('word/' + name) || Buffer.from('')).toString('utf8');
    if (!xml) continue;
    const relsName = 'word/_rels/' + name.replace(/\.xml$/, '') + '.xml.rels';
    const rels = (parts.get(relsName) || Buffer.from('')).toString('utf8');
    const myMedia = [];
    for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      const tag = m[0];
      if (!/Type="[^"]*\/image"/.test(tag)) continue;
      const id = (tag.match(/Id="([^"]+)"/) || [])[1];
      const tgt = (tag.match(/Target="([^"]+)"/) || [])[1] || '';
      const file = 'word/' + tgt.replace(/^(\.\.)\//, '').replace(/^\/?word\//, '');
      const buf = parts.get(file) || parts.get('word/media/' + tgt.split('/').pop());
      if (!buf) continue;
      const base = tgt.split('/').pop();
      mediaFiles.set('media/' + base, buf);
      myMedia.push({ id, file: base });
    }
    collected.push({ name, xml, rels: rels || null, media: myMedia, watermark: /behindDoc="(t|1)"/.test(xml) });
  }

  const settings = (parts.get('word/settings.xml') || Buffer.from('')).toString('utf8');

  // 页眉页脚里引用的样式（pStyle/rStyle/tblStyle）必须一并带走！
  // 否则到 pandoc 模板的 styles.xml 里找不到，制表位/字号/居中全丢 -> 页眉文字变宽并自动换行。
  const styleIds = new Set();
  for (const c of collected)
    for (const m of c.xml.matchAll(/<w:(?:pStyle|rStyle|tblStyle) w:val="([^"]+)"/g)) styleIds.add(m[1]);
  const stylesXml = (parts.get('word/styles.xml') || Buffer.from('')).toString('utf8');
  const blocks = new Map();
  for (const m of stylesXml.matchAll(new RegExp("<w:style" + BS + "b[^>]*>" + "[" + BS + "s" + BS + "S]*?" + "<" + "/" + "w:style>", "g"))) {
    const id = (m[0].match(/w:styleId="([^"]+)"/) || [])[1];
    if (id) blocks.set(id, m[0]);
  }
  const wanted = new Set();
  const addChain = (id, depth = 0) => {
    if (!id || depth > 6 || !blocks.has(id) || wanted.has(id)) return;
    wanted.add(id);
    const b = blocks.get(id);
    for (const ref of ['basedOn', 'next', 'link']) {
      const t = (b.match(new RegExp('<w:' + ref + ' w:val="([^"]+)"')) || [])[1];
      if (t) addChain(t, depth + 1);
    }
  };
  for (const id of styleIds) addChain(id);
  const styleSnippet = wanted.size
    ? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n\n<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      [...wanted].map((id) => blocks.get(id)).join('') + '</w:styles>'
    : null;

  // 主题字体也要带：页眉 run 常用 asciiTheme="minorHAnsi"，源主题是 Calibri 而 pandoc 模板主题是 Aptos（更宽），
  // 同字号下照样会把一行挤爆 -> 换行。
  const theme = parts.get('word/theme/theme1.xml') || null;

  const out = {
    refs,
    titlePg,
    evenAndOddHeaders: /<w:evenAndOddHeaders\b/.test(settings),
    background: (doc.match(/<w:background\b[\s\S]*?(?:\/>|<\/w:background>)/) || [null])[0],
    displayBackgroundShape: /<w:displayBackgroundShape\b/.test(settings),
    styleCount: wanted.size,
    styleIds: [...wanted],
    parts: collected.map((c) => ({ name: c.name, media: c.media.map((m) => m.file), watermark: c.watermark, bytes: c.xml.length })),
  };

  // 没有页眉/页脚部件就**不落 sidecar 目录**：空壳 `.page/` 目录会被模板清单当成
  // 「含页眉页脚」（docxCore.listTemplates 按目录是否存在判），导出时 md2docx 又因为
  // parts 为空不注入、报告里 pageFurniture 是 null，checkFurniture 便把一份合法成品
  // 判成「页眉页脚没有正确注入」——「用没有页眉页脚的 Word 建模板，导出永远失败」
  // 就是这么来的。什么都不写，目录不存在，hasFurniture 才是真话。
  if (opts.dir && collected.length > 0) {
    fs.mkdirSync(path.join(opts.dir, 'media'), { recursive: true });
    for (const c of collected) {
      fs.writeFileSync(path.join(opts.dir, c.name), c.xml);
      if (c.rels) fs.writeFileSync(path.join(opts.dir, c.name.replace(/\.xml$/, '') + '.xml.rels'), c.rels);
    }
    for (const [k, buf] of mediaFiles) fs.writeFileSync(path.join(opts.dir, k), buf);
    if (styleSnippet) fs.writeFileSync(path.join(opts.dir, 'styles.snippet.xml'), styleSnippet);
    if (theme) fs.writeFileSync(path.join(opts.dir, 'theme1.xml'), theme);
    out.theme = !!theme;
    out.dirBase = path.basename(opts.dir);
  }
  return out;
}

/** 注入到已生成的 docx（就地改写） */
export function applyPageFurniture(docxPath, furniture, sidecarDir) {
  const hasParts = !!(furniture && furniture.parts && furniture.parts.length);
  const hasBackground = !!(furniture && furniture.background);
  // 背景（<w:background> + displayBackgroundShape）记在档案 JSON 里，不依赖 sidecar，
  // 所以「只有背景、没有页眉页脚」的模板同样要注入。
  if (!hasParts && !hasBackground) return { applied: false, reason: '档案里没有可注入的页眉页脚部件' };
  const parts = readZip(fs.readFileSync(docxPath));
  let doc = parts.get('word/document.xml').toString('utf8');
  let ct = parts.get('[Content_Types].xml').toString('utf8');
  let rels = parts.get('word/_rels/document.xml.rels').toString('utf8');
  let settings = parts.get('word/settings.xml') ? parts.get('word/settings.xml').toString('utf8') : '';
  let styles = parts.get('word/styles.xml').toString('utf8');

  const loaded = [];
  for (const p of furniture.parts || []) {
    const xmlPath = path.join(sidecarDir, p.name);
    if (!fs.existsSync(xmlPath)) continue;
    const relsPath = xmlPath.replace(/\.xml$/, '.xml.rels');
    loaded.push({ name: p.name, xml: fs.readFileSync(xmlPath, 'utf8'), rels: fs.existsSync(relsPath) ? fs.readFileSync(relsPath, 'utf8') : null, media: p.media || [] });
  }
  if (!loaded.length && !hasBackground) return { applied: false, reason: 'sidecar 目录里找不到部件：' + sidecarDir };

  // 0) 先把页眉页脚引用的样式搬进目标 styles.xml（id 加 pf- 前缀防撞，basedOn/next/link 一起改）
  let stylesApplied = 0;
  const snippetPath = path.join(sidecarDir, 'styles.snippet.xml');
  const idMap = new Map();
  if (fs.existsSync(snippetPath)) {
    const snippet = fs.readFileSync(snippetPath, 'utf8');
    const srcBlocks = [...snippet.matchAll(/<w:style\b[\s\S]*?<\/w:style>/g)].map((m) => m[0]);
    for (const b of srcBlocks) {
      const id = (b.match(/w:styleId="([^"]+)"/) || [])[1];
      if (id) idMap.set(id, 'pf-' + id);
    }
    let add = '';
    for (const b of srcBlocks) {
      let nb = b.replace(/w:styleId="([^"]+)"/, (whole, id) => `w:styleId="${idMap.get(id) || id}"`);
      nb = nb.replace(/<w:(basedOn|next|link) w:val="([^"]+)"/g, (whole, tag, id) => `<w:${tag} w:val="${idMap.get(id) || id}"`);
      nb = nb.replace(/<w:name w:val="([^"]+)"/, (whole, nm) => `<w:name w:val="pf-${nm.replace(/[^A-Za-z0-9_-]/g, '_')}"`);
      add += nb;
      stylesApplied++;
    }
    if (add && styles.includes('</w:styles>')) styles = styles.replace('</w:styles>', add + '</w:styles>');
  }
  // 页眉页脚 XML 里的样式引用改写到 pf- id
  for (const L of loaded) {
    if (!idMap.size) continue;
    L.xml = L.xml.replace(/<w:(pStyle|rStyle|tblStyle) w:val="([^"]+)"/g, (whole, tag, id) => `<w:${tag} w:val="${idMap.get(id) || id}"`);
  }

  // 0b) 主题：用源文档的 theme1.xml 覆盖，保证 asciiTheme/eastAsiaTheme 解析出的字体一致
  let themeApplied = false;
  const themePath = path.join(sidecarDir, 'theme1.xml');
  if (furniture.theme !== false && fs.existsSync(themePath) && parts.has('word/theme/theme1.xml')) {
    parts.set('word/theme/theme1.xml', fs.readFileSync(themePath));
    themeApplied = true;
  }

  // 1) 复制部件 + 图片（图片加 hf- 前缀，避开 pandoc 自己命名的 media）
  let copiedMedia = 0;
  const exts = new Set();
  for (const L of loaded) {
    parts.set('word/' + L.name, Buffer.from(L.xml, 'utf8'));
    let r = L.rels || '';
    for (const base of L.media) {
      const srcFile = path.join(sidecarDir, 'media', base);
      if (!fs.existsSync(srcFile)) continue;
      const dst = 'media/hf-' + base; // 目标必须带 media/ 前缀（相对 word/ 解析）
      parts.set('word/' + dst, fs.readFileSync(srcFile)); // dst 已含 media/ 前缀
      const esc = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      r = r.replace(new RegExp('Target="(?:media/)?' + esc + '"', 'g'), `Target="${dst}"`);
      exts.add(base.split('.').pop().toLowerCase());
      copiedMedia++;
    }
    if (r) parts.set('word/_rels/' + L.name.replace(/\.xml$/, '') + '.xml.rels', Buffer.from(r, 'utf8'));
    const kind = /^header/i.test(L.name) ? 'header' : 'footer';
    if (!new RegExp('PartName="/word/' + L.name + '"').test(ct)) {
      ct = ct.replace('</Types>', `<Override PartName="/word/${L.name}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml"/></Types>`);
    }
  }
  for (const e of exts) {
    const re = new RegExp('Extension="' + e + '"', 'i');
    if (!re.test(ct)) ct = ct.replace('</Types>', `<Default Extension="${e}" ContentType="image/${e === 'jpg' ? 'jpeg' : e}"/></Types>`);
  }

  // 2) document.xml.rels 追加关系
  const usedIds = new Set([...rels.matchAll(/Id="([^"]+)"/g)].map((m) => m[1]));
  const idOf = new Map();
  let n = 900;
  for (const L of loaded) {
    let id = 'rIdPf' + n++;
    while (usedIds.has(id)) id = 'rIdPf' + n++;
    idOf.set(L.name, id);
    const kind = /^header/i.test(L.name) ? 'header' : 'footer';
    rels = rels.replace('</Relationships>', `<Relationship Id="${id}" Type="${RT[kind]}" Target="${L.name}"/></Relationships>`);
  }

  // 3) sectPr 挂引用（headerReference/footerReference 必须排在 pgSz 之前）
  const refXml = [];
  for (const [type, name] of Object.entries(furniture.refs?.header || {})) if (idOf.has(name)) refXml.push(`<w:headerReference w:type="${type}" r:id="${idOf.get(name)}"/>`);
  for (const [type, name] of Object.entries(furniture.refs?.footer || {})) if (idOf.has(name)) refXml.push(`<w:footerReference w:type="${type}" r:id="${idOf.get(name)}"/>`);
  let sectFixed = false;
  if (refXml.length) {
    if (/<w:sectPr\b[^>]*>/.test(doc)) {
      doc = doc.replace(/<w:sectPr\b([^>]*)>/, (whole) => { sectFixed = true; return whole + refXml.join(''); });
    } else if (/<w:sectPr\b[^>]*\/>/.test(doc)) {
      doc = doc.replace(/<w:sectPr\b([^>]*)\/>/, (whole, a) => { sectFixed = true; return `<w:sectPr${a}>${refXml.join('')}</w:sectPr>`; });
    } else doc = doc.replace('</w:body>', `<w:sectPr>${refXml.join('')}</w:sectPr></w:body>`);
    sectFixed = true;
  }
  if (furniture.titlePg && !/<w:titlePg\b/.test(doc)) doc = doc.replace(/(<w:sectPr\b[^>]*>)/, (m) => m + '<w:titlePg/>');

  // 4) 背景与 displayBackgroundShape
  let bgApplied = false;
  if (furniture.background && !/<w:background\b/.test(doc)) {
    doc = doc.replace(/(<w:document\b[^>]*>)/, (m) => m + furniture.background);
    bgApplied = true;
  }
  if (settings) {
    if (furniture.displayBackgroundShape && !/<w:displayBackgroundShape\b/.test(settings)) {
      settings = settings.replace(/(<w:settings\b[^>]*>)/, (m) => m + '<w:displayBackgroundShape/>');
      bgApplied = true;
    }
    if (furniture.evenAndOddHeaders && !/<w:evenAndOddHeaders\b/.test(settings)) settings = settings.replace(/(<w:settings\b[^>]*>)/, (m) => m + '<w:evenAndOddHeaders/>');
  }

  parts.set('word/document.xml', Buffer.from(doc, 'utf8'));
  parts.set('[Content_Types].xml', Buffer.from(ct, 'utf8'));
  parts.set('word/_rels/document.xml.rels', Buffer.from(rels, 'utf8'));
  parts.set('word/styles.xml', Buffer.from(styles, 'utf8'));
  if (settings) parts.set('word/settings.xml', Buffer.from(settings, 'utf8'));
  fs.writeFileSync(docxPath, writeZip([...parts].map(([name, data]) => ({ name, data }))));

  return {
    applied: true,
    headers: loaded.filter((l) => /^header/i.test(l.name)).map((l) => l.name),
    footers: loaded.filter((l) => /^footer/i.test(l.name)).map((l) => l.name),
    media: copiedMedia,
    styles: stylesApplied,
    theme: themeApplied,
    sectPr: sectFixed,
    background: bgApplied,
    watermark: (furniture.parts || []).filter((p) => p.watermark).map((p) => p.name),
  };
}
