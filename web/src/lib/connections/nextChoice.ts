/** The arrow keys of a radio group: the place to go to, or null for another key. */
export function nextChoice(key: string, at: number, count: number): number | null {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[key];
  return step === undefined ? null : (at + step + count) % count;
}
