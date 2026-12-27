/**
 * Apply an external file write while keeping the reader's place.
 *
 * The host pushes the new bytes as one sync; replacing the whole document makes
 * the view jump when the writer inserted or removed blocks above the caret.
 * This computes a top-level block diff, maps the block the caret was in to its
 * new position, restores the viewport offset, and briefly marks changed blocks.
 */
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { applyExternalContent } from './externalContent';

export interface BlockDiff {
  /** Unchanged block index pairs: [oldIndex, newIndex]. */
  matched: Array<[number, number]>;
  /** New block indices that were added or changed. */
  changedNew: number[];
  /** Old block indices that disappeared. */
  removedOld: number[];
}

export interface ExternalUpdateResult {
  changed: boolean;
  changedCount: number;
}

interface BlockRef {
  node: PMNode;
  pos: number;
  key: string;
}

function topBlocks(doc: PMNode): BlockRef[] {
  const blocks: BlockRef[] = [];
  let pos = 0;
  doc.forEach(node => {
    blocks.push({ node, pos, key: JSON.stringify(node.toJSON()) });
    pos += node.nodeSize;
  });
  return blocks;
}

/** Block-level diff with common prefix/suffix trimming and LCS in the middle. */
export function diffTopBlocks(oldKeys: string[], newKeys: string[]): BlockDiff {
  let prefix = 0;
  while (prefix < oldKeys.length && prefix < newKeys.length && oldKeys[prefix] === newKeys[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < oldKeys.length - prefix &&
    suffix < newKeys.length - prefix &&
    oldKeys[oldKeys.length - 1 - suffix] === newKeys[newKeys.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const matched: Array<[number, number]> = [];
  for (let i = 0; i < prefix; i += 1) matched.push([i, i]);
  for (let i = 0; i < suffix; i += 1) {
    matched.push([oldKeys.length - suffix + i, newKeys.length - suffix + i]);
  }

  const oldMid = oldKeys.slice(prefix, oldKeys.length - suffix);
  const newMid = newKeys.slice(prefix, newKeys.length - suffix);
  if (oldMid.length > 0 && newMid.length > 0 && oldMid.length * newMid.length <= 4_000_000) {
    const n = oldMid.length;
    const m = newMid.length;
    const width = m + 1;
    const dp = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i * width + j] = oldMid[i] === newMid[j]
          ? dp[(i + 1) * width + j + 1] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (oldMid[i] === newMid[j]) {
        matched.push([prefix + i, prefix + j]);
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
        i += 1;
      } else {
        j += 1;
      }
    }
  }
  matched.sort((a, b) => a[0] - b[0]);

  const matchedOld = new Set(matched.map(pair => pair[0]));
  const matchedNew = new Set(matched.map(pair => pair[1]));
  const changedNew: number[] = [];
  for (let i = 0; i < newKeys.length; i += 1) if (!matchedNew.has(i)) changedNew.push(i);
  const removedOld: number[] = [];
  for (let i = 0; i < oldKeys.length; i += 1) if (!matchedOld.has(i)) removedOld.push(i);
  return { matched, changedNew, removedOld };
}

/** Map an old block index to where it (or the edit that replaced it) sits now. */
export function mapOldBlockIndex(oldIndex: number, diff: BlockDiff, newCount: number): number {
  if (newCount <= 0) return 0;
  let prev: [number, number] | undefined;
  let next: [number, number] | undefined;
  for (const pair of diff.matched) {
    if (pair[0] === oldIndex) return Math.max(0, Math.min(newCount - 1, pair[1]));
    if (pair[0] < oldIndex) prev = pair;
    else if (pair[0] > oldIndex && !next) next = pair;
  }
  if (prev) return Math.max(0, Math.min(newCount - 1, prev[1] + Math.max(1, oldIndex - prev[0])));
  if (next) return Math.max(0, Math.min(newCount - 1, next[1] - Math.max(1, next[0] - oldIndex)));
  return Math.max(0, Math.min(newCount - 1, oldIndex));
}

function anchorIndex(blocks: BlockRef[], head: number): number {
  if (blocks.length === 0) return -1;
  for (let i = 0; i < blocks.length; i += 1) {
    if (head <= blocks[i].pos + blocks[i].node.nodeSize) return i;
  }
  return blocks.length - 1;
}

export function applyExternalUpdate(editor: Editor, markdownBody: string): ExternalUpdateResult {
  const oldBlocks = topBlocks(editor.state.doc);
  const oldSelection = editor.state.selection;
  const oldIndex = anchorIndex(oldBlocks, oldSelection.head);
  const host = editor.view.dom.closest('.mle-host') as HTMLElement | null;
  let anchorOffset = 0;
  if (host && oldIndex >= 0) {
    const dom = editor.view.nodeDOM(oldBlocks[oldIndex].pos) as HTMLElement | null;
    if (dom && dom.nodeType === 1) {
      anchorOffset = dom.getBoundingClientRect().top - host.getBoundingClientRect().top;
    }
  }

  const applied = applyExternalContent(editor, markdownBody);
  if (!applied.changed) return { changed: false, changedCount: 0 };

  const newBlocks = topBlocks(editor.state.doc);
  const diff = diffTopBlocks(oldBlocks.map(b => b.key), newBlocks.map(b => b.key));
  const changedCount = diff.changedNew.length + diff.removedOld.length;

  if (oldIndex >= 0 && newBlocks.length > 0 && oldSelection.empty) {
    const newIndex = mapOldBlockIndex(oldIndex, diff, newBlocks.length);
    const oldBlock = oldBlocks[oldIndex];
    const newBlock = newBlocks[newIndex];
    const maxOffset = Math.max(1, newBlock.node.nodeSize - 1);
    const offset = Math.max(1, Math.min(maxOffset, oldSelection.head - oldBlock.pos));
    try {
      const next = TextSelection.near(editor.state.doc.resolve(newBlock.pos + offset), 1);
      editor.view.dispatch(editor.state.tr.setSelection(next).setMeta('addToHistory', false));
    } catch {
      // Keep the clamped selection applyExternalContent already installed.
    }
  }

  if (host && oldIndex >= 0 && newBlocks.length > 0) {
    const newIndex = mapOldBlockIndex(oldIndex, diff, newBlocks.length);
    const dom = editor.view.nodeDOM(newBlocks[newIndex].pos) as HTMLElement | null;
    if (dom && dom.nodeType === 1) {
      const current = dom.getBoundingClientRect().top - host.getBoundingClientRect().top;
      host.scrollTop += current - anchorOffset;
    }
  }

  const flashed: HTMLElement[] = [];
  for (const index of diff.changedNew) {
    const block = newBlocks[index];
    if (!block) continue;
    const dom = editor.view.nodeDOM(block.pos);
    if (dom && dom.nodeType === 1) {
      const el = dom as HTMLElement;
      el.classList.add('mle-external-changed');
      flashed.push(el);
    }
  }
  if (flashed.length > 0) {
    window.setTimeout(() => {
      for (const el of flashed) el.classList.remove('mle-external-changed');
    }, 3000);
  }
  return { changed: true, changedCount };
}
