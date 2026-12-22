/**
 * What a screen says when a machine did not answer the last read of a backend card: a plain
 * sentence that names the machine, so an old card never passes for a fresh one.
 */

export type BackendCardRefreshFailure = Readonly<{ failed_at: string; reason: string }>;

const sameDay = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const otherDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function cardReadTime(value: string, now: number = Date.now()): string {
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return value;
  return instant.toDateString() === new Date(now).toDateString() ? sameDay.format(instant) : otherDay.format(instant);
}

export function cardFailureSentence(backendLabel: string, machineName: string, readAt: string | null | undefined, now?: number): string {
  const shown = readAt ? `Showing the reading from ${cardReadTime(readAt, now)}.` : "No reading yet.";
  return `${backendLabel} on ${machineName} could not be read just now. ${shown}`;
}

export function readWarning(read?: { reason: string | null; stale: boolean; last_good_at: string | null }): string | null {
  if (!read?.reason) return null;
  return read.stale && read.last_good_at
    ? `${read.reason} Showing the reading from ${cardReadTime(read.last_good_at)}.`
    : read.reason;
}
