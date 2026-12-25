/** Text messages and calls of Quo, with one page for each conversation and day. */
import type { OutsidePage } from '../../memory/contracts.ts';
import { local_minute } from '../logic/times.ts';
import type { AskService, Reader } from './contracts.ts';
import { read_items } from './parts.ts';
import { list_of, page_part, record_of, text_of } from './records.ts';

const DAY = 24 * 60 * 60;
/** The first read goes back this far. */
const FIRST_DAYS = 90;

export const read_quo: Reader = async function* (ask, saved, now, time_zone) {
  const start = (until: string) => {
    const from = until || iso(now - FIRST_DAYS * DAY);
    // A page holds a whole day, so its first messages must come again. A day has up to 25 hours.
    const day = iso(Date.parse(from) / 1000 - DAY - DAY / 24);
    return { first_day: local_minute(from, time_zone).date, day };
  };
  const lines = await all(ask, 'list_phone_numbers', {});
  const own = new Map(
    lines.map((line) => [text_of(line, 'id'), text_of(line, 'name') || text_of(line, 'number')]),
  );
  const talks = await all(ask, 'list_conversations', {
    updatedAfter: start(text_of(saved, 'until')).day,
    maxResults: 100,
  });
  const names =
    talks.length || list_of(saved, 'failed').length
      ? await contact_names(ask)
      : new Map<string, string>();
  yield* read_items(talks, saved, now, async (talk, until) => {
    const { first_day, day } = start(until);
    const phoneNumberId = text_of(talk, 'phoneNumberId');
    const participants = list_of(talk, 'participants').filter(
      (number): number is string => typeof number === 'string',
    );
    if (!phoneNumberId || !participants.length) return [];
    const wanted = { phoneNumberId, participants, createdAfter: day, maxResults: 100 };
    const items = [
      ...(await all(ask, 'list_messages', wanted)),
      // Quo lists calls with one person only.
      ...(participants.length === 1 ? await all(ask, 'list_calls', wanted) : []),
    ].sort((a, b) => (text_of(a, 'createdAt') < text_of(b, 'createdAt') ? -1 : 1));
    const people = participants.map((number) => names.get(number) ?? number).join(', ');
    const line = own.get(phoneNumberId) || 'Quo';
    const moment = (item: unknown) => local_minute(text_of(item, 'createdAt'), time_zone);
    const by_day = Map.groupBy(items, (item) => moment(item).date);
    return [...by_day]
      .filter(([date]) => date >= first_day)
      .map(([date, found]): OutsidePage => ({
        slug: `quo/${page_part(text_of(talk, 'id'))}/${date}`,
        type: 'note',
        title: `Quo with ${people}, ${date}`,
        date,
        text: found.map((item) => said(item, moment(item).time, line, names)).join('\n'),
      }));
  });
};
function said(
  item: unknown,
  time: string,
  line: string,
  names: ReadonlyMap<string, string>,
): string {
  const from = text_of(item, 'from');
  const incoming = text_of(item, 'direction') === 'incoming';
  const text = text_of(item, 'text');
  if (text) return `${time} ${incoming ? (names.get(from) ?? from) : line}: ${text}`;
  const seconds = Number((item as { duration?: unknown }).duration) || 0;
  return `${time} ${incoming ? 'Call from them' : `Call from ${line}`}, ${Math.round(seconds / 60)} min, ${text_of(item, 'status') || 'ended'}`;
}
async function contact_names(ask: AskService): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const contact of await all(ask, 'list_contacts', { maxResults: 50 })) {
    const fields = record_of(contact, 'defaultFields');
    const name = [text_of(fields, 'firstName'), text_of(fields, 'lastName')]
      .filter(Boolean)
      .join(' ');
    if (!name) continue;
    for (const number of list_of(fields, 'phoneNumbers')) names.set(text_of(number, 'value'), name);
  }
  return names;
}
async function all(
  ask: AskService,
  tool: string,
  input: Record<string, unknown>,
): Promise<unknown[]> {
  const found: unknown[] = [];
  let pageToken = '';
  do {
    const answer = await ask.tool(tool, { ...input, ...(pageToken ? { pageToken } : {}) });
    found.push(...list_of(answer, 'data'));
    pageToken = text_of(answer, 'nextPageToken');
  } while (pageToken);
  return found;
}
const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();
