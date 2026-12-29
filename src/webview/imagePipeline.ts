/** Image paste / drop / host-saved handling: bytes go to the host, nodes insert on image.saved. */
import type { Editor } from '@tiptap/core';
import type { HostToWebview } from '../shared/protocol';
import { EXT_BY_MIME } from '../shared/protocol';

export interface ImagePipelineDeps {
  /** The live editor; read on every event so a recreated editor is picked up. */
  editor: () => Editor;
  /** How a message reaches the host. */
  post: (message: unknown) => void;
  /** Show the "out of sync, reload" banner - only used when a save fails. */
  outOfSync: (detail: string) => void;
}

/** Where each in-flight paste/drop wants its image. Keyed by request id. */
type Pending = Map<string, { position: number; name: string }>;

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let chunk = '';
  const step = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += step) {
    chunk += String.fromCharCode(...bytes.subarray(offset, offset + step));
  }
  return btoa(chunk);
}

export interface ImagePipeline {
  /** Handle the host's `image.saved` answer. */
  handleSaved: (message: Extract<HostToWebview, { type: 'image.saved' }>) => void;
  /** Attach the paste and drop listeners to the editor's DOM. */
  attach: () => void;
}

export function createImagePipeline(deps: ImagePipelineDeps): ImagePipeline {
  const pending: Pending = new Map();

  async function insert(file: File, position: number): Promise<void> {
    const requestId = `img-${Math.random().toString(36).slice(2, 10)}`;
    pending.set(requestId, { position, name: file.name || 'image' });
    const dataBase64 = await fileToBase64(file);
    const name = file.name || `image-${Date.now()}.${EXT_BY_MIME[file.type] ?? 'png'}`;
    deps.post({ type: 'image.paste', requestId, name, dataBase64 });
  }

  function dropPosition(event: DragEvent): number {
    const withPoint = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    const range = withPoint.caretRangeFromPoint?.call(document, event.clientX, event.clientY);
    if (!range) return deps.editor().state.selection.from;
    try {
      return deps.editor().view.posAtDOM(range.startContainer, range.startOffset);
    } catch {
      return deps.editor().state.selection.from;
    }
  }

  /** The image files in a paste/drop payload; empty means "not ours". */
  const imageFiles = (files: FileList | null | undefined): File[] =>
    Array.from(files ?? []).filter(file => file.type.startsWith('image/'));

  return {
    handleSaved(message) {
      const job = pending.get(message.requestId);
      pending.delete(message.requestId);
      if (!message.path) {
        if (job) deps.outOfSync(message.error ?? 'Could not save the image.');
        return;
      }
      const editor = deps.editor();
      // A `dialog` request has no queued job: it came from Ctrl+Shift+I, so
      // insert at the caret instead of at a remembered position.
      const position = job?.position ?? editor.state.selection.from;
      const name = job?.name ?? message.path.split('/').pop() ?? 'image';
      editor
        .chain()
        .focus()
        .insertContentAt(position, [
          { type: 'image', attrs: { src: message.path, alt: name, title: null } },
          { type: 'paragraph' },
        ])
        .run();
    },

    attach() {
      const dom = deps.editor().view.dom;

      dom.addEventListener('paste', event => {
        const images = imageFiles(event.clipboardData?.files);
        // Plain text / HTML falls through to TipTap.
        if (images.length === 0) return;
        event.preventDefault();
        const position = deps.editor().state.selection.from;
        images.forEach((file, index) => void insert(file, position + index));
      });

      dom.addEventListener('drop', event => {
        const images = imageFiles(event.dataTransfer?.files);
        if (images.length === 0) return;
        event.preventDefault();
        const position = dropPosition(event);
        images.forEach((file, index) => void insert(file, position + index));
      });
    },
  };
}
