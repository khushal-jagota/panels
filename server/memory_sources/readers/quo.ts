/** Text messages and calls of Quo, with one page for each conversation and day. */
import type { OutsidePage } from '../../memory/contracts.ts';
import type { AskService, Reader } from './contracts.ts';
import { list_of, page_part, record_of, text_of } from './records.ts';

const DAY = 24 * 60 * 60;
/** The first read goes back this far. */
const FIRST_DAYS = 90;

export const read_quo: Reader = async (ask, saved, now) => {
  const from = text_of(saved, 'until') || iso(now - FIRST_DAYS * DAY);
  // A page holds a whole day, so its first messages must come again.
  const day = `${from.slice(0, 10)}T00:00:00.000Z`;
  const lines = await all(ask, 'list_phone_numbers', {});
  const own = new Map(
    lines.map((line) => [text_of(line, 'id'), text_of(line, 'name') || text_of(line, 'number')]),
  );
  const talks = await all(ask, 'list_conversations', { updatedAfter: day, maxResults: 100 });
  const names = talks.length ? await contact_names(ask) : new Map<string, string>();
  const pages: OutsidePage[] = [];
  for (const talk of talks) {
    const phoneNumberId = text_of(talk, 'phoneNumberId');
    const participants = list_of(talk, 'participants').filter(
      (number): number is string => typeof number === 'string',
    );
    if (!phoneNumberId || !participants.length) continue;
    const wanted = { phoneNumberId, participants, createdAfter: day, maxResults: 100 };
    const items = [
      ...(await all(ask, 'list_messages', wanted)),
      // Quo lists calls with one person only.
      ...(participants.length === 1 ? await all(ask, 'list_calls', wanted) : []),
    ].sort((a, b) => (text_of(a, 'createdAt') < text_of(b, 'createdAt') ? -1 : 1));
    const people = participants.map((number) => names.get(number) ?? number).join(', ');
    const line = own.get(phoneNumberId) || 'Quo';
    const by_day = Map.groupBy(items, (item) => text_of(item, 'createdAt').slice(0, 10));
    for (const [date, found] of by_day)
      pages.push({
        slug: `quo/${page_part(text_of(talk, 'id'))}/${date}`,
        type: 'note',
        title: `Quo with ${people}, ${date}`,
        date,
        text: found.map((item) => said(item, line, names)).join('\n'),
      });
  }
  return { pages, last_read: { until: iso(now) } };
};
function said(item: unknown, line: string, names: ReadonlyMap<string, string>): string {
  const from = text_of(item, 'from');
  const incoming = text_of(item, 'direction') === 'incoming';
  const time = text_of(item, 'createdAt').slice(11, 16);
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
