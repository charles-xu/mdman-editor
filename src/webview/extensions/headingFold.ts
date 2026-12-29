/**
 * Fold sections under headings.
 *
 * Visual-only: hidden blocks stay in the document and serialize unchanged.
 * Fold state lives in plugin state as heading block positions, remapped on
 * edits and cleared on host-driven full replacements. Moving the selection
 * into a hidden block unfolds its section automatically.
 */
import { Extension } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';

type FoldAction =
  | { type: 'toggle'; pos: number }
  | { type: 'remove'; pos: number }
  | { type: 'removeMany'; positions: number[] }
  | { type: 'clear' }
  | { type: 'foldAll' }
  | { type: 'unfoldAll' };

export interface HeadingFoldOptions {
  /** Folding is a read-only preview affordance; off while editing. */
  enabled: () => boolean;
}

export const foldKey = new PluginKey<Set<number>>('headingFold');

interface BlockInfo {
  pos: number;
  size: number;
  level: number | null;
}

function topBlocks(doc: PMNode): BlockInfo[] {
  const blocks: BlockInfo[] = [];
  let pos = 0;
  doc.forEach(node => {
    blocks.push({
      pos,
      size: node.nodeSize,
      level: node.type.name === 'heading' ? Number(node.attrs.level ?? 1) : null,
    });
    pos += node.nodeSize;
  });
  return blocks;
}

/** Map each hidden block position to the folded heading position hiding it. */
function hiddenOwners(blocks: BlockInfo[], folded: Set<number>): Map<number, number> {
  const hidden = new Map<number, number>();
  for (const foldPos of folded) {
    const start = blocks.findIndex(block => block.pos === foldPos);
    if (start < 0 || blocks[start].level === null) continue;
    const level = blocks[start].level as number;
    for (let i = start + 1; i < blocks.length; i += 1) {
      if (blocks[i].level !== null && (blocks[i].level as number) <= level) break;
      if (!hidden.has(blocks[i].pos)) hidden.set(blocks[i].pos, foldPos);
    }
  }
  return hidden;
}

function headingPositions(doc: PMNode): number[] {
  return topBlocks(doc).filter(block => block.level !== null).map(block => block.pos);
}

function foldStatePlugin(isEnabled: () => boolean): Plugin<Set<number>> {
  return new Plugin<Set<number>>({
    key: foldKey,
    state: {
      init: () => new Set<number>(),
      apply(tr, value, _oldState, newState) {
        if (!isEnabled()) return new Set<number>();
        let next = new Set(value);
        const meta = tr.getMeta(foldKey) as FoldAction | undefined;
        if (meta) {
          if (meta.type === 'toggle') {
            if (next.has(meta.pos)) next.delete(meta.pos);
            else next.add(meta.pos);
          } else if (meta.type === 'remove') {
            next.delete(meta.pos);
          } else if (meta.type === 'removeMany') {
            for (const pos of meta.positions) next.delete(pos);
          } else if (meta.type === 'clear' || meta.type === 'unfoldAll') {
            next.clear();
          } else if (meta.type === 'foldAll') {
            next = new Set(headingPositions(newState.doc));
          }
        }
        if (tr.docChanged) {
          if (tr.getMeta('uiEvent') === 'external-content') {
            next.clear();
          } else {
            const mapped = new Set<number>();
            for (const pos of next) {
              const nextPos = tr.mapping.map(pos, 1);
              const node = newState.doc.nodeAt(nextPos);
              if (node?.type.name === 'heading') mapped.add(nextPos);
            }
            next = mapped;
          }
        }
        return next;
      },
    },
    appendTransaction(transactions, _oldState, newState) {
      if (!isEnabled()) return null;
      if (!transactions.some(tr => tr.selectionSet || tr.docChanged)) return null;
      const folded = foldKey.getState(newState);
      if (!folded || folded.size === 0) return null;
      const blocks = topBlocks(newState.doc);
      const hidden = hiddenOwners(blocks, folded);
      if (hidden.size === 0) return null;
      const head = newState.selection.head;
      for (const block of blocks) {
        if (head >= block.pos && head <= block.pos + block.size) {
          const owners: number[] = [];
          for (const foldPos of folded) {
            const start = blocks.findIndex(b => b.pos === foldPos);
            if (start < 0 || blocks[start].level === null) continue;
            const level = blocks[start].level as number;
            const index = blocks.indexOf(block);
            if (index <= start) continue;
            let hides = true;
            for (let i = start + 1; i < index; i += 1) {
              if (blocks[i].level !== null && (blocks[i].level as number) <= level) {
                hides = false;
                break;
              }
            }
            if (hides) owners.push(foldPos);
          }
          if (owners.length === 0) return null;
          return newState.tr.setMeta(foldKey, { type: 'removeMany', positions: owners } satisfies FoldAction);
        }
      }
      return null;
    },
    props: {
      decorations(state) {
        if (!isEnabled()) return DecorationSet.empty;
        const folded = foldKey.getState(state) ?? new Set<number>();
        const blocks = topBlocks(state.doc);
        const hidden = hiddenOwners(blocks, folded);
        const decorations: Decoration[] = [];
        for (const block of blocks) {
          if (hidden.has(block.pos)) {
            decorations.push(Decoration.node(block.pos, block.pos + block.size, { class: 'mle-folded' }));
            continue;
          }
          if (block.level === null) continue;
          const isFolded = folded.has(block.pos);
          decorations.push(
            Decoration.widget(
              block.pos + 1,
              view => {
                const toggle = document.createElement('span');
                toggle.className = 'mle-fold-toggle';
                toggle.textContent = isFolded ? '▸' : '▾';
                toggle.setAttribute('aria-label', isFolded ? '展开章节' : '折叠章节');
                toggle.title = isFolded ? '展开章节' : '折叠章节';
                toggle.addEventListener('mousedown', event => event.preventDefault());
                toggle.addEventListener('click', event => {
                  event.preventDefault();
                  event.stopPropagation();
                  view.dispatch(view.state.tr.setMeta(foldKey, { type: 'toggle', pos: block.pos } satisfies FoldAction));
                });
                return toggle;
              },
              { side: -1, key: `fold-toggle-${block.pos}-${isFolded ? 'f' : 'u'}` }
            )
          );
        }
        return DecorationSet.create(state.doc, decorations);
      },
    },
  });
}

export function foldAllHeadings(editor: Editor): void {
  editor.view.dispatch(editor.state.tr.setMeta(foldKey, { type: 'foldAll' } satisfies FoldAction));
}

export function unfoldAllHeadings(editor: Editor): void {
  editor.view.dispatch(editor.state.tr.setMeta(foldKey, { type: 'unfoldAll' } satisfies FoldAction));
}

/** Re-evaluate fold decorations and state after the read-only gate flips. */
export function refreshHeadingFold(editor: Editor): void {
  editor.view.dispatch(editor.state.tr);
}

export const HeadingFold = Extension.create<HeadingFoldOptions>({
  name: 'headingFold',
  addOptions() {
    return { enabled: () => false };
  },
  addProseMirrorPlugins() {
    return [foldStatePlugin(this.options.enabled)];
  },
});

/** Folded heading positions, exported for tests. */
export function foldedPositions(state: EditorState): Set<number> {
  return foldKey.getState(state) ?? new Set<number>();
}
