/**
 * Image node that displays through the webview resource protocol while keeping
 * the Markdown attribute relative.
 *
 * The rule that matters: `attrs.src` is the source of truth for serialization
 * and is NEVER rewritten. Resolution happens only in `renderHTML`, so a paste
 * writes `assets/image-….png` to disk and the file stays portable.
 *
 * `inline: true` — and why it matters for real documents:
 *
 * Markdown has no "block image" concept: `![alt](src)` is inline syntax, and
 * Word/PDF imports routinely put an image INSIDE a paragraph (e.g. a logo and
 * a run of bold text in the same blockquote paragraph, or an image in a table
 * cell). TipTap's default Image node is a block node, so such a paragraph
 * parses into an invalid ProseMirror document (a block node inside a
 * paragraph's `inline*` content), and the very next keystroke, Enter, or paste
 * into that paragraph throws "Called contentMatchAt on a node with invalid
 * content" / "Invalid content for node paragraph" and the edit is dropped.
 *
 * As an inline node, standalone images still parse as a paragraph holding
 * only that image (valid `inline*`), and inline images sit beside text (valid
 * too). A block-level image commands like `setImage` still wrap it in a
 * paragraph; that is the same Markdown that gets serialized.
 */
import { mergeAttributes } from '@tiptap/core';
import Image, { type ImageOptions } from '@tiptap/extension-image';
import Paragraph from '@tiptap/extension-paragraph';

let resourceBase = '';

export function setResourceBase(base: string): void {
  resourceBase = base.endsWith('/') ? base : `${base}/`;
}

const ABSOLUTE = /^(https?:|data:|blob:|vscode-webview-resource:|vscode-resource:|file:|\/\/)/i;

export function resolveImageSrc(src: string): string {
  if (!src || ABSOLUTE.test(src) || !resourceBase) return src;
  try {
    return new URL(src, resourceBase).href;
  } catch {
    return src;
  }
}

/**
 * Markdown 图片目标的合法写法。
 *
 * CommonMark 的 `![alt](dest)` 里目标**不能含裸空格**（`assets/a b/fig.png` 会让整条
 * 图片语法被当成普通文字）；编辑器从 `<assets/a b/fig.png>` 解析得到 `attrs.src` 是
 * 解码后的带空格路径，默认的 `renderMarkdown` 直接拼 `![alt](src)` 写回去就变成
 * 不可解析的文本，下次打开图就没了。含空白/括号/尖括号时用尖括号包裹（与
 * `docx2md.mjs` 的 `markdownImage` 同一写法），其余原样输出。
 */
export function imageMarkdown(src: string, alt: string, title: string): string {
  const destination = /[\s()<>]/.test(src) ? `<${src.replace(/>/g, '%3E')}>` : src;
  return title ? `![${alt}](${destination} "${title}")` : `![${alt}](${destination})`;
}

export const LiveImage = Image.extend({
  addOptions(): ImageOptions {
    return { ...(this.parent?.() ?? { allowBase64: false, HTMLAttributes: {}, resize: false }), inline: true };
  },
  renderHTML({ node, HTMLAttributes }) {
    const src = resolveImageSrc(String(node.attrs.src ?? ''));
    return [
      'img',
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        src,
        alt: node.attrs.alt ?? null,
        title: node.attrs.title ?? null,
        'data-md-src': String(node.attrs.src ?? ''),
      }),
    ];
  },
  // 默认实现直接 `![alt](src)`：src 含空格/括号（Word 导入的 `<assets/带 空格/…>`）
  // 写回去就不是图片语法了。按 CommonMark 规则用尖括号包裹。
  renderMarkdown(node) {
    const src = String(node.attrs?.src ?? '');
    const alt = String(node.attrs?.alt ?? '');
    const title = String(node.attrs?.title ?? '');
    return imageMarkdown(src, alt, title);
  },
});

/**
 * Paragraph whose Markdown parser keeps a paragraph that holds only an image
 * as a paragraph.
 *
 * Upstream Paragraph unwraps a single-image paragraph:
 * `tokens.length === 1 && tokens[0].type === 'image'` → `helpers.parseChildren([tokens[0]])`,
 * returning the image node itself instead of a paragraph. That was written for
 * a block-level image node. With the image inline (see `LiveImage`), the
 * unwrapped image is not a block node, so inside a blockquote / list item it
 * makes the document invalid (`Invalid content for node blockquote: <image>`)
 * and typing throws again — the same failure on a different node path.
 *
 * Here every paragraph stays a paragraph and its inline image token is parsed
 * as inline content. Everything else mirrors upstream Paragraph: `&nbsp;`
 * paragraphs become empty paragraphs so blank-line runs still survive.
 */
const NBSP_CHAR = '\u00A0';
const EMPTY_PARAGRAPH_MARKDOWN = '&nbsp;';

export const ParagraphKeepingImages = Paragraph.extend({
  parseMarkdown(token, helpers) {
    const tokens = token.tokens || [];
    const content = helpers.parseInline(tokens);
    const hasExplicitEmptyParagraphMarker =
      tokens.length === 1 &&
      tokens[0].type === 'text' &&
      (tokens[0].raw === EMPTY_PARAGRAPH_MARKDOWN ||
        tokens[0].text === EMPTY_PARAGRAPH_MARKDOWN ||
        tokens[0].raw === NBSP_CHAR ||
        tokens[0].text === NBSP_CHAR);
    if (
      hasExplicitEmptyParagraphMarker &&
      content.length === 1 &&
      content[0].type === 'text' &&
      (content[0].text === EMPTY_PARAGRAPH_MARKDOWN || content[0].text === NBSP_CHAR)
    ) {
      return helpers.createNode('paragraph', undefined, []);
    }
    return helpers.createNode('paragraph', undefined, content);
  },
});
