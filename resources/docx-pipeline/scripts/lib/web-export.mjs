// scripts/lib/web-export.mjs —— Markdown → 单文件 HTML / EPUB 3 的共享实现。
//
// 复用文档管线已有能力：mermaid 围栏识别与 PNG 渲染（lib/mermaid-fences + render-mermaid）、
// 分页符处理口径、以及
// pandoc 的 gfm+tex_math_dollars 数学解析。两种格式只在 pandoc 目标、元数据与
// 输出自检上不同，公共流程放在这里，md2html.mjs / md2epub.mjs 只解析参数。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scanMermaidFences, scanPlantumlFences, replaceFences } from './mermaid-fences.mjs';
import { readZip, writeZip } from './zip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.dirname(HERE);
const STYLES = path.join(path.dirname(SCRIPTS), 'styles');
const RENDER_MERMAID = path.join(SCRIPTS, 'render-mermaid.mjs');
const RENDER_PLANTUML = path.join(SCRIPTS, 'render-plantuml.mjs');

const FENCE_LINE = /^([ \t]*)(`{3,}|~{3,})(.*)$/;
const PAGEBREAK_LINE = /^[ \t]{0,3}<!--[ \t]*pagebreak[ \t]*-->[ \t]*$/i;
const TOC_LINE = /^[ \t]{0,3}\[toc\][ \t]*$/i;
const HEADING_LINE = /^(#{1,6})[ \t]+(.+?)[ \t]*$/;
const PAGEBREAK_HTML = '<div class="page-break" style="break-after: page; page-break-after: always;"></div>';

function stripBlockquote(line) {
  return line.replace(/^(?:[ \t]{0,3}>[ \t]?)+/, '');
}

function makeFenceTracker() {
  let fenceChar = '';
  let fenceLen = 0;
  return (line) => {
    const m = FENCE_LINE.exec(stripBlockquote(line));
    if (!fenceChar) {
      if (!m) return false;
      // 开围栏：语言标记不能含空白/反引号；否则只是行内代码。
      if (m[2][0] === '`' && m[3].includes('`')) return false;
      fenceChar = m[2][0];
      fenceLen = m[2].length;
      return true;
    }
    if (m && m[2][0] === fenceChar && m[2].length >= fenceLen && m[3].trim() === '') {
      fenceChar = '';
      fenceLen = 0;
    }
    return true;
  };
}

function splitFrontMatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { meta: {}, body: markdown };
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (m) meta[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '');
  }
  return { meta, body: markdown.slice(match[0].length) };
}

function plainInline(text) {
  return text
    .replace(/<[^>]+>/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/\\([\\`*{}[\]()#+\-.!_>])/g, '$1')
    .trim();
}

