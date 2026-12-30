/**
 * Figure/table index for the MDMan sidebar.
 *
 * Parsed from the host's TextDocument like the outline, so it never disagrees
 * with the file on disk. Mermaid/PlantUML fences, standalone images and GFM pipe
 * tables are listed for navigation; clicking an item reveals its source line.
 */
import * as vscode from 'vscode';
import { cleanHeadingDisplay } from '../shared/headingNumbers';
import { cacheGet, cacheSet } from './sidebarCache';

export interface FigureEntry {
  kind: 'figure' | 'table';
  line: number;
  /** Caption from an existing `图: 标题` / `图 1 标题` line, when present. */
  caption?: string;
  /** Caption sequence from the title, e.g. `1`, `2-1`, `A.1`. */
  number?: string;
  /** Display text: caption when present, otherwise the diagram type / table header. */
  detail: string;
}

const FENCE_OPEN = /^ {0,3}(```+|~~~+)\s*([^\s`]*)/;
const TABLE_DELIM = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const IMAGE_LINE = /^[ \t]*!\[([^\]]*)\]\(([^)]+)\)[ \t]*$/;

type CaptionKind = 'figure' | 'table';

/**
 * Caption markers used by Chinese and English documents:
 *   图 1 系统架构 / 图 1：系统架构 / 图：系统架构 / 图 2-1 流程
 *   Figure 1: Architecture / Fig. 2 Flow / Table 1 Fields / Tab. 2 Results
 * The marker must be followed by a delimiter, whitespace, or a number so
 * ordinary prose such as "Tabletop" or "图论" is not mistaken for a caption.
 */
const CAPTION_MARKER = /^[ \t]{0,3}(图|表|figure|fig\.?|table|tab\.?)(?=[ \t]|[:：、.\-—]|[0-9０-９]|[A-Za-z]|[一二三四五六七八九十百千零〇]|$)/i;
const CAPTION_NUMBER = /^(?:[A-Za-z]{1,3}(?:[.\-－—]?[0-9０-９]+)+|[0-9０-９]+(?:[.\-－—][0-9０-９]+)*|[一二三四五六七八九十百千零〇]+)/;
const CAPTION_SEPARATOR = /^[:：、.\-—]+[ \t]*/;

function cleanCaptionText(text: string): string {
  return cleanHeadingDisplay(text).replace(/<[^>]*>/g, '').trim();
}

function parseCaption(rawLine: string): { kind: CaptionKind; number?: string; title: string } | null {
  const line = cleanCaptionText(rawLine);
  const marker = CAPTION_MARKER.exec(line);
  if (!marker) return null;
  const token = marker[1].toLowerCase();
  const kind: CaptionKind = token === '图' || token === 'figure' || token === 'fig' || token === 'fig.' ? 'figure' : 'table';

  let rest = line.slice(marker[0].length).replace(/^[ \t]+/, '');
  let number: string | undefined;
  const num = CAPTION_NUMBER.exec(rest);
  if (num) {
    number = num[0];
    rest = rest.slice(num[0].length).replace(/^[ \t]+/, '');
  } else if (!CAPTION_SEPARATOR.test(rest)) {
    return null;
  }
  rest = rest.replace(CAPTION_SEPARATOR, '').trim();
  const title = cleanCaptionText(rest);
  if (!title) return { kind, ...(number ? { number } : {}), title: '' };
  // A sentence ending with punctuation is prose, not a caption line.
  if (/[。！？.!?]$/.test(title)) return null;
  return { kind, ...(number ? { number } : {}), title };
}

interface FoundCaption {
  title: string;
  number?: string;
  line: number;
}

function nearestCaption(
  lines: string[],
  from: number,
  step: 1 | -1,
  kind: CaptionKind,
  used: Set<number>
): FoundCaption | undefined {
  let i = from;
  while (i >= 0 && i < lines.length && lines[i].trim() === '') i += step;
  if (i < 0 || i >= lines.length || used.has(i)) return undefined;
  const parsed = parseCaption(lines[i]);
  if (!parsed || parsed.kind !== kind) return undefined;
  return parsed.title || parsed.number
    ? { title: parsed.title, ...(parsed.number ? { number: parsed.number } : {}), line: i }
    : undefined;
}

