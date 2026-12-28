/**
 * Figure/table index for the MDMan sidebar.
 *
 * Parsed from the host's TextDocument like the outline, so it never disagrees
 * with the file on disk. Mermaid fences and GFM pipe tables get separate
 * numbering; clicking an item reveals its source line in the rich view.
 */
import * as vscode from 'vscode';

export interface FigureEntry {
  kind: 'figure' | 'table';
  index: number;
  line: number;
  /** Caption from a `图: 标题` / `表: 标题` line after the block, when present. */
  caption?: string;
  /** Display text: caption when present, otherwise the diagram type / table header. */
  detail: string;
}

const FENCE_OPEN = /^ {0,3}(```+|~~~+)\s*([^\s`]*)/;
const TABLE_DELIM = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const CAPTION_LINE = /^[ \t]{0,3}(图|表)[ \t]*[:：][ \t]*(.*)$/;
const IMAGE_LINE = /^[ \t]*!\[([^\]]*)\]\(([^)]+)\)[ \t]*$/;

function captionAfter(lines: string[], from: number, kindChar: '图' | '表'): string | undefined {
  let i = from;
  while (i < lines.length && lines[i].trim() === '') i += 1;
  if (i >= lines.length) return undefined;
  const match = CAPTION_LINE.exec(lines[i]);
  if (!match || match[1] !== kindChar) return undefined;
  const caption = match[2].trim();
  return caption || undefined;
}

function captionBefore(lines: string[], from: number, kindChar: '图' | '表'): string | undefined {
  let i = from - 1;
  while (i >= 0 && lines[i].trim() === '') i -= 1;
  if (i < 0) return undefined;
  const match = CAPTION_LINE.exec(lines[i]);
  if (!match || match[1] !== kindChar) return undefined;
  const caption = match[2].trim();
  return caption || undefined;
}

function splitCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map(cell => cell.trim());
}

export function extractFigures(text: string): FigureEntry[] {
  const lines = text.split(/\r?\n/);
  const entries: FigureEntry[] = [];
  let figures = 0;
  let tables = 0;
  let i = 0;
  while (i < lines.length) {
    const fence = FENCE_OPEN.exec(lines[i]);
    if (fence) {
      const marker = fence[1][0];
      const length = fence[1].length;
      const lang = (fence[2] ?? '').toLowerCase();
      const isMermaid = lang === 'mermaid';
      const isPlantuml = lang === 'plantuml' || lang === 'puml';
      const start = i;
      const body: string[] = [];
      i += 1;
      while (i < lines.length) {
        const trimmed = lines[i].trim();
        if (trimmed.startsWith(marker.repeat(length)) && trimmed.replace(new RegExp(`^${marker === '`' ? '`' : '~'}+`), '').trim() === '') {
          break;
        }
        if ((isMermaid || isPlantuml) && body.length === 0 && trimmed.length > 0) {
          const directive = isPlantuml && (/^@(?:start|end)uml$/i.test(trimmed) || trimmed.startsWith("'") || /^!theme\b/i.test(trimmed));
          if (!directive) body.push(trimmed);
        }
        i += 1;
      }
      if (isMermaid || isPlantuml) {
        figures += 1;
        const caption = captionAfter(lines, i + 1, '图');
        entries.push({
          kind: 'figure',
          index: figures,
          line: start,
          ...(caption ? { caption } : {}),
          detail: (caption ?? body[0] ?? (isPlantuml ? 'plantuml' : 'mermaid')).slice(0, 48),
        });
      }
      i += 1;
      continue;
    }
    const image = IMAGE_LINE.exec(lines[i]);
    if (image) {
      figures += 1;
      const caption = captionAfter(lines, i + 1, '图');
      entries.push({
        kind: 'figure',
        index: figures,
        line: i,
        ...(caption ? { caption } : {}),
        detail: (caption ?? (image[1].trim() || '图片')).slice(0, 48),
      });
      i += 1;
      continue;
    }
    if (lines[i].includes('|') && i + 1 < lines.length && TABLE_DELIM.test(lines[i + 1])) {
      const startLine = i;
      const header = splitCells(lines[i]).filter(Boolean);
      tables += 1;
      const caption = captionBefore(lines, startLine, '表');
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim().length > 0) i += 1;
      entries.push({
        kind: 'table',
        index: tables,
        line: startLine,
        ...(caption ? { caption } : {}),
        detail: (caption ?? header.join(' / ')).slice(0, 48),
      });
      continue;
    }
    i += 1;
  }
  return entries;
}

export class FigureItem extends vscode.TreeItem {
  readonly entry: FigureEntry;

  constructor(entry: FigureEntry) {
    super(entry.kind === 'figure' ? `图 ${entry.index}` : `表 ${entry.index}`);
    this.entry = entry;
    this.id = `mdman.${entry.kind}.${entry.line}`;
    this.description = entry.detail;
    this.tooltip = `${entry.kind === 'figure' ? '图' : '表'} ${entry.index} · ${entry.detail}`;
    this.contextValue = 'mdmanFigure';
    this.command = {
      command: 'mdman.revealFigure',
      title: '跳转到图表',
      arguments: [entry],
    };
  }
}

export class FigureProvider implements vscode.TreeDataProvider<FigureItem> {
  private readonly changeEmitter = new vscode.EventEmitter<FigureItem | undefined>();
  readonly onDidChangeTreeData = this.changeEmitter.event;

  private document: vscode.TextDocument | undefined;
  private cache: { text: string; items: FigureItem[] } | undefined;

  refresh(document?: vscode.TextDocument): void {
    const next = document ?? this.document;
    const sameDocument = next === this.document;
    if (sameDocument && next && this.cache?.text === next.getText()) return;
    if (next) this.document = next;
    this.cache = undefined;
    this.changeEmitter.fire(undefined);
  }

  clear(): void {
    if (!this.document) return;
    this.document = undefined;
    this.cache = undefined;
    this.changeEmitter.fire(undefined);
  }

  isShowing(document: vscode.TextDocument): boolean {
    return this.document !== undefined && this.document.uri.toString() === document.uri.toString();
  }

  getTreeItem(element: FigureItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: FigureItem): FigureItem[] {
    if (element || !this.document) return [];
    const text = this.document.getText();
    if (this.cache?.text === text) return this.cache.items;
    const previous = new Map((this.cache?.items ?? []).map(item => [item.id, item]));
    const items = extractFigures(text).map(entry => {
      const id = `mdman.${entry.kind}.${entry.line}`;
      const old = previous.get(id);
      if (old && old.entry.detail === entry.detail && old.entry.index === entry.index) return old;
      return new FigureItem(entry);
    });
    this.cache = { text, items };
    return items;
  }
}
