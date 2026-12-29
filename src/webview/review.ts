/** Review thread highlights: decorations only, source Markdown stays untouched. */
import { Extension, type Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { ReviewThreadDto } from '../shared/protocol';

interface ReviewState {
  threads: ReviewThreadDto[];
}

const reviewKey = new PluginKey<ReviewState>('mle-review');

export function setReviewThreads(editor: Editor, threads: ReviewThreadDto[]): void {
  editor.view.dispatch(editor.state.tr.setMeta(reviewKey, { threads }));
}

export interface ReviewTextIndex {
  text: string;
  positions: number[];
}

/** Flatten the document text once so multiple threads can be located without rescanning it. */
export function buildReviewTextIndex(doc: PMNode): ReviewTextIndex {
  let text = '';
  const positions: number[] = [];
  doc.descendants((node, pos) => {
    if (node.isText) {
      const value = node.text ?? '';
      text += value;
      for (let i = 0; i < value.length; i += 1) positions.push(pos + i);
    } else if (node.isBlock && node.isTextblock) {
      if (text.length > 0 && !text.endsWith('\n')) {
        text += '\n';
        positions.push(-1);
      }
    }
    return true;
  });
  return { text, positions };
}

export function reviewAnchorRangeIn(
  index: ReviewTextIndex,
  anchor: ReviewThreadDto['anchor']
): { from: number; to: number } | null {
  const needle = anchor.quote.trim();
  if (!needle) return null;
  let match = index.text.indexOf(needle);
  if (match < 0) return null;
  if (anchor.prefix || anchor.suffix) {
    let best = -1;
    let bestScore = -1;
    let probe = match;
    while (probe >= 0) {
      let score = 0;
      if (anchor.prefix && index.text.slice(Math.max(0, probe - anchor.prefix.length), probe) === anchor.prefix) score += 2;
      if (anchor.suffix && index.text.slice(probe + needle.length, probe + needle.length + anchor.suffix.length) === anchor.suffix) score += 2;
      if (score > bestScore) { bestScore = score; best = probe; }
      probe = index.text.indexOf(needle, probe + 1);
    }
    if (best >= 0) match = best;
  }
  const first = index.positions[match];
  const last = index.positions[match + needle.length - 1];
  if (first === undefined || last === undefined || first < 0 || last < first) return null;
  return { from: first, to: last + 1 };
}

export function reviewAnchorRange(doc: PMNode, anchor: ReviewThreadDto['anchor']): { from: number; to: number } | null {
  return reviewAnchorRangeIn(buildReviewTextIndex(doc), anchor);
}

function decorationsFor(doc: PMNode, threads: ReviewThreadDto[]): DecorationSet {
  if (threads.length === 0) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  const index = buildReviewTextIndex(doc);
  for (const thread of threads) {
    const range = reviewAnchorRangeIn(index, thread.anchor);
    if (!range) continue;
    decorations.push(
      Decoration.inline(range.from, range.to, {
        class: `mle-review-hit${thread.status === 'resolved' ? ' is-resolved' : ''}`,
        'data-review-id': thread.id,
      })
    );
  }
  return decorations.length ? DecorationSet.create(doc, decorations) : DecorationSet.empty;
}

/** Order threads by their current anchor position in the document; missing anchors go last. */
export function orderReviewThreads(doc: PMNode, threads: ReviewThreadDto[]): ReviewThreadDto[] {
  if (threads.length <= 1) return threads.slice();
  const index = buildReviewTextIndex(doc);
  const positions = new Map<string, number>();
  for (const thread of threads) {
    const range = reviewAnchorRangeIn(index, thread.anchor);
    if (range) positions.set(thread.id, range.from);
  }
  return threads
    .map((thread, order) => ({ thread, order }))
    .sort((a, b) => {
      const pa = positions.get(a.thread.id);
      const pb = positions.get(b.thread.id);
      if (pa !== undefined && pb !== undefined) return pa - pb || a.order - b.order;
      if (pa !== undefined) return -1;
      if (pb !== undefined) return 1;
      return a.order - b.order;
    })
    .map(item => item.thread);
}

export const ReviewHighlight = Extension.create({
  name: 'reviewHighlight',
  addProseMirrorPlugins() {
    return [
      new Plugin<ReviewState>({
        key: reviewKey,
        state: {
          init: () => ({ threads: [] }),
          apply(tr, value) {
            const meta = tr.getMeta(reviewKey) as ReviewState | undefined;
            return meta ? { threads: meta.threads } : value;
          },
        },
        props: {
          decorations(state) {
            const value = reviewKey.getState(state);
            return decorationsFor(state.doc, value?.threads ?? []);
          },
        },
      }),
    ];
  },
});
