/** Shared types for diagram highlighting, completion and error parsing. */

export type DiagramLanguage = 'mermaid' | 'plantuml';

export interface DiagramCompletion {
  label: string;
  /** Plain text or a snippet: `${1:placeholder}` creates a Tab stop, `$0` is the final caret. */
  insert: string;
  detail?: string;
}

export interface SnippetStop {
  number: number;
  start: number;
  end: number;
}

export interface ParsedSnippet {
  text: string;
  stops: SnippetStop[];
}

export interface DiagramPalette {
  background: string;
  gutter: string;
  foreground: string;
  lineNumber: string;
  keyword: string;
  string: string;
  comment: string;
  arrow: string;
  number: string;
  directive: string;
}
