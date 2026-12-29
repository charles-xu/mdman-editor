/** Local snapshots of document content before external (AI / tool) writes. */
import * as fs from 'node:fs';
import * as path from 'node:path';

const MAX_SNAPSHOTS = 10;

function stamp(date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}-${String(date.getMilliseconds()).padStart(3, '0')}`;
}

/** Per-document history, always next to the document. */
export function historyRoot(documentPath: string): string {
  return path.join(path.dirname(documentPath), '.mdman', 'history', path.basename(documentPath));
}

export interface SnapshotFile {
  path: string;
  name: string;
  time: number;
  size: number;
}

export function listSnapshots(dir: string): SnapshotFile[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.md$/i.test(entry.name))
    .map(entry => {
      const file = path.join(dir, entry.name);
      const stat = fs.statSync(file);
      return { path: file, name: entry.name, time: stat.mtimeMs, size: stat.size };
    })
    .sort((a, b) => b.time - a.time || b.name.localeCompare(a.name));
}

export function recordSnapshot(dir: string, content: string): string | null {
  if (!content) return null;
  const existing = listSnapshots(dir);
  if (existing[0] && fs.readFileSync(existing[0].path, 'utf8') === content) return existing[0].path;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${stamp()}.md`);
  fs.writeFileSync(file, content, 'utf8');
  for (const old of listSnapshots(dir).slice(MAX_SNAPSHOTS)) {
    try { fs.rmSync(old.path, { force: true }); } catch { /* ignore cleanup failure */ }
  }
  return file;
}

export function readSnapshot(file: string): string | null {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