/** Prefer the conventional side (figure below, table above), then the other side. */
function findCaption(
  lines: string[],
  beforeLine: number,
  afterLine: number,
  kind: CaptionKind,
  preferAfter: boolean,
  used: Set<number>
): FoundCaption | undefined {
  const first = preferAfter
    ? nearestCaption(lines, afterLine, 1, kind, used)
    : nearestCaption(lines, beforeLine, -1, kind, used);
  const found = first ?? (preferAfter
    ? nearestCaption(lines, beforeLine, -1, kind, used)
    : nearestCaption(lines, afterLine, 1, kind, used));
  if (!found) return undefined;
  used.add(found.line);
  return found;
}

function captionFields(found: FoundCaption | undefined): { caption?: string; number?: string } {
  if (!found) return {};
  return {
    ...(found.title ? { caption: found.title } : {}),
    ...(found.number ? { number: found.number } : {}),
  };
}

function splitCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map(cell => cell.trim());
}

function imageFallback(src: string): string {
  const clean = src.trim().replace(/[?#].*$/, '');
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || src.trim();
}

export function extractFigures(text: string): FigureEntry[] {
  const lines = text.split(/\r?\n/);
  const entries: FigureEntry[] = [];
  const usedCaptions = new Set<number>();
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
        const found = findCaption(lines, start - 1, i + 1, 'figure', true, usedCaptions);
        entries.push({
          kind: 'figure',
          line: start,
          ...captionFields(found),
          detail: (found?.title || body[0] || (isPlantuml ? 'plantuml' : 'mermaid')).slice(0, 48),
        });
      }
      i += 1;
      continue;
    }
    const image = IMAGE_LINE.exec(lines[i]);
    if (image) {
      const found = findCaption(lines, i - 1, i + 1, 'figure', true, usedCaptions);
      const alt = cleanCaptionText(image[1]);
      const fallback = alt || imageFallback(image[2]) || '图片';
      entries.push({
        kind: 'figure',
        line: i,
        ...captionFields(found),
        detail: (found?.title || fallback).slice(0, 48),
      });
      i += 1;
      continue;
    }
    if (lines[i].includes('|') && i + 1 < lines.length && TABLE_DELIM.test(lines[i + 1])) {
      const startLine = i;
      const header = splitCells(lines[i]).filter(Boolean);
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim().length > 0) i += 1;
      const found = findCaption(lines, startLine - 1, i, 'table', false, usedCaptions);
      entries.push({
        kind: 'table',
        line: startLine,
        ...captionFields(found),
        detail: (found?.title || cleanCaptionText(header.join(' / '))).slice(0, 48),
      });
      continue;
    }
    i += 1;
  }
  return entries;
}

function entryLabel(entry: FigureEntry): string {
  const kind = entry.kind === 'figure' ? '图' : '表';
  return `${kind}${entry.number ? ` ${entry.number}` : ''} · ${entry.detail}`;
}

export class FigureItem extends vscode.TreeItem {
  readonly entry: FigureEntry;

  constructor(entry: FigureEntry) {
    super(entryLabel(entry));
    this.entry = entry;
    this.id = `mdman.${entry.kind}.${entry.line}`;
    this.tooltip = entryLabel(entry);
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
  private readonly caches = new Map<string, { text: string; items: FigureItem[] }>();

  refresh(document?: vscode.TextDocument): void {
    const next = document ?? this.document;
    if (!next) return;
    const key = next.uri.toString();
    const text = next.getText();
    const sameDocument = this.document?.uri.toString() === key;
    if (sameDocument && this.cache?.text === text) return;
    this.document = next;
    const cached = cacheGet(this.caches, key);
    this.cache = cached && cached.text === text ? cached : undefined;
    this.changeEmitter.fire(undefined);
  }

  clear(): void {
    if (!this.document) return;
    this.caches.delete(this.document.uri.toString());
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
      if (
        old &&
        old.entry.detail === entry.detail &&
        old.entry.caption === entry.caption &&
        old.entry.number === entry.number
      ) return old;
      return new FigureItem(entry);
    });
    this.cache = { text, items };
    cacheSet(this.caches, this.document.uri.toString(), this.cache);
    return items;
  }
}
