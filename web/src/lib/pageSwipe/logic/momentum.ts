/** Safari sends the scroll that runs on after the fingers left as more of the same, and never says so. This
 *  tells the two apart. A scroll that runs on gets a little smaller with each event and is never uneven, and
 *  fingers always are. */
const FALLS = 5;
/** Fingers that stop lose more than this from one event to the next. */
const LEAST_LEFT = 0.7;
/** After a pause this long the fingers are back. A scroll that runs on has no pause. */
const PAUSE_MS = 90;

export function createMomentumGuess() {
  let last: { delta: number; time: number } | null = null, falls = 0, runsOn = false;
  return (delta: number, time: number): boolean => {
    const before = last;
    last = { delta, time };
    const size = Math.abs(delta), was = Math.abs(before?.delta ?? 0);
    if (!before || time - before.time > PAUSE_MS || Math.sign(delta) !== Math.sign(before.delta) || size > was * 1.2 + 1) {
      falls = 0;
      return runsOn = false;
    }
    // Small steps come as whole numbers, so several can be the same.
    falls = size < was && size >= was * LEAST_LEFT - 1 ? falls + 1 : size === was ? falls : 0;
    return runsOn ||= falls >= FALLS;
  };
}
