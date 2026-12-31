import { ListItem, OrderedList } from '@tiptap/extension-list';

function parseMarkedListItem(token: any, helpers: any) {
  const content: any[] = [];
  for (const child of token?.tokens ?? []) {
    if (child.type === 'text') {
      const inline = child.tokens ? helpers.parseInline(child.tokens) : helpers.parseInline([child]);
      if (inline.length) content.push({ type: 'paragraph', content: inline });
    } else if (child.type === 'paragraph') {
      content.push(...helpers.parseChildren([child]));
    } else if (child.type === 'list') {
      content.push(...helpers.parseChildren([child]));
    } else if (child.type === 'code') {
      content.push({
        type: 'codeBlock',
        attrs: { language: child.lang || null },
        content: child.text ? [{ type: 'text', text: child.text }] : undefined,
      });
    } else if (child.type !== 'space') {
      const parsed = helpers.parseChildren([child]);
      if (parsed.length) content.push(...parsed);
    }
  }
  if (content.length === 0) content.push({ type: 'paragraph' });
  if (content[0].type !== 'paragraph') content.unshift({ type: 'paragraph' });
  return { type: 'listItem', content };
}

/** Use marked's native list tokenizer so nested ordered lists keep their own start. */
export const OrderedListWithNativeMarkdown = OrderedList.extend({
  markdownTokenizer: null as never,
  parseMarkdown(token: any, helpers: any) {
    if (token?.type !== 'list' || !token.ordered) return [];
    const attrs = token.start && token.start !== 1 ? { start: token.start } : undefined;
    return {
      type: 'orderedList',
      attrs,
      content: (token.items ?? []).map((item: any) => parseMarkedListItem(item, helpers)),
    };
  },
});

export const ListItemWithNativeMarkdown = ListItem.extend({
  markdownTokenizer: null as never,
  parseMarkdown(token: any, helpers: any) {
    if (token?.type !== 'list_item') return [];
    return parseMarkedListItem(token, helpers);
  },
});
