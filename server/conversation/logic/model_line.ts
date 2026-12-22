/**
 * The line and the version that a model ID states, for every backend alike. An ID that does not
 * state exactly one version says nothing, so nobody guesses from it.
 */
interface ModelLine {
  /** The ID without its version. A date or another suffix stays part of the line. */
  readonly line: string;
  readonly version: readonly number[];
}
/** Whole numbers of up to three digits, joined by points or hyphens. A size such as 70b is none. */
const VERSION = /(?<![a-z0-9.])\d{1,3}(?:[.-]\d{1,3})*(?![a-z0-9]|\.\d)/gi;

export function model_line(model_id: string): ModelLine | null {
  const versions = [...model_id.matchAll(VERSION)];
  if (versions.length !== 1) return null;
  const [version] = versions;
  return {
    line:
      model_id.slice(0, version!.index) + '#' + model_id.slice(version!.index + version![0].length),
    version: version![0].split(/[.-]/).map(Number),
  };
}
function compare_versions(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference) return difference;
  }
  return 0;
}
/** The newest choice of the same line that is newer than `model_id`. Never an older one. */
export function newest_of_same_line<T>(
  model_id: string,
  choices: readonly T[],
  ids_of: (choice: T) => readonly string[],
): T | null {
  const from = model_line(model_id);
  if (from === null) return null;
  let newest: { choice: T; version: readonly number[] } | null = null;
  for (const choice of choices)
    for (const id of ids_of(choice)) {
      const listed = model_line(id);
      if (
        listed?.line === from.line &&
        compare_versions(listed.version, newest?.version ?? from.version) > 0
      )
        newest = { choice, version: listed.version };
    }
  return newest?.choice ?? null;
}
