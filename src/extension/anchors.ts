/** Resolve Markdown `#fragment` anchors against document headings. */
import { extractHeadings, type Heading } from './sync/headings';
import { headingSlug } from '../shared/headingNumbers';

function decodeFragment(fragment: string): string {
  const raw = fragment.replace(/^#/, '').trim();
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** GitHub-style heading slug including `-1`, `-2` suffixes for duplicates. */
export function headingSlugs(headings: Array<{ text: string }>): string[] {
  const counts = new Map<string, number>();
  return headings.map(heading => {
    const base = headingSlug(heading.text);
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
  });
}

export function findHeadingByFragment(markdown: string, fragment: string): Heading | null {
  const wanted = decodeFragment(fragment);
  if (!wanted) return null;
  const headings = extractHeadings(markdown);
  const slugs = headingSlugs(headings);
  const index = slugs.findIndex(slug => slug === wanted || slug === wanted.toLowerCase());
  return index >= 0 ? headings[index] : null;
}
