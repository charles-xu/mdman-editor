/**
 * Headless harness for the real serializer.
 *
 * It builds the shipped extension set (via `buildExtensions`), minus anything
 * that needs a live browser (mermaid diagram rendering), so `node --test` can
 * prove what the Markdown round-trip actually produces. Sharing the extension
 * list is the point: the tests measure the real editor, not a copy.
 */
import { Editor } from '@tiptap/core';
import { Mermaid } from './extensions/mermaid';
import { Plantuml } from './extensions/plantuml';
import { buildExtensions, type EditorSettings } from './editor';
import { DEFAULT_SPELL_STATE, type SpellState } from './extensions/spellcheck';

const settings: EditorSettings = { mermaidTheme: 'default', mermaidLook: 'classic' };

/** Same node, same Markdown contract, no async diagram rendering. */
const MermaidWithoutDiagram = Mermaid.extend({
  addNodeView() {
    return () => {
      const dom = document.createElement('pre');
      const code = document.createElement('code');
      dom.appendChild(code);
      return { dom, contentDOM: code };
    };
  },
});

const PlantumlWithoutDiagram = Plantuml.extend({
  addNodeView() {
    return () => {
      const dom = document.createElement('pre');
      const code = document.createElement('code');
      dom.appendChild(code);
      return { dom, contentDOM: code };
    };
  },
});

export function createHarnessEditor(element: HTMLElement, options: { spellState?: () => SpellState } = {}): Editor {
  return new Editor({
    element,
    content: '',
    extensions: buildExtensions(settings, MermaidWithoutDiagram, {
      onDocumentChanged: () => {},
      onLinkClick: () => {},
      spellState: options.spellState ?? (() => DEFAULT_SPELL_STATE),
    }, PlantumlWithoutDiagram),
  });
}

/** parse -> ProseMirror -> serialize, exactly once. */
export function serializeDocument(markdown: string): string {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = createHarnessEditor(element);
  try {
    editor.commands.setContent(markdown, { contentType: 'markdown', emitUpdate: false });
    return editor.getMarkdown();
  } finally {
    editor.destroy();
    element.remove();
  }
}
