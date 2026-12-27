/**
 * Hard stop for document edits in read-only preview.
 *
 * Toolbar/shortcut gating handles the visible paths; this filter also rejects
 * any remaining doc-changing transaction (list commands, checkbox toggles,
 * paste/drop, lint fixes) while still letting host-driven content replacement
 * through.
 */
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';

export interface ReadOnlyGuardOptions {
  enabled: () => boolean;
}

export const ReadOnlyGuard = Extension.create<ReadOnlyGuardOptions>({
  name: 'readOnlyGuard',
  addOptions() {
    return { enabled: () => false };
  },
  addProseMirrorPlugins() {
    const isEnabled = this.options.enabled;
    return [
      new Plugin({
        key: new PluginKey('readOnlyGuard'),
        filterTransaction(tr) {
          if (!isEnabled()) return true;
          if (!tr.docChanged) return true;
          return tr.getMeta('uiEvent') === 'external-content';
        },
      }),
    ];
  },
});
