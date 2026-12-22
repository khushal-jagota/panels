/**
 * What a screen says when a machine did not answer the last read of a backend card: a plain
 * sentence that names the machine, so an old card never passes for a fresh one.
 */

export type BackendCardRefreshFailure = Readonly<{ failed_at: string; reason: string }>;

const sameDay = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const otherDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** "14:02" today, "Nov 29, 14:02" before today, in the viewer's time zone. */
export function cardReadTime(value: string, now: number = Date.now()): string {
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return value;
  return instant.toDateString() === new Date(now).toDateString() ? sameDay.format(instant) : otherDay.format(instant);
}

/** "Codex on Mac 1 could not be read just now. Showing the reading from 14:02." */
export function cardFailureSentence(backendLabel: string, machineName: string, readAt: string | null | undefined, now?: number): string {
  const shown = readAt ? `Showing the reading from ${cardReadTime(readAt, now)}.` : "No reading yet.";
  return `${backendLabel} on ${machineName} could not be read just now. ${shown}`;
}
