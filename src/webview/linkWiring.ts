/** Host bridge for link editing and host-side dialog requests. */
import type { Editor } from '@tiptap/core';
import type { HostBridge } from './shortcuts';
import { showPrompt } from './anchoredPrompt';

export interface LinkWiringOptions {
  getEditor: () => Editor | null;
  caretAnchor: () => { x: number; y: number } | null;
  requestHost: (request: 'insertImage' | 'toggleSourceMode' | 'toggleSidebar', line?: number) => void;
  topVisibleFileLine: () => number | undefined;
}

export function createHostBridge(options: LinkWiringOptions): HostBridge {
  const currentLinkHref = (): string => {
    const editor = options.getEditor();
    if (!editor) return '';
    const attrs = editor.getAttributes('link') as { href?: string };
    return attrs.href ?? '';
  };

  const applyLink = (href: string | null): void => {
    if (!href) return;
    options.getEditor()?.chain().focus().extendMarkRange('link').setLink({ href }).run();
  };

  return {
    editLink: () => {
      const anchor = options.caretAnchor() ?? { x: window.innerWidth / 2, y: 80 };
      showPrompt({
        x: anchor.x,
        y: anchor.y,
        label: '链接地址',
        placeholder: 'https://example.com 或相对路径',
        value: currentLinkHref(),
        onSubmit: href => applyLink(href.length > 0 ? href : null),
        onCancel: () => options.getEditor()?.commands.focus(),
      });
    },
    insertImage: () => options.requestHost('insertImage'),
    toggleSourceMode: () => options.requestHost('toggleSourceMode', options.topVisibleFileLine()),
    toggleSidebar: () => options.requestHost('toggleSidebar'),
  };
}
