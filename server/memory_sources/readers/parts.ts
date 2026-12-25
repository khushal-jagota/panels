import { createHash } from 'node:crypto';
import { PlannerError } from '../../core/contracts.ts';
import type { OutsidePage } from '../../memory/contracts.ts';
import { ServiceRefused, type ReadPart } from './contracts.ts';
import { list_of, record_of, text_of } from './records.ts';

const PAGES_OF_A_PART = 50;
const HOUR = 60 * 60;
/** How long a failed item waits after each try. After the last one it is asked only when it changed. */
const WAITS = [HOUR, 6 * HOUR, 24 * HOUR, 72 * HOUR];
/** When so many items fail one after the other, the service itself has the fault. */
const FAILURES_IN_A_ROW = 3;
const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();
const mark_of = (item: unknown) =>
  createHash('sha256').update(JSON.stringify(item)).digest('hex').slice(0, 16);

interface FailedItem {
  readonly id: string;
  readonly tries: number;
  /** No more tries by itself after the last wait. */
  readonly next_try: number | null;
  /** The reading that failed began here, so a later one must not begin after it. */
  readonly until: string;
  /** The service does not list an old item again. Null when nobody asks for it any more. */
  readonly item: unknown;
  readonly mark: string;
}
/** How many items of an account could not be read, and if they are tried again. */
export function failed_items(last_read: unknown): { count: number; tries_again: boolean } | null {
  const failed = list_of(last_read, 'failed') as readonly FailedItem[];
  if (!failed.length) return null;
  return { count: failed.length, tries_again: failed.some(({ next_try }) => next_try !== null) };
}
const stops_the_reading = (error: unknown) =>
  error instanceof PlannerError ||
  (error instanceof ServiceRefused && (error.status === 429 || error.status === 401));

/**
 * Reads each item once, also when a refusal cuts the reading: `last_read` then holds what is
 * done. `until` is the time from which the next whole reading starts. An item that fails does not
 * hold up the others. `read` gets the time from which this one item is missing.
 */
export async function* read_items(
  items: readonly unknown[],
  last_read: unknown,
  now: number,
  read: (item: unknown, until: string) => Promise<readonly OutsidePage[]>,
): AsyncGenerator<ReadPart> {
  const until = text_of(last_read, 'until');
  const cut = record_of(last_read, 'cut');
  const started = text_of(cut, 'started') || iso(now);
  const done = new Set(list_of(cut, 'done'));
  const failed = new Map(
    (list_of(last_read, 'failed') as readonly FailedItem[]).map((one) => [one.id, one]),
  );
  const state = () => (failed.size ? { failed: [...failed.values()] } : {});
  let pages: OutsidePage[] = [];
  const part = (): ReadPart => {
    const found = pages;
    pages = [];
    return { pages: found, last_read: { until, cut: { started, done: [...done] }, ...state() } };
  };
  const listed = new Set(items.map((item) => text_of(item, 'id')));
  const others = [...failed.values()].filter(({ id, item }) => item !== null && !listed.has(id));
  let in_a_row = 0;
  for (const item of [...items, ...others.map((one) => one.item)]) {
    const id = text_of(item, 'id');
    if (done.has(id)) continue;
    const before = failed.get(id);
    if (before) {
      const is_due =
        before.next_try === null ? before.mark !== mark_of(item) : before.next_try <= now;
      if (!is_due) {
        if (before.item !== null) failed.set(id, { ...before, item });
        continue;
      }
    }
    const missing_since = before?.until ?? until;
    try {
      pages.push(...(await read(item, missing_since)));
    } catch (error) {
      if (stops_the_reading(error)) {
        if (pages.length) yield part();
        throw error;
      }
      const tries = (before?.tries ?? 0) + 1;
      const wait = WAITS[tries - 1];
      failed.set(id, {
        ...{ id, tries, until: missing_since, mark: mark_of(item) },
        ...(wait === undefined ? { next_try: null, item: null } : { next_try: now + wait, item }),
      });
      console.warn(`The memory could not read the item ${id}, try ${tries}`, String(error));
      if (++in_a_row < FAILURES_IN_A_ROW) continue;
      yield part();
      throw error;
    }
    in_a_row = 0;
    failed.delete(id);
    done.add(id);
    if (pages.length >= PAGES_OF_A_PART) yield part();
  }
  yield { pages, last_read: { until: started, ...state() } };
}
