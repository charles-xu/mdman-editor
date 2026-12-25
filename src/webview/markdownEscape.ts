/**
 * Reactivating block syntax from literal paragraph text.
 *
 * The Markdown parser resolves backslash escapes (`\# X` -> text `# X`), so the
 * escape is gone by the time the serializer sees the text node. The serializer
 * only re-escapes *inline* syntax (`*`, `_`, `[`, `]`, `~`, `` ` ``, `\`) and
 * HTML-encodes `<` / `>`; it never protects a paragraph whose first characters
 * happen to be block syntax. So a Word import that correctly wrote
 * `\# license_policy.yaml`, `\- "MIT"` or `1\. first` turned into a heading /
 * list / ordered list on the first save.
 *
 * The fix is applied at serialization time only: top-level paragraphs whose
 * first text node would re-open a block construct get a private-use sentinel
 * inserted (after the digits for ordered lists, so `1.` becomes `1\.`), and
 * the sentinel is replaced by a backslash in the serialized output. Paragraphs
 * inside lists / quotes / table cells are untouched: the prefix (`- `, `> `,
 * `|`) already keeps their text out of block position.
 */

/** Private-use character that survives the serializer untouched. */
const ESCAPE_SENTINEL = '\uE000';

const BLOCK_START: Array<{ re: RegExp; insertAt: (text: string) => string }> = [
  // ATX heading
  { re: /^#{1,6}(?:\s|$)/, insertAt: (t) => ESCAPE_SENTINEL + t },
  // bullet list / thematic break
  { re: /^[-+](?:\s|$)/, insertAt: (t) => ESCAPE_SENTINEL + t },
  { re: /^[-=]{1,}\s*$/, insertAt: (t) => ESCAPE_SENTINEL + t },
  // table row
  { re: /^\|/, insertAt: (t) => ESCAPE_SENTINEL + t },
  // ordered list: escape the delimiter, not the digits (backslash only escapes punctuation)
  {
    re: /^(\d{1,9})([.)])(?:\s|$)/,
    insertAt: (t) => t.replace(/^(\d{1,9})([.)])/, `$1${ESCAPE_SENTINEL}$2`),
  },
];

function protectText(text: string): string {
  if (!text) return text;
  for (const rule of BLOCK_START) {
    if (rule.re.test(text)) return rule.insertAt(text);
  }
  return text;
}

/**
 * Serialize `docJson` through `serialize`, escaping lone top-level paragraphs
 * whose first text would otherwise re-open a Markdown block construct.
 */
export function serializeWithBlockEscapes<T>(docJson: T, serialize: (json: T) => string): string {
  let inserted = false;
  const clone = structuredClone(docJson) as unknown as {
    content?: Array<{
      type?: string;
      content?: Array<{ type?: string; text?: string }>;
    }>;
  };
  if (Array.isArray(clone?.content)) {
    for (const node of clone.content) {
      if (node?.type !== 'paragraph' || !Array.isArray(node.content)) continue;
      const first = node.content[0];
      if (!first || first.type !== 'text' || typeof first.text !== 'string') continue;
      const protectedText = protectText(first.text);
      if (protectedText !== first.text) {
        first.text = protectedText;
        inserted = true;
      }
    }
  }
  const out = serialize(inserted ? (clone as unknown as T) : docJson);
  return inserted ? out.split(ESCAPE_SENTINEL).join('\\') : out;
}
