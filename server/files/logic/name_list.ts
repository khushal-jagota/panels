/** A sentence for a person names this many files. The rest are a count. */
export const SHOWN_NAMES = 20;
/** `count` is the full number when `names` is only the first part of a longer list. */
export function name_list(names: readonly string[], count = names.length): string {
  const shown = names.slice(0, SHOWN_NAMES).map((name) => `"${name}"`);
  const more = count - shown.length;
  return shown.join(', ') + (more > 0 ? ` and ${more} more` : '');
}
