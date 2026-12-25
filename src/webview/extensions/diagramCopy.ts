/**
 * 把放大查看层里的 Mermaid 图复制成图片（PNG）到剪贴板。
 *
 * 为什么是「SVG → canvas → PNG」而不是直接复制 SVG 文本：用户要的是能贴进
 * Word / 聊天软件 / 文档里的**图片**（SVG 文本贴出去多数软件只当纯文字）。
 * 画布先铺白底：redux-color 主题的节点底色是白、文字是深色 #28253D，透明底
 * 贴到深色窗口里会看不清字；编辑器里与导出的 DOCX 也都是白底。
 *
 * 拆成可注入的小工具（`CopyEnv`）是为了能在 jsdom 里钉住状态机：
 *   - 成功：`ClipboardItem` 写 `image/png` → 返回 `'png'`；
 *   - PNG 路径失败（无 canvas / 无 ClipboardItem / 无权限）→ 退回复制 SVG 文本
 *     （`navigator.clipboard.writeText`）→ 返回 `'svg'`，至少不白按；
 *   - 两条都失败 → `'failed'`。
 */

export type CopyOutcome = 'png' | 'svg' | 'failed';

/** 画布放大倍数：2x 在常见屏幕上字迹清晰，文件也不会太大。 */
export const COPY_SCALE = 2;

export interface CopyEnv {
  write?: (items: ClipboardItem[]) => Promise<void>;
  writeText?: (text: string) => Promise<void>;
  rasterize?: (svgText: string, width: number, height: number, scale: number) => Promise<Blob | null>;
  ClipboardItemCtor?: typeof ClipboardItem;
}

/** 读图在放大层里的像素尺寸（`diagramViewer` 已写成具体 width/height）。 */
export function diagramPixelSize(svg: SVGSVGElement): { width: number; height: number } {
  const width = Number(svg.getAttribute('width')) || 0;
  const height = Number(svg.getAttribute('height')) || 0;
  if (width > 0 && height > 0) return { width, height };
  const box = svg.viewBox?.baseVal;
  if (box && box.width > 0 && box.height > 0) return { width: box.width, height: box.height };
  return { width: 800, height: 600 };
}

/**
 * 生成可独立解码的 SVG 文本：补 `xmlns`（`Image` 加载 blob 时必需），保留
 * 显式像素宽高，去掉任何 `style`（mermaid 的 `max-width` 会把它缩回编辑区宽）。
 */
export function svgMarkupForCopy(svg: SVGSVGElement): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const size = diagramPixelSize(svg);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(Math.round(size.width)));
  clone.setAttribute('height', String(Math.round(size.height)));
  clone.removeAttribute('style');
  return new XMLSerializer().serializeToString(clone);
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('SVG 图片加载失败'));
    img.src = url;
  });
}

/** 浏览器里的默认光栅化：SVG 文本 → 白底 PNG Blob。 */
async function rasterizeSvg(svgText: string, width: number, height: number, scale: number): Promise<Blob | null> {
  const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 把放大层里显示的图复制到剪贴板：优先 PNG，失败退回 SVG 文本。 */
export async function copyDiagramImage(svg: SVGSVGElement, env: CopyEnv = {}): Promise<CopyOutcome> {
  const size = diagramPixelSize(svg);
  const svgText = svgMarkupForCopy(svg);

  const write = env.write ?? navigator.clipboard?.write?.bind(navigator.clipboard);
  const ClipCtor = env.ClipboardItemCtor
    ?? (typeof ClipboardItem !== 'undefined' ? ClipboardItem : undefined);
  const rasterize = env.rasterize ?? rasterizeSvg;

  if (write && ClipCtor) {
    try {
      const png = await rasterize(svgText, size.width, size.height, COPY_SCALE);
      if (png) {
        await write([new ClipCtor({ 'image/png': png })]);
        return 'png';
      }
    } catch {
      /* 继续走文本兜底 */
    }
  }

  const writeText = env.writeText ?? navigator.clipboard?.writeText?.bind(navigator.clipboard);
  if (writeText) {
    try {
      await writeText(svgText);
      return 'svg';
    } catch {
      /* 落到 failed */
    }
  }
  return 'failed';
}
