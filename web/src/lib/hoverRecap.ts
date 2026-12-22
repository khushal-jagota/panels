export function recapRequestComplete(updatedAt: number | null, requestedAt: number | null): boolean {
  return updatedAt !== null && (requestedAt === null || updatedAt > requestedAt);
}
