/** `- [ ] ` must become a checkbox (custom input rule wrapping a valid task list). */
import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';

/** The paragraph content that, once followed by a space, means "task item". */
const MARKER = /^\[( |x|X)\]$/;

export const TaskListInput = Extension.create({
  name: 'taskListInput',

  // Must run before TipTap's own rules so the marker is not left as literal text.
  priority: 1200,

  addProseMirrorPlugins() {
    const editor = this.editor;
    const { taskList, taskItem, listItem } = editor.state.schema.nodes;
    if (!taskList || !taskItem || !listItem) return [];

    return [
      new Plugin({
        props: {
          handleTextInput: (view, from, _to, text) => {
            if (text !== ' ') return false;
            const state = view.state;
            const $from = state.doc.resolve(from);
            const marker = MARKER.exec($from.parent.textBetween(0, $from.parentOffset));
            if (!marker) return false;

            // Already a task item? Nothing to convert.
            for (let depth = $from.depth; depth > 0; depth -= 1) {
              if ($from.node(depth).type === taskItem) return false;
            }

            const checked = marker[1].toLowerCase() === 'x';
            // Drop the marker, then let toggleList rebuild the structure.
            view.dispatch(state.tr.delete($from.start(), from));
            editor
              .chain()
              .focus()
              .toggleList(taskList, taskItem, true)
              // `toggleList`'s attributes argument targets the LIST node, so the
              // checkbox state has to be written onto the item afterwards.
              .updateAttributes(taskItem, { checked })
              .run();
            return true;
          },
        },
      }),
    ];
  },
});
