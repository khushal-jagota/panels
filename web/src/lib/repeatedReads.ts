// The live socket and the query cache both reach this file, so it imports nothing from the app.
import { get, writable, type Readable } from "svelte/store";

/** `returns` counts how often the page got its connection, the first time included. */
export type ConnectionNow = { connected: boolean; returns: number };
const now = writable<ConnectionNow>({ connected: false, returns: 0 });
export const connectionNow: Readable<ConnectionNow> = now;
const waitingForReturn = new Set<() => void>();

export function noteConnection(connected: boolean): void {
  const before = get(now);
  if (before.connected === connected) return;
  now.set({ connected, returns: before.returns + (connected ? 1 : 0) });
  if (!connected) return;
  const waiting = [...waitingForReturn];
  waitingForReturn.clear();
  for (const again of waiting) again();
}

/** Failed reads that run again by themselves, each with the count of returns at its failure. */
const repeatedReads = new WeakMap<object, number>();

export function gotNoAnswer(error: unknown): error is Error {
  if (error instanceof TypeError) return true;
  if (!(error instanceof Error)) return false;
  const { code, status } = error as { code?: unknown; status?: unknown };
  // The conversation reads use 0.
  return code === "network" || code === "timeout" || status === 0;
}

/** A proxy answers with these for a home that is down. With words in the answer, it is a refusal of the home. */
export function isProxyAnswer(status: number): boolean {
  return [502, 503, 504].includes(status);
}

/** Only for a read that its owner repeats when the connection returns. A failed press must keep its words. */
export function noteRepeatedRead(error: unknown): void {
  if (gotNoAnswer(error)) repeatedReads.set(error, get(now).returns);
}

/** For a read outside the query cache: `again` runs when the connection returns. */
export function repeatOnReturn(error: unknown, again: () => void): void {
  if (!gotNoAnswer(error)) return;
  noteRepeatedRead(error);
  waitingForReturn.add(again);
}

export function connectionReturned(): Promise<void> {
  return new Promise(resolve => { waitingForReturn.add(resolve); });
}

/** True while there is no connection, and for a failure from before the connection returned. */
export function isRepeatedRead(error: unknown, { connected, returns }: ConnectionNow): boolean {
  const failedAt = error && typeof error === "object" ? repeatedReads.get(error) : undefined;
  return failedAt !== undefined && (!connected || failedAt < returns);
}