function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Add stable anchor ids to headings and replace `[toc]` markers with a link list. */
function annotateHeadingsAndToc(markdown, tocDepth) {
  const lines = markdown.split(/\r?\n/);
  const inFence = makeFenceTracker();
  const annotated = [];
  const headings = [];
  let rawHtmlHeadings = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (inFence(line)) {
      annotated.push(line);
      continue;
    }
    let prefix = '';
    let rest = line;
    for (let guard = 0; guard < 6; guard += 1) {
      const pm = rest.match(/^(?: {0,3}>[ \t]?| {0,3}(?:[-+*]|[0-9]{1,9}[.)])[ \t]+)/);
      if (!pm) break;
      prefix += pm[0];
      rest = rest.slice(pm[0].length);
    }
    const atx = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*$/.exec(rest);
    if (atx) {
      const rawTitle = atx[2].replace(/[ \t]+#+[ \t]*$/, '');
      const level = atx[1].length;
      const id = `sec-${headings.length + 1}`;
      headings.push({ level, text: plainInline(rawTitle), id });
      annotated.push(`${prefix}${atx[1]} <span id="${id}"></span>${rawTitle}`);
      continue;
    }
    const withoutInlineCode = rest.replace(/`[^`]*`/g, '');
    const htmlHeadingCount = (withoutInlineCode.match(/<h[1-6]\b/gi) || []).length;
    if (htmlHeadingCount > 0) rawHtmlHeadings += htmlHeadingCount + (0);
    const nextLine = lines[i + 1];
    const nextStripped = nextLine === undefined ? undefined : stripBlockquote(nextLine);
    if (
      nextLine !== undefined
      && rest.trim() !== ''
      && !/^ {0,3}(?:`{3,}|~{3,})/.test(rest)
      && nextStripped !== undefined
      && /^ {0,3}(=+|-+)[ \t]*$/.test(nextStripped)
    ) {
      const level = /^ {0,3}=/.test(nextStripped) ? 1 : 2;
      const id = `sec-${headings.length + 1}`;
      const titleText = rest.replace(/^ {0,3}/, '');
      headings.push({ level, text: plainInline(titleText), id });
      annotated.push(`<span id="${id}"></span>${titleText}`);
      annotated.push(nextLine);
      i += 1;
      continue;
    }
    annotated.push(line);
  }

  const tocLines = ['**目录**', ''];
  const visible = headings.filter(heading => heading.level <= tocDepth);
  if (visible.length > 0) {
    const base = Math.min(...visible.map(heading => heading.level));
    for (const heading of visible) {
      const indent = '  '.repeat(Math.max(0, heading.level - base));
      tocLines.push(`${indent}- [${heading.text.replace(/[[\]]/g, '\\$&')}](#${heading.id})`);
    }
  } else {
    tocLines.length = 0;
  }
  const tocMarkdown = tocLines.join('\n');

  const out = [];
  const inFence2 = makeFenceTracker();
  let tocReplaced = 0;
  for (const line of annotated) {
    if (inFence2(line)) {
      out.push(line);
      continue;
    }
    if (TOC_LINE.test(line)) {
      tocReplaced += 1;
      if (tocMarkdown) out.push('', tocMarkdown, '');
      continue;
    }
    out.push(line);
  }
  return {
    markdown: out.join('\n'),
    headings,
    totalHeadings: headings.length + rawHtmlHeadings,
    tocReplaced,
  };
}

/** Standalone `<!-- pagebreak -->` lines become a raw HTML block with print/ebook page break CSS. */
function replacePageBreaksForWeb(markdown) {
  const lines = markdown.split(/\r?\n/);
  const inFence = makeFenceTracker();
  const out = [];
  let markers = 0;
  for (const line of lines) {
    if (!inFence(line) && PAGEBREAK_LINE.test(line)) {
      markers += 1;
      if (out.length > 0 && out[out.length - 1].trim() !== '') out.push('');
      out.push(PAGEBREAK_HTML);
      out.push('');
      continue;
    }
    out.push(line);
  }
  return { markdown: out.join('\n'), markers };
}

function firstHeading(body) {
  const inFence = makeFenceTracker();
  for (const line of body.split(/\r?\n/)) {
    if (inFence(line)) continue;
    const m = /^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
    if (m) return plainInline(m[1]);
  }
  return '';
}

function runMermaid(workDir, src, fences, mermaidScale) {
  const args = [RENDER_MERMAID, src, '--out-dir=' + path.join(workDir, 'assets'), '--scale=' + mermaidScale];
  const rr = spawnSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 1 << 26 });
  let report;
  try {
    const s = (rr.stdout || '').trim();
    report = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
  } catch {
    report = { raw: rr.stdout, stderr: rr.stderr, images: [], failed: [] };
  }
  return { status: rr.status, report, stdout: rr.stdout || '', stderr: rr.stderr || '' };
}

function runPandoc(args) {
  const r = spawnSync('pandoc', args, { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.error) {
    if (r.error.code === 'ENOENT') {
      throw new Error('未安装 pandoc 3.x（PATH 里找不到 pandoc），无法导出。安装：winget install --id JohnMacFarlane.Pandoc');
    }
    throw new Error(`pandoc 启动失败：${r.error.message}`);
  }
  if (r.status !== 0) {
    const detail = `${r.stderr || ''}${r.stdout || ''}`.trim().slice(0, 800);
    throw new Error(`pandoc 转换失败（退出码 ${r.status}）${detail ? `：${detail}` : ''}`);
  }
  return r;
}

function countHtmlStats(html) {
  const h = html.match(/<h[1-6]\b/gi) || [];
  const tables = html.match(/<table\b/gi) || [];
  const imgs = html.match(/<img\b/gi) || [];
  return { headings: h.length, tables: tables.length, images: imgs.length };
}

function inspectEpub(file) {
  const buf = fs.readFileSync(file);
  const parts = readZip(buf);
  const text = name => (parts.get(name) ? parts.get(name).toString('utf8') : '');
  const names = [...parts.keys()];
  const container = text('META-INF/container.xml');
  const opfMatch = container.match(/full-path="([^"]+)"/);
  const opfPath = opfMatch ? opfMatch[1] : names.find(name => name.endsWith('.opf')) || '';
  const opf = opfPath ? text(opfPath) : '';
  const navPath = names.find(name => /(^|\/)nav\.xhtml$/i.test(name)) || names.find(name => /\.ncx$/i.test(name)) || '';
  const contentFiles = names.filter(name =>
    /\.x?html$/i.test(name) && !/(^|\/)(nav|toc|title_page)\.x?html$/i.test(name)
  );
  const content = contentFiles.map(text).join('\n');
  const images = names.filter(name => /\.(png|jpe?g|gif|svg|webp)$/i.test(name));
  return {
    mimetype: text('mimetype'),
    opfPath,
    opf,
    names,
    navPath,
    content,
    stats: {
      headings: (content.match(/<h[1-6]\b/gi) || []).length,
      tables: (content.match(/<table\b/gi) || []).length,
      images: images.length,
      xhtml: contentFiles.length,
      entries: names.length,
      bytes: buf.length,
    },
  };
}

