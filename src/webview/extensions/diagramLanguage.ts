import type { DiagramLanguage, DiagramPalette, ParsedSnippet, SnippetStop } from './diagramTypes';
import { MERMAID_KEYWORDS, PLANTUML_KEYWORDS } from './diagramCompletions';
export type { DiagramCompletion, DiagramLanguage, DiagramPalette, SnippetStop } from './diagramTypes';
export { allCompletions, completionsFor } from './diagramCompletions';
export { contextCompletions } from './diagramContext';
export { errorLineFromMessage, plantumlErrorFromSvg } from './diagramErrors';

/**
 * Parse a lightweight snippet into plain text plus Tab-stop ranges. Supports
 * `${1:default}`, `${1}`, `$1` and `$0`. If a snippet has placeholders but no
 * explicit `$0`, a final caret stop is added at the end.
 */
export function parseSnippet(snippet: string): ParsedSnippet {
  let text = '';
  const stops: SnippetStop[] = [];
  let i = 0;
  while (i < snippet.length) {
    if (snippet[i] === '$' && snippet[i + 1] === '{') {
      const close = snippet.indexOf('}', i + 2);
      if (close > i) {
        const body = snippet.slice(i + 2, close);
        const colon = body.indexOf(':');
        const numberText = colon >= 0 ? body.slice(0, colon) : body;
        if (/^\d+$/.test(numberText)) {
          const fallback = colon >= 0 ? body.slice(colon + 1) : '';
          const start = text.length;
          text += fallback;
          stops.push({ number: Number(numberText), start, end: text.length });
          i = close + 1;
          continue;
        }
      }
    }
    if (snippet[i] === '$' && /\d/.test(snippet[i + 1] ?? '')) {
      let j = i + 1;
      while (j < snippet.length && /\d/.test(snippet[j])) j += 1;
      const number = Number(snippet.slice(i + 1, j));
      stops.push({ number, start: text.length, end: text.length });
      i = j;
      continue;
    }
    text += snippet[i];
    i += 1;
  }
  if (stops.length > 0) {
    if (!stops.some(stop => stop.number === 0)) {
      stops.push({ number: 0, start: text.length, end: text.length });
    }
    stops.sort((a, b) => (a.number === 0 ? Number.MAX_SAFE_INTEGER : a.number) - (b.number === 0 ? Number.MAX_SAFE_INTEGER : b.number));
  }
  return { text, stops };
}

export const DARK_PALETTE: DiagramPalette = {
  background: '#282c34', gutter: '#21252b', foreground: '#abb2bf', lineNumber: '#636d83',
  keyword: '#c678dd', string: '#98c379', comment: '#5c6370', arrow: '#e06c75',
  number: '#d19a66', directive: '#61afef',
};

export const LIGHT_PALETTE: DiagramPalette = {
  background: '#ffffff', gutter: '#f3f4f6', foreground: '#1f2328', lineNumber: '#8c959f',
  keyword: '#0550ae', string: '#0a3069', comment: '#6e7781', arrow: '#cf222e',
  number: '#953800', directive: '#8250df',
};

export const HIGH_CONTRAST_PALETTE: DiagramPalette = {
  background: '#000000', gutter: '#000000', foreground: '#ffffff', lineNumber: '#ffffff',
  keyword: '#6fc3ff', string: '#7ee787', comment: '#d0d0d0', arrow: '#ff7b72',
  number: '#ffa657', directive: '#d2a8ff',
};

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function tokenPattern(language: DiagramLanguage): RegExp {
  const keywords = (language === 'mermaid' ? MERMAID_KEYWORDS : PLANTUML_KEYWORDS)
    .sort((a, b) => b.length - a.length)
    .map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  if (language === 'mermaid') {
    return new RegExp(
      `(%%[^\\n]*)|("(?:[^"\\\\\\n]|\\\\.)*")|(\\b(?:${keywords})\\b)|(-->>|<<->>|<<-->>|-->|---|-?\\.->|==>|--x|--o|-.->|--|->>|\\(\\(|\\)\\)|\\{\\{|\\}\\}|\\[\\[|\\]\\])|(\\b\\d+(?:\\.\\d+)?\\b)`,
      'g'
    );
  }
  return new RegExp(
    `(/'[\\s\\S]*?'/|'[^\\n]*|//[^\\n]*)|("(?:[^"\\\\\\n]|\\\\.)*")|(^\\s*!(?:include|theme|define|pragma|procedure|function)[^\\n]*)|(@(?:start|end)uml\\b|\\b(?:${keywords})\\b)|(--\\|>|\\.\\.\\|>|-->|->|\\.\\.>|--|\\|>|\\.\\.|\\b(?:[A-Za-z_][\\w]*\\s*)?(?:<\\|--|<-|<--|->>|<-))|(#[0-9A-Fa-f]{3,8}\\b|\\b\\d+(?:\\.\\d+)?\\b)`,
    'gm'
  );
}


/** Highlight source as escaped HTML; colors are inline so a stale stylesheet cannot hide them. */
export function highlightDiagram(source: string, language: DiagramLanguage, palette: DiagramPalette = DARK_PALETTE): string {
  const pattern = tokenPattern(language);
  let out = '';
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    if (match.index > last) out += escapeHtml(source.slice(last, match.index));
    const text = match[0];
    let cls = 'tok-keyword';
    if (language === 'mermaid') {
      if (match[1] !== undefined) cls = 'tok-comment';
      else if (match[2] !== undefined) cls = 'tok-string';
      else if (match[3] !== undefined) cls = 'tok-keyword';
      else if (match[4] !== undefined) cls = 'tok-arrow';
      else if (match[5] !== undefined) cls = 'tok-number';
    } else {
      if (match[1] !== undefined) cls = 'tok-comment';
      else if (match[2] !== undefined) cls = 'tok-string';
      else if (match[3] !== undefined) cls = 'tok-directive';
      else if (match[4] !== undefined) cls = 'tok-keyword';
      else if (match[5] !== undefined) cls = 'tok-arrow';
      else if (match[6] !== undefined) cls = 'tok-number';
    }
    const color = cls === 'tok-comment' ? palette.comment
      : cls === 'tok-string' ? palette.string
      : cls === 'tok-arrow' ? palette.arrow
      : cls === 'tok-number' ? palette.number
      : cls === 'tok-directive' ? palette.directive
      : palette.keyword;
    const weight = cls === 'tok-keyword' || cls === 'tok-arrow' ? 'font-weight:700;' : '';
    const italic = cls === 'tok-comment' ? 'font-style:italic;' : '';
    out += `<span class="${cls}" style="color:${color};${weight}${italic}">${escapeHtml(text)}</span>`;
    last = match.index + text.length;
  }
  out += escapeHtml(source.slice(last));
  return out;
}

/** The word/operator before the caret, for completion matching. */
export function wordAtCaret(source: string, caret: number): { from: number; to: number; text: string } {
  let from = caret;
  while (from > 0 && /[A-Za-z0-9_\u4e00-\u9fff@!./<>|#=-]/.test(source[from - 1])) from -= 1;
  let to = caret;
  while (to < source.length && /[A-Za-z0-9_\u4e00-\u9fff@!./<>|#=-]/.test(source[to])) to += 1;
  return { from, to, text: source.slice(from, to) };
}
