import { createHash } from 'node:crypto';
const rowTexts = new WeakMap<object, string>();
export function compact(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(compact).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const known = rowTexts.get(value);
    if (known !== undefined) return known;
    const object = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(object)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + compact(object[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}
/** The text of one sent row. A row never changes after its read, so its text is made once, and
 *  `compact` and `digest` reuse it inside a larger value. */
export function rowText(row: object): string {
  let text = rowTexts.get(row);
  if (text === undefined) rowTexts.set(row, (text = compact(row)));
  return text;
}
export function digest(value: unknown): string {
  return createHash('sha256').update(compact(value)).digest('hex');
}
export const ORDERING_GENERATION = `intl-${process.versions.icu}-base-v1-review-v5`;
/** Later sources use the same comparator for membership order, including id tie breaks. */
export function compareTitles(
  locale: string,
  left: { title: string; id: string },
  right: { title: string; id: string },
): number {
  return (
    new Intl.Collator(locale, { sensitivity: 'base' }).compare(left.title, right.title) ||
    new Intl.Collator(locale).compare(left.id, right.id)
  );
}
