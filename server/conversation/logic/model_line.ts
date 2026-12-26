/**
 * The line and the version that a model ID states, for every backend alike. An ID that does not
 * state exactly one version says nothing, so nobody guesses from it.
 */
interface ModelLine {
  /** The ID without its version, its date and its variant in brackets. */
  readonly line: string;
  readonly version: readonly number[];
}
/** Whole numbers of up to three digits, joined by points or hyphens. A size such as 70b is none. */
const VERSION = /(?<![a-z0-9.])\d{1,3}(?:[.-]\d{1,3})*(?![a-z0-9]|\.\d)/gi;
/** A variant in brackets, such as a context size. */
const suffix_of = (model_id: string): string => /\[[^\]]+\]$/.exec(model_id)?.[0] ?? '';

export function model_line(model_id: string): ModelLine | null {
  // A release date of eight digits and a variant in brackets do not make another line.
  const id = model_id.replace(/\[[^\]]+\]$/, '').replace(/[-@]\d{8}(?!\d)/, '');
  const versions = [...id.matchAll(VERSION)];
  if (versions.length !== 1) return null;
  const [version] = versions;
  return {
    line: id.slice(0, version!.index) + '#' + id.slice(version!.index + version![0].length),
    version: version![0].split(/[.-]/).map(Number),
  };
}
export function compare_versions(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference) return difference;
  }
  return 0;
}
/**
 * The newest choice of the same line that is newer than `model_id`. Never an older one. Of two
 * choices of that version, the one with the same variant in brackets.
 */
export function newest_of_same_line<T>(
  model_id: string,
  choices: readonly T[],
  ids_of: (choice: T) => readonly string[],
): T | null {
  const from = model_line(model_id);
  if (from === null) return null;
  const suffix = suffix_of(model_id);
  let newest: { choice: T; version: readonly number[]; same_suffix: boolean } | null = null;
  for (const choice of choices) {
    const ids = ids_of(choice);
    const same_suffix = (ids.map(suffix_of).find(Boolean) ?? '') === suffix;
    for (const id of ids) {
      const listed = model_line(id);
      if (listed?.line !== from.line || compare_versions(listed.version, from.version) <= 0)
        continue;
      const difference = newest ? compare_versions(listed.version, newest.version) : 1;
      if (difference > 0 || (difference === 0 && same_suffix && !newest!.same_suffix))
        newest = { choice, version: listed.version, same_suffix };
    }
  }
  return newest?.choice ?? null;
}
