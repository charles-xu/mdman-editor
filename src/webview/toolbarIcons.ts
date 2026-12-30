/**
 * Toolbar button icons (button id → inline markup).
 *
 * Icons are inline SVG strokes (16×16) or compact glyphs, both coloured by
 * `currentColor` so they follow the VS Code theme. Keeping them in one map
 * means `toolbar.ts` only renders `btn.icon`; button labels stay the accessible
 * name and tooltip text.
 */
const glyph = (text: string, classes = ''): string =>
  `<span class="mle-tb-glyph${classes ? ` ${classes}` : ''}">${text}</span>`;

const svg = (body: string): string =>
  `<svg class="mle-tb-svg" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const TOOLBAR_ICONS: Record<string, string> = {
  bold: glyph('B', 'is-bold'),
  italic: glyph('I', 'is-italic'),
  underline: glyph('U', 'is-underline'),
  strike: glyph('S', 'is-strike'),
  inlineCode: glyph('&lt;/&gt;', 'is-mono'),
  clearFormat: glyph('Tx', 'is-small'),
  heading1: glyph('H1', 'is-small is-bold'),
  heading2: glyph('H2', 'is-small is-bold'),
  heading3: glyph('H3', 'is-small is-bold'),
  paragraph: glyph('¶'),
  blockquote: glyph('❝'),

  bulletList: svg(
    '<circle cx="3" cy="4" r=".9" fill="currentColor" stroke="none"/>' +
    '<circle cx="3" cy="8" r=".9" fill="currentColor" stroke="none"/>' +
    '<circle cx="3" cy="12" r=".9" fill="currentColor" stroke="none"/>' +
    '<path d="M5.5 4h8M5.5 8h8M5.5 12h8"/>'
  ),
  orderedList: svg(
    '<text x="1.2" y="5.6" font-size="5.2" fill="currentColor" stroke="none">1</text>' +
    '<text x="1.2" y="9.6" font-size="5.2" fill="currentColor" stroke="none">2</text>' +
    '<text x="1.2" y="13.6" font-size="5.2" fill="currentColor" stroke="none">3</text>' +
    '<path d="M6.4 4h7.6M6.4 8h7.6M6.4 12h7.6"/>'
  ),
  taskList: svg(
    '<rect x="1.8" y="2.6" width="4.4" height="4.4" rx="1"/>' +
    '<path d="M2.8 4.8l1 1 1.7-1.9"/>' +
    '<path d="M8.6 4.8h5.4M8.6 11.2h5.4"/>' +
    '<rect x="1.8" y="9" width="4.4" height="4.4" rx="1"/>'
  ),

  link: svg(
    '<path d="M6.3 9.7l3.4-3.4"/>' +
    '<path d="M5.2 8L3.6 9.6a2.2 2.2 0 0 0 3.1 3.1L8.3 11"/>' +
    '<path d="M10.8 8l1.6-1.6a2.2 2.2 0 0 0-3.1-3.1L7.7 5"/>'
  ),
  insertImage: svg(
    '<rect x="2" y="3" width="12" height="10" rx="1.6"/>' +
    '<circle cx="5.4" cy="6.3" r="1.1"/>' +
    '<path d="M2.6 11.4l3.1-3.1 2.2 2.2 1.9-1.9 3.6 3.6"/>'
  ),
  insertTable: svg(
    '<rect x="2" y="2.8" width="12" height="10.4" rx="1.2"/>' +
    '<path d="M2 6.3h12M2 9.7h12M6 2.8v10.4M10 2.8v10.4"/>'
  ),
  codeBlock: svg(
    '<rect x="2" y="3" width="12" height="10" rx="1.6"/>' +
    '<path d="M6.2 6.2L4.4 8l1.8 1.8M9.8 6.2L11.6 8l-1.8 1.8"/>'
  ),
  blockMath: svg('<path d="M12.8 3.2H3.2l8.2 4.8-8.2 4.8h9.6"/>'),
  formula: svg('<path d="M12.8 3.2H3.2l8.2 4.8-8.2 4.8h9.6"/>'),
  mermaid: svg(
    '<rect x="5" y="1.8" width="6" height="2.8" rx=".8"/>' +
    '<path d="M8 4.6v1.2"/>' +
    '<path d="M8 5.8L11.4 8 8 10.2 4.6 8 8 5.8z"/>' +
    '<path d="M8 10.2v1.4"/>' +
    '<rect x="5.4" y="11.6" width="5.2" height="2.4" rx=".8"/>'
  ),
  plantuml: glyph('UML', 'is-small is-bold'),
  'page-break': svg(
    '<path d="M2 8h12" stroke-dasharray="2.4 2"/>' +
    '<path d="M5.2 5.2L8 2.4l2.8 2.8M5.2 10.8L8 13.6l2.8-2.8"/>'
  ),

  'spell-toggle': glyph('ABC', 'is-small is-bold'),
  'heading-numbering': svg(
    '<text x="1.2" y="6.2" font-size="5.4" fill="currentColor" stroke="none">1</text>' +
    '<text x="1.2" y="12.8" font-size="5.4" fill="currentColor" stroke="none">2</text>' +
    '<path d="M6.5 5h7.5M6.5 11.5h7.5"/>'
  ),
  'fill-width-toggle': svg(
    '<path d="M2 8h12M2 8l2.6-2.6M2 8l2.6 2.6M14 8l-2.6-2.6M14 8l-2.6 2.6"/>'
  ),
  'meta-toggle': svg(
    '<circle cx="8" cy="8" r="5.8"/>' +
    '<path d="M8 7.2v3.6M8 4.7v.5"/>'
  ),
  'readonly-toggle': svg(
    '<path d="M1.6 8S4 3.8 8 3.8 14.4 8 14.4 8 12 12.2 8 12.2 1.6 8 1.6 8z"/>' +
    '<circle cx="8" cy="8" r="1.7"/>'
  ),
  'review-toggle': svg(
    '<path d="M2.2 3.2h11.6a1 1 0 0 1 1 1v6.4a1 1 0 0 1-1 1H7.4L4.2 14v-2.4H2.2a1 1 0 0 1-1-1V4.2a1 1 0 0 1 1-1z"/>' +
    '<path d="M5 6h6M5 8.5h4"/>'
  ),
  'lint-toggle': svg(
    '<rect x="3" y="2.6" width="10" height="10.8" rx="1.5"/>' +
    '<path d="M5.5 8l1.7 1.7L10.6 6.5"/>'
  ),
  'zoom-in': svg(
    '<circle cx="7" cy="7" r="4.2"/>' +
    '<path d="M10.2 10.2L14 14M5 7h4M7 5v4"/>'
  ),
  'zoom-out': svg(
    '<circle cx="7" cy="7" r="4.2"/>' +
    '<path d="M10.2 10.2L14 14M5 7h4"/>'
  ),
  'hide-toolbar': svg('<path d="M3.5 10.5L8 6l4.5 4.5"/>'),
};
