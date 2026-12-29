/** Image / attachment references extracted from Markdown for the resource panel. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export type AssetKind = 'image' | 'link';
export type AssetStatus = 'local' | 'remote' | 'data' | 'anchor' | 'missing';

export interface AssetRef {
  kind: AssetKind;
  target: string;
  /** 0-based source line of the reference. */
  line: number;
  alt: string;
  status: AssetStatus;
  /** Absolute local path when `status` is local/missing. */
  resolved?: string;
  /** Full markup offsets in the source text. */
  start: number;
  end: number;
  /** Destination offsets in the source text, for precise rewrites. */
  destStart: number;
  destEnd: number;
}

const FENCE = /^ {0,3}(```+|~~~+)/;

function destinationOf(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('<')) {
    const end = trimmed.indexOf('>');
    if (end > 0) return trimmed.slice(1, end);
  }
  const match = /^(\S+)/.exec(trimmed);
  return match ? match[1] : trimmed;
}

function classify(target: string, documentDir: string): { status: AssetStatus; resolved?: string } {
  if (/^data:/i.test(target)) return { status: 'data' };
  if (/^https?:\/\//i.test(target)) return { status: 'remote' };
  if (target.startsWith('#')) return { status: 'anchor' };
  let decoded = target;
  if (/^file:/i.test(target)) {
    try {
      const filePath = fileURLToPath(target);
      return fs.existsSync(filePath) ? { status: 'local', resolved: filePath } : { status: 'missing', resolved: filePath };
    } catch {
      // Fall through to path resolution for malformed file URIs.
    }
  }
  try {
    decoded = decodeURIComponent(target);
  } catch {
    // Keep the raw target when it is not valid percent-encoding.
  }
  const clean = decoded.split('#')[0].split('?')[0];
  if (!clean) return { status: 'anchor' };
  const resolved = path.resolve(documentDir, clean);
  return fs.existsSync(resolved) ? { status: 'local', resolved } : { status: 'missing', resolved };
}

/**
 * Scan Markdown image/link destinations. Fenced and inline code are skipped;
 * inline, reference-style and HTML `<img>` references are supported.
 */
export function extractAssetRefs(text: string, documentDir: string): AssetRef[] {
  const lines = text.split(/\r?\n/);
  const refs: AssetRef[] = [];
  const definitions = new Map<string, { target: string; destStart: number; destEnd: number }>();
  let offset = 0;
  let fenceChar = '';
  let fenceLen = 0;

  // First pass: link reference definitions `[id]: destination`.
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    const fence = FENCE.exec(line);
    if (!fenceChar) {
      if (fence) { fenceChar = fence[1][0]; fenceLen = fence[1].length; offset += line.length + 1; continue; }
    } else {
      if (fence && fence[1][0] === fenceChar && fence[1].length >= fenceLen && line.slice(fence[0].length).trim() === '') { fenceChar = ''; fenceLen = 0; }
      offset += line.length + 1;
      continue;
    }
    const def = /^[ \t]{0,3}\[([^\]]+)\]:[ \t]*(<[^>]+>|\S+)/.exec(line);
    if (def) {
      const raw = def[2];
      const target = destinationOf(raw);
      const destStart = offset + line.indexOf(raw) + (raw.startsWith('<') ? 1 : 0);
      definitions.set(def[1].trim().toLowerCase(), { target, destStart, destEnd: destStart + target.length });
    }
    offset += line.length + 1;
  }

  offset = 0;
  fenceChar = '';
  fenceLen = 0;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    const fence = FENCE.exec(line);
    if (!fenceChar) {
      if (fence) { fenceChar = fence[1][0]; fenceLen = fence[1].length; offset += line.length + 1; continue; }
    } else {
      if (fence && fence[1][0] === fenceChar && fence[1].length >= fenceLen && line.slice(fence[0].length).trim() === '') { fenceChar = ''; fenceLen = 0; }
      offset += line.length + 1;
      continue;
    }
    const masked = line.replace(/`[^`]*`/g, m => ' '.repeat(m.length));

    const re = /(!?)\[([^\]]*)\]\(([^)]+)\)/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(masked)) !== null) {
      const rawDest = match[3];
      const target = destinationOf(rawDest);
      if (!target) continue;
      const destRel = rawDest.indexOf(target);
      const start = offset + match.index;
      const destStart = start + match[0].indexOf('](') + 2 + Math.max(0, destRel);
      const info = classify(target, documentDir);
      refs.push({
        kind: match[1] === '!' ? 'image' : 'link',
        target,
        line: lineIndex,
        alt: (match[2] ?? '').trim(),
        ...info,
        start,
        end: start + match[0].length,
        destStart,
        destEnd: destStart + target.length,
      });
    }

    const refRe = /(!?)\[([^\]]*)\]\[([^\]]*)\]/g;
    while ((match = refRe.exec(masked)) !== null) {
      const id = ((match[3] || match[2]) ?? '').trim().toLowerCase();
      const def = definitions.get(id);
      if (!def) continue;
      const start = offset + match.index;
      refs.push({
        kind: match[1] === '!' ? 'image' : 'link',
        target: def.target,
        line: lineIndex,
        alt: (match[2] ?? '').trim(),
        ...classify(def.target, documentDir),
        start,
        end: start + match[0].length,
        destStart: def.destStart,
        destEnd: def.destEnd,
      });
    }

    const imgRe = /<img\b[^>]*>/gi;
    while ((match = imgRe.exec(masked)) !== null) {
      const tag = match[0];
      const src = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
      if (!src) continue;
      const raw = src[1] ?? src[2] ?? src[3] ?? '';
      const target = raw.trim();
      if (!target) continue;
      const altMatch = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
      const start = offset + match.index;
      const destRel = tag.indexOf(raw);
      const destStart = start + destRel;
      refs.push({
        kind: 'image',
        target,
        line: lineIndex,
        alt: altMatch ? (altMatch[1] ?? altMatch[2] ?? '') : '',
        ...classify(target, documentDir),
        start,
        end: start + tag.length,
        destStart,
        destEnd: destStart + raw.length,
      });
    }

    offset += line.length + 1;
  }
  return refs;
}

/** Replace one destination range (offsets come from `extractAssetRefs`). */
export function replaceAssetTarget(text: string, ref: Pick<AssetRef, 'destStart' | 'destEnd'>, next: string): string {
  return text.slice(0, ref.destStart) + next + text.slice(ref.destEnd);
}

/** Remove the whole Markdown image/link markup, keeping its visible alt/label text. */
export function removeAssetTarget(text: string, ref: Pick<AssetRef, 'start' | 'end' | 'alt'>): string {
  return text.slice(0, ref.start) + (ref.alt || '') + text.slice(ref.end);
}