function countMarkdownTables(markdown) {
  const lines = markdown.split(/\r?\n/);
  const inFence = makeFenceTracker();
  let count = 0;
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (inFence(lines[i])) continue;
    if (lines[i].includes('|') && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1])) {
      count += 1;
      i += 1;
      while (i + 1 < lines.length && lines[i + 1].includes('|') && lines[i + 1].trim().length > 0) i += 1;
    }
  }
  return count;
}

export function exportWebDocument(options) {
  const {
    format,
    src,
    out,
    title: titleOverride = '',
    author: authorOverride = '',
    lang: langOverride = '',
    tocDepth = 3,
    noMermaid = false,
    keepMermaidCode = false,
    mermaidScale = 2,
    css: cssOverride = '',
  } = options;
  if (format !== 'html' && format !== 'epub') throw new Error(`不支持的格式：${format}`);
  const srcAbs = path.resolve(src);
  const outAbs = path.resolve(out || srcAbs.replace(/\.[^./\\]+$/, '') + `.${format}`);
  const full = fs.readFileSync(srcAbs, 'utf8');
  const { meta, body } = splitFrontMatter(full);
  const title = titleOverride || meta.title || firstHeading(body) || path.basename(srcAbs, path.extname(srcAbs));
  const author = authorOverride || meta.author || '';
  const lang = langOverride || meta.lang || 'zh-CN';
  const date = meta.date || '';

  const warnings = [];
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-web-'));
  let mermaidImages = 0;
  let plantumlImages = 0;
  let pageBreaks = 0;
  let tocReplaced = 0;
  let headings = [];
  let totalHeadings = 0;
  try {
    let processed = body;

    const fences = scanMermaidFences(body);
    const pumlFences = scanPlantumlFences(body);
    const unclosed = [
      ...fences.filter(fence => !fence.closed).map(fence => ({ line: fence.line, lang: 'mermaid' })),
      ...pumlFences.filter(fence => !fence.closed).map(fence => ({ line: fence.line, lang: 'PlantUML' })),
    ];
    if (unclosed.length > 0) {
      throw new Error(
        `第 ${unclosed.map(f => `${f.line}（${f.lang}）`).join('、')} 行的围栏没有闭合（缺少结尾的 \`\`\`）。` +
        '未闭合的围栏会延伸到文末，替换成图片会吞掉后面的正文；请先补上闭合围栏。'
      );
    }
    const workSrc = path.join(work, 'doc.mdtxt');
    fs.writeFileSync(workSrc, body, 'utf8');
    const assetDir = path.join(work, 'assets');
    let renderedMermaid = false;
    let renderedPlantuml = false;
    let mermaidImgs = [];
    let pumlImgs = [];
    if (fences.length > 0 && !noMermaid && !keepMermaidCode) {
      const rendered = runMermaid(work, workSrc, fences, mermaidScale);
      const images = Array.isArray(rendered.report.images) ? rendered.report.images : [];
      if (rendered.status !== 0 && !keepMermaidCode) {
        const detail = `${rendered.stdout}${rendered.stderr}`.trim().slice(0, 500);
        throw new Error('mermaid 渲染失败，已中止（不让缺图的文档溜出去）。' + (detail ? ` ${detail}` : ''));
      }
      if (rendered.status === 0 && images.length !== fences.length) {
        throw new Error(`mermaid 块 ${fences.length} 个，只拿到 ${images.length} 张图，已中止（不会静默丢图）。`);
      }
      if (rendered.status === 0) {
        mermaidImgs = images;
        mermaidImages = images.length;
        renderedMermaid = true;
      }
    }
    if (pumlFences.length > 0) {
      const rr = spawnSync(process.execPath, [RENDER_PLANTUML, workSrc, '--out-dir=' + assetDir, '--prefix=puml', '--scale=' + mermaidScale], {
        encoding: 'utf8',
        maxBuffer: 1 << 26,
      });
      let report = null;
      try {
        const out = (rr.stdout || '').trim();
        report = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
      } catch { report = { raw: rr.stdout, stderr: rr.stderr, images: [], failed: [] }; }
      const images = Array.isArray(report.images) ? report.images : [];
      if (rr.status !== 0) {
        const detail = `${rr.stdout || ''}${rr.stderr || ''}`.trim().slice(0, 500);
        throw new Error('PlantUML 渲染失败，已中止（不让缺图的文档溜出去）。' + (detail ? ` ${detail}` : ''));
      }
      if (images.length !== pumlFences.length) {
        throw new Error(`PlantUML 块 ${pumlFences.length} 个，只拿到 ${images.length} 张图，已中止（不会静默丢图）。`);
      }
      pumlImgs = images;
      plantumlImages = images.length;
      renderedPlantuml = true;
    }

    const diagramFences = [];
    if (renderedMermaid) for (const fence of fences) diagramFences.push({ ...fence, kind: 'mermaid' });
    if (renderedPlantuml) for (const fence of pumlFences) diagramFences.push({ ...fence, kind: 'plantuml' });
    diagramFences.sort((a, b) => a.start - b.start);
    if (diagramFences.length > 0) {
      let mi = 0;
      let pi = 0;
      processed = replaceFences(body, diagramFences, fence => {
        const im = fence.kind === 'mermaid' ? mermaidImgs[mi++] : pumlImgs[pi++];
        return im ? `\n![${im.alt}](${im.file})\n` : '\n';
      });
    }

    const pb = replacePageBreaksForWeb(processed);
    processed = pb.markdown;
    pageBreaks = pb.markers;

    const annotated = annotateHeadingsAndToc(processed, tocDepth);
    processed = annotated.markdown;
    headings = annotated.headings;
    totalHeadings = annotated.totalHeadings;
    tocReplaced = annotated.tocReplaced;

    const finalMd = path.join(work, 'final.mdtxt');
    fs.writeFileSync(finalMd, processed, 'utf8');

    const cssPath = cssOverride
      ? path.resolve(cssOverride)
      : path.join(STYLES, format === 'html' ? 'html.css' : 'epub.css');
    if (!fs.existsSync(cssPath)) throw new Error('样式表不存在：' + cssPath);

    const resourcePath = [path.dirname(srcAbs), work].join(path.delimiter);
    const reader = 'gfm+tex_math_dollars';
    const args = [
      finalMd,
      '-f', reader,
      '-t', format === 'html' ? 'html5' : 'epub3',
      '-o', outAbs,
      '--math-method=mathml',
      '--css=' + cssPath,
      '--resource-path=' + resourcePath,
    ];
    if (format === 'html') {
      args.push('--standalone', '--embed-resources');
      args.push('--metadata', `pagetitle=${title}`);
      args.push('--metadata', `lang=${lang}`);
      if (author) args.push('--metadata', `author=${author}`);
    } else {
      args.push('--metadata', `title=${title}`);
      args.push('--metadata', `lang=${lang}`);
      if (author) args.push('--metadata', `author=${author}`);
      if (date) args.push('--metadata', `date=${date}`);
      args.push('--toc', `--toc-depth=${tocDepth}`, '--epub-title-page=false');
    }
    runPandoc(args);
    if (!fs.existsSync(outAbs) || fs.statSync(outAbs).size === 0) {
      throw new Error(`pandoc 没有生成有效输出：${outAbs}`);
    }

    if (format === 'html') {
      const html = fs.readFileSync(outAbs, 'utf8');
      const stats = countHtmlStats(html);
      const bytes = fs.statSync(outAbs).size;
      if (stats.headings !== totalHeadings) {
        warnings.push(`HTML 标题数 ${stats.headings} 与源文档 ${totalHeadings} 个标题不一致`);
      }
      const sourceTables = countMarkdownTables(processed);
      if (sourceTables > 0 && stats.tables !== sourceTables) {
        warnings.push(`HTML 表格数 ${stats.tables} 与源文档 ${sourceTables} 个表格不一致`);
      }
      const externalImgs = html.match(/<img\b[^>]*\bsrc="(?!data:)[^"]*"/gi) || [];
      if (externalImgs.length > 0) warnings.push(`${externalImgs.length} 张图片没有内嵌到 HTML`);
      if (tocReplaced > 0 && !html.includes('href="#sec-')) warnings.push('HTML 目录里没有生成锚点链接');
      if (mermaidImages + plantumlImages > 0 && stats.images < mermaidImages + plantumlImages) {
        warnings.push('HTML 里的渲染图片少于图表数量');
      }
      return {
        ok: true,
        format,
        out: outAbs,
        title,
        source: { headings: totalHeadings, tables: sourceTables, mermaid: fences.length, plantuml: pumlFences.length, pageBreaks },
        output: { ...stats, bytes },
        warnings,
      };
    }

    const stripInjectedTitle = !headings.some(heading => heading.level === 1);
    {
      const parts = readZip(fs.readFileSync(outAbs));
      let changed = false;
      for (const [name, data] of [...parts]) {
        if (!/\.x?html$/i.test(name)) continue;
        if (/(^|\/)(nav|toc|title_page)\.x?html$/i.test(name)) continue;
        let next = data.toString('utf8');
        if (stripInjectedTitle) {
          const injected = /<h1[^>]*class="[^"]*\bunnumbered\b[^"]*"[^>]*>[\s\S]*?<\/h1>\s*/i;
          if (injected.test(next)) {
            next = next.replace(injected, '');
            // pandoc 为自动书名标题套了一层 level1.unnumbered 外壳 section；去掉它
            // 避免留下重复 id 的空 section。
            const openRe = /<section[^>]*class="[^"]*\blevel1\b[^"]*\bunnumbered\b[^"]*"[^>]*>\s*(?=<section\b)/;
            if (openRe.test(next)) {
              next = next.replace(openRe, '');
              const bodyClose = next.lastIndexOf('</body>');
              const lastSec = bodyClose >= 0 ? next.lastIndexOf('</section>', bodyClose) : -1;
              if (lastSec >= 0) next = next.slice(0, lastSec) + next.slice(lastSec + '</section>'.length);
            }
          }
        }
        if (next !== data.toString('utf8')) {
          parts.set(name, Buffer.from(next, 'utf8'));
          changed = true;
        }
      }
      if (changed) {
        fs.writeFileSync(outAbs, writeZip([...parts].map(([name, data]) => ({ name, data }))));
      }
    }
    const epub = inspectEpub(outAbs);
    if (epub.mimetype.trim() !== 'application/epub+zip') {
      warnings.push('EPUB mimetype 不是 application/epub+zip');
    }
    if (!epub.opfPath || !epub.opf.includes('<dc:title')) {
      warnings.push('EPUB 包文档（OPF）缺少 dc:title');
    }
    if (!epub.navPath) warnings.push('EPUB 缺少导航目录（nav.xhtml / toc.ncx）');
    if (!epub.content.trim()) warnings.push('EPUB 里没有正文 XHTML');
    if (epub.stats.headings !== totalHeadings) {
      warnings.push(`EPUB 标题数 ${epub.stats.headings} 与源文档 ${totalHeadings} 个标题不一致`);
    }
    if (mermaidImages + plantumlImages > 0 && epub.stats.images < mermaidImages + plantumlImages) {
      warnings.push('EPUB 里的渲染图片少于图表数量');
    }
    if (pageBreaks > 0 && !epub.content.includes('page-break')) {
      warnings.push('EPUB 正文里没有找到分页标记');
    }
    if (tocReplaced > 0 && !/href="[^"]*#sec-/.test(epub.content)) {
      warnings.push('EPUB 正文目录里没有生成锚点链接');
    }
    const sourceTables = countMarkdownTables(processed);
    return {
      ok: true,
      format,
      out: outAbs,
      title,
      source: { headings: totalHeadings, tables: sourceTables, mermaid: fences.length, plantuml: pumlFences.length, pageBreaks },
      output: epub.stats,
      warnings,
    };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
