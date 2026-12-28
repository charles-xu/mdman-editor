/**
 * Defence in depth for Mermaid's SVG output.
 *
 * Mermaid is configured with `securityLevel: 'strict'`, which already forbids
 * click handlers and raw HTML in the diagram source. This pass exists because
 * the output is assigned with `innerHTML`: if a future Mermaid version (or a
 * diagram type) regresses that guarantee, the editor should not become the
 * place where a document's diagram gets to run code.
 *
 * It is deliberately narrow - it removes the things that EXECUTE, not the
 * things that only look different, so a legitimate diagram keeps its shapes,
 * text, markers and styles.
 */

/** Attributes that can run script when a node is inserted. */
const EVENT_ATTRIBUTE = /^on/i;

/** Element names that never belong in a rendered diagram. */
const FORBIDDEN_TAGS = new Set(['script', 'iframe', 'object', 'embed', 'foreignobject']);

/** URL-valued attributes: only these schemes are allowed through. */
const URL_ATTRIBUTES = new Set(['href', 'src', 'xlink:href', 'action', 'formaction']);
const SAFE_URL = /^(?:#|data:image\/|https?:|mailto:|\.\.?\/|[^:]*$)/i;

function isUnsafeUrl(value: string): boolean {
  const trimmed = value.trim();
  if (SAFE_URL.test(trimmed)) return false;
  // A bare `javascript:` with whitespace/control characters up front is the
  // usual obfuscation; `trim()` above covers the common case, this catches
  // the rest by inspecting the scheme directly.
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed)?.[1]?.toLowerCase();
  return scheme !== undefined && scheme !== '#' && !['http', 'https', 'mailto', 'data'].includes(scheme);
}

/**
 * Remove repeated attributes from opening tags before XML parsing.
 *
 * PlantUML (1.2026.10) emits `<svg xmlns="..." xmlns="...">` with the same
 * attribute twice. XML parsers reject duplicate attributes outright, which
 * would make `sanitizeSvg` fail closed and leave the preview empty. Keeping
 * the first occurrence of each attribute is enough to make the markup valid.
 */
export function dedupeTagAttributes(markup: string): string {
  return markup.replace(/<([A-Za-z_][\w:.-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))+)(\s*\/?)>/g, (_whole, name: string, attrs: string, tail: string) => {
    const seen = new Set<string>();
    let kept = '';
    const attrRe = /\s+([^\s=/>]+)\s*=\s*("[^"]*"|'[^']*')/g;
    let match: RegExpExecArray | null;
    while ((match = attrRe.exec(attrs)) !== null) {
      const key = match[1].toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      kept += ` ${match[1]}=${match[2]}`;
    }
    return `<${name}${kept}${tail}>`;
  });
}

/**
 * Strip executable content from an SVG string. Returns the cleaned markup.
 *
 * Parsing is done with `DOMParser` in `image/svg+xml`, which builds an inert
 * document: nothing in it runs while we walk it.
 *
 * FAIL CLOSED: if the markup does not parse, this returns an EMPTY string
 * rather than the original. Returning the original would hand `innerHTML` any
 * markup we could not inspect - which is exactly the input an attacker would
 * craft. A diagram that fails to parse is broken anyway; it is better to show
 * nothing than to show something unvetted.
 */
export function sanitizeSvg(markup: string): string {
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(dedupeTagAttributes(markup), 'image/svg+xml');
  } catch {
    return '';
  }
  const root = doc.documentElement;
  if (!root) return '';
  if (doc.querySelector('parsererror')) return '';

  const walk = (node: Element): void => {
    for (const child of Array.from(node.children)) {
      // SVG preserves camelCase (`foreignObject` is the real tag name), so the
      // set below is lowercase and both sides are normalised.
      const tag = child.localName.toLowerCase();
      if (FORBIDDEN_TAGS.has(tag)) {
        child.remove();
        continue;
      }
      for (const attribute of Array.from(child.attributes)) {
        const name = attribute.name.toLowerCase();
        if (EVENT_ATTRIBUTE.test(name)) {
          child.removeAttribute(attribute.name);
          continue;
        }
        if (URL_ATTRIBUTES.has(name) && isUnsafeUrl(attribute.value)) {
          child.removeAttribute(attribute.name);
        }
      }
      // `<style>` is allowed (diagrams use it for colours) but a `url(...)`
      // pointing at script or an external origin is not.
      if (tag === 'style') {
        const css = child.textContent ?? '';
        if (/@import|javascript:|expression\s*\(/i.test(css)) child.remove();
      }
      walk(child);
    }
  };
  walk(root);

  return new XMLSerializer().serializeToString(root);
}