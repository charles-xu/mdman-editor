/** Image node displaying through the webview resource protocol while keeping the Markdown source unchanged. */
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

/** Paragraph that holds only an image stays a paragraph (upstream unwrapped it). */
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
