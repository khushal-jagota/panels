export function recapAwaitedUntil(
  recap: string,
  requestedAtSeconds: number | null,
  limitMs: number
): number | null {
  if (recap.trim() || requestedAtSeconds === null) return null;
  return requestedAtSeconds * 1000 + limitMs;
}
