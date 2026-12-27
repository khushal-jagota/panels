/** The height that each HTML had here the last time, so that its place has the right size at once. */
const KEY = "panels.html-heights";
const KEPT = 300;

function read(): [string, number][] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(kept) ? kept : [];
  } catch { return []; }
}
export function lastHeight(address: string): number | null {
  return read().find(([one]) => one === address)?.[1] ?? null;
}
export function keepHeight(address: string, height: number): void {
  const kept = read().filter(([one]) => one !== address);
  try { localStorage.setItem(KEY, JSON.stringify([...kept, [address, height]].slice(-KEPT))); }
  catch { /* Without storage, the place starts at its standard height. */ }
}
