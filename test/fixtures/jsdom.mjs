/**
 * Shared jsdom bootstrap for test files that run webview modules in Node.
 *
 * Most tests used to copy-paste the same ~30 lines: create a JSDOM, mirror the
 * browser globals onto `globalThis`, and patch the layout methods jsdom does
 * not implement (ProseMirror's `scrollIntoView` calls `getClientRects`, etc.).
 * Keeping one copy here means a new global or layout stub is added once.
 *
 * Tests that need a custom body, extra globals, or different geometry can pass
 * options or patch the returned `dom` afterwards.
 */
import { JSDOM } from 'jsdom';

const DEFAULT_HTML = '<!doctype html><html><body></body></html>';

/**
 * Install a jsdom window as the test process's browser-like globals.
 *
 * @param {object} [options]
 * @param {string} [options.html] Full HTML document; defaults to an empty body.
 * @param {Record<string, unknown>} [options.globals] Extra globals to install.
 * @returns {JSDOM} The created JSDOM instance.
 */
export function installDom({ html = DEFAULT_HTML, globals = {} } = {}) {
  const dom = new JSDOM(html, { pretendToBeVisual: true });

  const g = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    Range: dom.window.Range,
    DOMParser: dom.window.DOMParser,
    MutationObserver: dom.window.MutationObserver,
    XMLSerializer: dom.window.XMLSerializer,
    getComputedStyle: dom.window.getComputedStyle,
    KeyboardEvent: dom.window.KeyboardEvent,
    MouseEvent: dom.window.MouseEvent,
    WheelEvent: dom.window.WheelEvent,
    Event: dom.window.Event,
    SVGElement: dom.window.SVGElement,
    SVGSVGElement: dom.window.SVGSVGElement,
    requestAnimationFrame: cb => setTimeout(cb, 0),
    cancelAnimationFrame: id => clearTimeout(id),
    getSelection: () => dom.window.getSelection(),
    ...globals,
  };
  for (const [k, v] of Object.entries(g)) {
    try {
      globalThis[k] = v;
    } catch {
      Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    }
  }

  // jsdom 没有布局：ProseMirror 的 scrollIntoView 会调这两个，缺了会异步抛错；
  // 查看层等也会用 getBoundingClientRect 做锚点补偿。打在原型上而不是全局，
  // 因为调用方拿的是元素本身。只补缺失的，不覆盖 jsdom 自己的实现。
  const protos = [
    dom.window.Element.prototype,
    dom.window.Node.prototype,
    dom.window.Text.prototype,
    dom.window.HTMLElement.prototype,
    dom.window.Range.prototype,
  ];
  for (const proto of protos) {
    if (!proto.getClientRects) {
      proto.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} });
    }
    if (!proto.getBoundingClientRect) {
      proto.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
    }
  }
  if (!dom.window.document.elementFromPoint) dom.window.document.elementFromPoint = () => null;

  return dom;
}
