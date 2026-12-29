/**
 * Shared real-editor bootstrap for webview tests.
 *
 * Installs jsdom before loading the compiled editor bundle (order matters), and
 * provides the common "fresh container + real editor + initial content" setup.
 */
import { installDom } from './jsdom.mjs';

export const dom = installDom();
export const { createEditor } = await import('../../dist/test/realEditor.js');
const { applyExternalContent } = await import('../../dist/test/externalContent.js');
export { applyExternalContent };

/**
 * Open a real editor in a fresh container.
 *
 * @param {string} [markdown] initial markdown; undefined leaves the editor empty
 * @param {object} [options]
 * @param {object} [options.settings] merged over the mermaid defaults
 * @param {object} [options.callbacks] merged over the no-op callbacks
 * @param {boolean} [options.external] seed through applyExternalContent (host push path)
 * @param {boolean} [options.focus] focus the start after seeding
 */
export function openTestEditor(markdown, options = {}) {
  const { settings = {}, callbacks = {}, external = false, focus = false } = options;
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(
    el,
    { mermaidTheme: 'default', mermaidLook: 'classic', ...settings },
    { onDocumentChanged: () => {}, onLinkClick: () => {}, ...callbacks }
  );
  if (markdown !== undefined) {
    if (external) applyExternalContent(editor, markdown);
    else editor.commands.setContent(markdown, { contentType: 'markdown', emitUpdate: false });
  }
  if (focus) editor.commands.focus('start');
  return editor;
}
