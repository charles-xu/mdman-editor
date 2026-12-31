/** Render vector regions of a PDF page to PNG with the local Chromium + PDF.js. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createChromium, findBrowser, rmTemp } from './chromium.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VENDOR = path.resolve(HERE, '../../vendor/pdfjs');

function buildHtml(pdfPath) {
  const entry = pathToFileURL(path.join(VENDOR, 'pdf.min.mjs')).href;
  const worker = pathToFileURL(path.join(VENDOR, 'pdf.worker.min.mjs')).href;
  const cmaps = pathToFileURL(path.join(VENDOR, 'cmaps')).href + '/';
  const fonts = pathToFileURL(path.join(VENDOR, 'standard_fonts')).href + '/';
  return `<!doctype html><meta charset="utf-8"><body><script type="module">
import * as pdfjsLib from ${JSON.stringify(entry)};
pdfjsLib.GlobalWorkerOptions.workerSrc = ${JSON.stringify(worker)};
window.__pdfPromise = pdfjsLib.getDocument({
  url: ${JSON.stringify(pathToFileURL(pdfPath).href)},
  cMapUrl: ${JSON.stringify(cmaps)},
  cMapPacked: true,
  standardFontDataUrl: ${JSON.stringify(fonts)},
}).promise;
const pageCache = new Map();
window.__renderRegion = async (pageNumber, rect, scale) => {
  const pdf = await window.__pdfPromise;
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const cacheKey = pageNumber + ':' + scale;
  let full = pageCache.get(cacheKey);
  if (!full) {
    full = document.createElement('canvas');
    full.width = Math.ceil(viewport.width);
    full.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: full.getContext('2d'), viewport }).promise;
    pageCache.set(cacheKey, full);
  }
  const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(rect);
  const sx = Math.max(0, Math.floor(Math.min(x1, x2)));
  const sy = Math.max(0, Math.floor(Math.min(y1, y2)));
  const sw = Math.min(full.width - sx, Math.ceil(Math.abs(x2 - x1)));
  const sh = Math.min(full.height - sy, Math.ceil(Math.abs(y2 - y1)));
  if (sw <= 0 || sh <= 0) return null;
  const out = document.createElement('canvas');
  out.width = sw;
  out.height = sh;
  out.getContext('2d').drawImage(full, sx, sy, sw, sh, 0, 0, sw, sh);
  return out.toDataURL('image/png');
};
window.__pdfReady = true;
</script>`;
}

/**
 * Render PDF regions ({ pageNumber, x0, y0, x1, y1 } in PDF coordinates).
 * Returns null when no local Chrome/Edge is available; throws on render failure.
 */
export async function renderPdfRegions(pdfPath, regions, options = {}) {
  if (!regions || regions.length === 0) return [];
  const browser = findBrowser(['PDF_BROWSER', 'MERMAID_BROWSER', 'PLANTUML_BROWSER']);
  if (!browser) return null;
  if (!fs.existsSync(path.join(VENDOR, 'pdf.min.mjs'))) {
    throw new Error('内置 PDF 渲染器缺失，请重装扩展。');
  }
  const scale = Number(options.scale) || 2;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-pdf-region-'));
  const htmlPath = path.join(work, 'render.html');
  fs.writeFileSync(htmlPath, buildHtml(pdfPath));
  const chromium = createChromium({ browser, tmpDir: work });
  try {
    await chromium.ensure();
    const send = (method, params) => chromium.cdp.send(method, params, chromium.sessionId);
    await send('Page.navigate', { url: pathToFileURL(htmlPath).href });
    let ready = false;
    for (let i = 0; i < 400; i += 1) {
      const result = await send('Runtime.evaluate', {
        expression: 'window.__pdfReady === true',
        returnByValue: true,
      });
      if (result?.result?.value === true) { ready = true; break; }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    if (!ready) throw new Error('等待 PDF 渲染页面加载超时');
    const rendered = [];
    for (const region of regions) {
      const rect = [region.x0, region.y0, region.x1, region.y1];
      const response = await send('Runtime.evaluate', {
        expression: `window.__renderRegion(${JSON.stringify(region.pageNumber)}, ${JSON.stringify(rect)}, ${scale})`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (response.exceptionDetails) {
        throw new Error(response.exceptionDetails.text || 'PDF 区域渲染失败');
      }
      const dataUrl = response?.result?.value;
      if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) continue;
      rendered.push({ region, png: Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64') });
    }
    return rendered;
  } finally {
    await chromium.close().catch(() => {});
    rmTemp(work);
  }
}
