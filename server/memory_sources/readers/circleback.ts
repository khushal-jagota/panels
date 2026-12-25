/** The meetings of Circleback, with one page for each: its notes, its action items and who said what. */
import { is_record } from '../../core/records.ts';
import type { OutsidePage } from '../../memory/contracts.ts';
import type { Reader } from './contracts.ts';
import { list_of, page_part, record_of, text_of } from './records.ts';

const DAY = 24 * 60 * 60;
/** The first read goes back this far. */
const FIRST_DAYS = 90;
/** Circleback finds meetings by their start only, and their notes come and change later. */
const AGAIN_DAYS = 2;

export const read_circleback: Reader = async (ask, saved, now) => {
  const until = text_of(saved, 'until');
  const from = until
    ? Date.parse(until) - AGAIN_DAYS * DAY * 1000
    : (now - FIRST_DAYS * DAY) * 1000;
  const pages: OutsidePage[] = [];
  let cursor = '';
  do {
    const answer = await ask.tool('list_meetings', {
      ...{ ownership: 'All', createdAtGte: new Date(from).toISOString() },
      ...(cursor ? { cursor } : {}),
    });
    for (const meeting of list_of(answer, 'meetings')) {
      if (text_of(meeting, 'status') !== 'READY') continue;
      const meetingId = text_of(meeting, 'id');
      const said = list_of(await ask.tool('get_transcript', { meetingId }), 'transcript');
      pages.push(page(meeting, said));
    }
    cursor = text_of(answer, 'nextCursor');
  } while (cursor);
  return { pages, last_read: { until: new Date(now * 1000).toISOString() } };
};
function page(meeting: unknown, transcript: readonly unknown[]): OutsidePage {
  const id = text_of(meeting, 'id');
  const date = text_of(meeting, 'createdAt').slice(0, 10);
  const people = list_of(meeting, 'attendees').map((who) => {
    const [name, email] = [text_of(who, 'name'), text_of(who, 'email')];
    return name && email ? `${name} (${email})` : name || email;
  });
  const to_do = list_of(meeting, 'actionItems').map((item) => {
    const who = text_of(record_of(item, 'assignee'), 'name');
    const done = text_of(item, 'status') === 'DONE' ? 'x' : ' ';
    return `- [${done}] ${who ? `${who}: ` : ''}${text_of(item, 'title')}`;
  });
  const said = transcript.map(
    (turn) =>
      `**${text_of(turn, 'speaker') || 'Unknown'}** (${clock(turn)}): ${text_of(turn, 'text')}`,
  );
  // GBrain takes facts from the start of a page, so the long part comes last.
  const parts: Array<[string, string]> = [
    ['Attendees', people.filter(Boolean).join(', ')],
    ['Notes', text_of(meeting, 'notes')],
    ['Action items', to_do.join('\n')],
    ['Transcript', said.join('\n\n')],
  ];
  return {
    slug: `circleback/${date}-${page_part(id)}`,
    type: 'meeting',
    title: text_of(meeting, 'name') || `Meeting, ${date}`,
    date,
    text: parts
      .filter(([, text]) => text)
      .map(([title, text]) => `## ${title}\n\n${text}`)
      .concat(`https://circleback.ai/meetings/${id}`)
      .join('\n\n'),
  };
}
function clock(turn: unknown): string {
  const seconds = Math.floor(is_record(turn) ? Number(turn.timestamp) || 0 : 0);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
