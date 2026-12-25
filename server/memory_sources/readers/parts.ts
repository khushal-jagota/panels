import type { OutsidePage } from '../../memory/contracts.ts';
import type { ReadPart } from './contracts.ts';
import { list_of, record_of, text_of } from './records.ts';

const PAGES_OF_A_PART = 50;
const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();

/**
 * Reads each item once, also when a refusal cuts the reading: `last_read` then holds what is
 * done. `until` is the time from which the next whole reading starts.
 */
export async function* read_items(
  items: readonly unknown[],
  last_read: unknown,
  now: number,
  read: (item: unknown) => Promise<readonly OutsidePage[]>,
): AsyncGenerator<ReadPart> {
  const until = text_of(last_read, 'until');
  const cut = record_of(last_read, 'cut');
  const started = text_of(cut, 'started') || iso(now);
  const done = new Set(list_of(cut, 'done'));
  let pages: OutsidePage[] = [];
  const part = (): ReadPart => {
    const found = pages;
    pages = [];
    return { pages: found, last_read: { until, cut: { started, done: [...done] } } };
  };
  for (const item of items) {
    const id = text_of(item, 'id');
    if (done.has(id)) continue;
    try {
      pages.push(...(await read(item)));
    } catch (error) {
      if (pages.length) yield part();
      throw error;
    }
    done.add(id);
    if (pages.length >= PAGES_OF_A_PART) yield part();
  }
  yield { pages, last_read: { until: started } };
}
