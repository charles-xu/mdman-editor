/**
 * `- [ ] ` must become a checkbox, like Typora.
 *
 * TipTap's own TaskItem input rule is a `wrappingInputRule` that wraps the
 * current textblock in `taskItem` - but `taskItem` may only live inside a
 * `taskList`, so the wrap produces an invalid structure and the rule fails
 * silently. Measured in the real webview: typing `- [ ] 待办` leaves a plain
 * bullet list whose text is `\[ \] 待办`, and the serializer escapes it, so the
 * marker degrades.
 *
 * Rather than doing schema surgery on the rule's transaction, this fires on the
 * same `handleTextInput` hook, deletes the marker, and hands the conversion to
 * `toggleList` - the tested command path that already knows how to rebuild
 * lists.
 */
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
