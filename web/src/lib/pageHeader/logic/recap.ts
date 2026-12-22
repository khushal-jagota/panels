/** When an empty recap stops being awaited, in Unix milliseconds. Null when nobody asked. */
export function recapAwaitedUntil(
  recap: string,
  requestedAtSeconds: number | null,
  limitMs: number
): number | null {
  if (recap.trim() || requestedAtSeconds === null) return null;
  return requestedAtSeconds * 1000 + limitMs;
}
