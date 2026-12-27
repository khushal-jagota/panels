/** Builds a page of the memory from parts. A text from outside stays inside its part. */

export const TIMELINE = '<!-- timeline -->';
const LINE_ENDS = /\r\n|[\n\r\v\f\u2028\u2029]/;

/** The address of each link, without the marks of the sentence around it. */
export const links_in = (text: string): string[] => [
  ...new Set(
    (text.match(/https?:\/\/[^\s<>"')\]]+/gi) ?? []).map((url) => url.replace(/[.,;:!?]+$/, '')),
  ),
];
export const one_line = (text: string) => text.replace(/\s+/g, ' ').trim();
/** GBrain divides a page at a comment, and a link in a quotation is no link of the page. */
const COMMENT = ['<!--', '< !--'] as const;
const LINK = ['[[', '[ ['] as const;
const without_comments = (text: string) => text.replaceAll(...COMMENT);
const without_marks = (text: string) => without_comments(text).replaceAll(...LINK);
/** The words as they were before they went into a page. */
export const with_marks_again = (text: string) =>
  text.replaceAll(LINK[1], LINK[0]).replaceAll(COMMENT[1], COMMENT[0]);

/** Only the functions below make one, so no plain text gets into a page. */
class PagePart {
  readonly #text: string;
  constructor(text: string) {
    this.#text = text;
  }
  toString(): string {
    return this.#text;
  }
}
export type { PagePart };
const part = (text: string) => new PagePart(text.trim() ? text : '');

export const heading = (level: 2 | 3, text: string) =>
  part(`${'#'.repeat(level)} ${without_marks(one_line(text))}`);
/** One paragraph. The caller begins it with words of Panels. */
export const paragraph = (text: string) => part(without_marks(one_line(text)));
export const list = (items: readonly string[]) =>
  part(items.map((item) => `- ${without_marks(one_line(item))}`).join('\n'));
/** Exact words, with their lines. A quotation in a quotation has depth 2. */
export const quotation = (text: string, depth: 1 | 2 = 1) =>
  part(
    without_marks(text)
      .split(LINE_ENDS)
      .map((line) => `${'> '.repeat(depth)}${line}`)
      .join('\n'),
  );
/** Markdown with headings of its own, for a page that holds no words of the User. */
export const markdown = (text: string) => part(without_comments(text));

const in_one_line = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(in_one_line)
    : typeof value === 'string'
      ? one_line(value)
      : value;
export function render_page(
  fields: Readonly<Record<string, string | number | readonly string[] | null>>,
  above: readonly PagePart[],
  below: readonly PagePart[],
): string {
  const lines = Object.entries(fields)
    .filter(([, value]) => value !== null)
    .map(([name, value]) => `${name}: ${without_comments(JSON.stringify(in_one_line(value)))}`);
  const text = (parts: readonly PagePart[]) => parts.map(String).filter(Boolean).join('\n\n');
  return `---\n${lines.join('\n')}\n---\n\n${text(above)}\n\n${TIMELINE}\n\n${text(below)}\n`;
}
