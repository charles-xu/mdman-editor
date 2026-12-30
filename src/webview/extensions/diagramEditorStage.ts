/** Zoom/pan stage for the diagram editor's live preview. */
import { sanitizeSvg } from './svgSanitize';

const MIN_SCALE = 0.25;
const MAX_SCALE = 8;

function diagramSize(svg: SVGSVGElement): { width: number; height: number } {
  const box = svg.viewBox?.baseVal;
  const naturalWidth = box && box.width > 0 ? box.width : Number(svg.getAttribute('width')) || 0;
  const naturalHeight = box && box.height > 0 ? box.height : Number(svg.getAttribute('height')) || 0;
  const width = naturalWidth > 0 ? naturalWidth : 900;
  const height = naturalHeight > 0 ? naturalHeight : Math.round(width * 0.6);
  return { width, height };
}

export interface DiagramStageOptions {
  previewPane: HTMLElement;
  stage: HTMLElement;
  onScaleChange?: (percent: number) => void;
}

export interface DiagramStageHandle {
  setSvg(rawSvg: string): void;
  reset(): void;
  actualSize(): void;
  zoomStep(factor: number): void;
  getSvg(): SVGSVGElement | null;
  destroy(): void;
}

export function createDiagramStage(options: DiagramStageOptions): DiagramStageHandle {
  const { previewPane, stage } = options;
  let scale = 1;
  let offsetX = 0;
  let offsetY = 0;
  let fitWidth = 1;
  let naturalWidth = 1;
  let currentSvg: SVGSVGElement | null = null;
  let dragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let originX = 0;
  let originY = 0;

  const apply = (): void => {
    stage.style.transform = `translate(${offsetX}px, ${offsetY}px) scale(${scale})`;
    previewPane.classList.toggle('is-zoomed', scale > 1);
    const naturalScale = naturalWidth / Math.max(1, fitWidth);
    options.onScaleChange?.(Math.round((scale / naturalScale) * 100));
  };

  function reset(): void {
    scale = 1;
    offsetX = 0;
    offsetY = 0;
    apply();
  }

  function actualSize(): void {
    scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, naturalWidth / Math.max(1, fitWidth)));
    offsetX = 0;
    offsetY = 0;
    apply();
  }

  function zoomAt(clientX: number, clientY: number, factor: number): void {
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * factor));
    if (next === scale) return;
    const ratio = next / scale;
    const rect = stage.getBoundingClientRect();
    const centreX = rect.left + rect.width / 2;
    const centreY = rect.top + rect.height / 2;
    offsetX += (clientX - centreX) * (1 - ratio);
    offsetY += (clientY - centreY) * (1 - ratio);
    scale = next;
    if (scale === MIN_SCALE) { offsetX = 0; offsetY = 0; }
    apply();
  }

  function zoomStep(factor: number): void {
    const rect = previewPane.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  }

  function setSvg(rawSvg: string): void {
    const clean = sanitizeSvg(rawSvg);
    if (!clean) throw new Error('SVG 净化后为空');
    const template = document.createElement('div');
    template.innerHTML = clean;
    const svg = template.querySelector('svg');
    if (!svg) throw new Error('渲染结果不是 SVG');
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.removeAttribute('style');
    clone.removeAttribute('width');
    clone.removeAttribute('height');
    const size = diagramSize(clone);
    naturalWidth = size.width;
    const paneWidth = previewPane.clientWidth || 800;
    const paneHeight = previewPane.clientHeight || 600;
    const maxWidth = Math.max(160, paneWidth * 0.92);
    const maxHeight = Math.max(120, paneHeight * 0.92);
    // Fit fills the preview area: large diagrams shrink, small ones grow (capped at 2x).
    const fitScale = Math.min(2, maxWidth / size.width, maxHeight / size.height);
    const width = size.width * fitScale;
    const height = size.height * fitScale;
    fitWidth = width;
    clone.setAttribute('width', String(Math.round(width)));
    clone.setAttribute('height', String(Math.round(height)));
    stage.replaceChildren(clone);
    currentSvg = clone;
    apply();
  }

  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const steps = event.deltaY > 0 ? -1 : 1;
    zoomAt(event.clientX, event.clientY, steps > 0 ? 1.15 : 1 / 1.15);
  };
  const onMouseDown = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    originX = offsetX;
    originY = offsetY;
    previewPane.classList.add('is-dragging');
  };
  const onMouseMove = (event: MouseEvent): void => {
    if (!dragging) return;
    offsetX = originX + (event.clientX - dragStartX);
    offsetY = originY + (event.clientY - dragStartY);
    apply();
  };
  const endDrag = (): void => {
    dragging = false;
    previewPane.classList.remove('is-dragging');
  };

  previewPane.addEventListener('wheel', onWheel, { passive: false });
  previewPane.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', endDrag);

  return {
    setSvg,
    reset,
    actualSize,
    zoomStep,
    getSvg: () => currentSvg,
    destroy: () => {
      previewPane.removeEventListener('wheel', onWheel);
      previewPane.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', endDrag);
    },
  };
}
