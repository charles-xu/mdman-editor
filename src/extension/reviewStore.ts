/** Sidecar review threads: comments stay out of Markdown source. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ReviewCommentDto, ReviewThreadDto } from '../shared/protocol';

export interface ReviewStore {
  version: 1;
  threads: ReviewThreadDto[];
}

function id(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Per-document review sidecar, always next to the document. */
export function reviewFile(documentPath: string): string {
  return path.join(path.dirname(documentPath), '.mdman', 'reviews', `${path.basename(documentPath)}.json`);
}

export function defaultAuthor(): string {
  const configured = process.env.MDMAN_REVIEW_AUTHOR?.trim();
  if (configured) return configured;
  try { return os.userInfo().username || '我'; } catch { return '我'; }
}

export interface ReviewLoad {
  threads: ReviewThreadDto[];
  missing: boolean;
  error?: string;
}

export function loadReviewState(file: string): ReviewLoad {
  if (!fs.existsSync(file)) return { threads: [], missing: true };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<ReviewStore>;
    if (!Array.isArray(parsed.threads)) throw new Error('缺少 threads 数组');
    const threads = parsed.threads.filter(thread => thread && typeof thread.id === 'string' && Array.isArray(thread.comments));
    return { threads, missing: false };
  } catch (error) {
    let backup = '';
    try {
      backup = `${file}.corrupt-${Date.now()}`;
      fs.renameSync(file, backup);
    } catch {
      backup = '';
    }
    return {
      threads: [],
      missing: false,
      error: `批注文件无法解析${backup ? `，已备份为 ${backup}` : ''}：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export function loadReview(file: string): ReviewThreadDto[] {
  return loadReviewState(file).threads;
}

export function saveReview(file: string, threads: ReviewThreadDto[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const store: ReviewStore = { version: 1, threads };
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function addThread(
  file: string,
  input: { quote: string; blockIndex?: number; line?: number; prefix?: string; suffix?: string; body: string },
  author = defaultAuthor()
): ReviewThreadDto {
  const threads = loadReview(file);
  const now = new Date().toISOString();
  const thread: ReviewThreadDto = {
    id: id('rv'),
    status: 'open',
    createdAt: now,
    author,
    anchor: {
      quote: input.quote.trim(),
      ...(input.blockIndex !== undefined ? { blockIndex: input.blockIndex } : {}),
      ...(input.line !== undefined ? { line: input.line } : {}),
      ...(input.prefix ? { prefix: input.prefix } : {}),
      ...(input.suffix ? { suffix: input.suffix } : {}),
    },
    comments: [{ id: id('c'), author, createdAt: now, body: input.body.trim() }],
  };
  threads.push(thread);
  saveReview(file, threads);
  return thread;
}

export function replyThread(file: string, threadId: string, body: string, author = defaultAuthor()): ReviewThreadDto | null {
  const threads = loadReview(file);
  const thread = threads.find(item => item.id === threadId);
  if (!thread) return null;
  const comment: ReviewCommentDto = {
    id: id('c'),
    author,
    createdAt: new Date().toISOString(),
    body: body.trim(),
  };
  thread.comments.push(comment);
  saveReview(file, threads);
  return thread;
}

export function editComment(file: string, threadId: string, commentId: string, body: string): ReviewThreadDto | null {
  const threads = loadReview(file);
  const thread = threads.find(item => item.id === threadId);
  if (!thread) return null;
  const comment = thread.comments.find(item => item.id === commentId);
  if (!comment) return null;
  comment.body = body.trim();
  saveReview(file, threads);
  return thread;
}

export function setThreadResolved(file: string, threadId: string, resolved: boolean): ReviewThreadDto | null {
  const threads = loadReview(file);
  const thread = threads.find(item => item.id === threadId);
  if (!thread) return null;
  thread.status = resolved ? 'resolved' : 'open';
  saveReview(file, threads);
  return thread;
}

export function deleteThread(file: string, threadId: string): boolean {
  const threads = loadReview(file);
  const next = threads.filter(item => item.id !== threadId);
  if (next.length === threads.length) return false;
  saveReview(file, next);
  return true;
}
