import { expect, test, vi } from 'vitest';
import { TestClock } from '../core/clock.ts';
import type { Database } from '../core/database/contracts.ts';
import { address_of } from '../shared/thing_address.ts';
import { crashed_copy, fixture } from '../tests/ticket_fixture.ts';
import { due, over, reminder_clock, type ReminderPart } from './index.ts';

const event = { kind: 'event', id: 'orchard' } as const;
const person = { kind: 'person', id: 'sam' } as const;
const notice = {
  title: 'Orchard visit',
  body: 'Starts soon',
  route: address_of(event),
  button: { label: 'Join', url: 'https://example.org/visit' },
};
const clock = () => new TestClock('2027-01-03T10:00:00Z');
function notices(db: Database) {
  return db
    .read((sql) =>
      sql.all<{ name: string; recipient_id: string; content: string }>(
        'SELECT name,recipient_id,content FROM notification_reminders ORDER BY name',
      ),
    )
    .map((row) => ({ ...row, content: JSON.parse(row.content) }));
}

test('a slow read cannot block another part or revive moved, ended or replaced entries', async () => {
  const db = fixture(),
    time = clock(),
    now = time.nowUnix();
  const slow = Promise.withResolvers<typeof notice>();
  const calendar: ReminderPart = {
    still_counts: vi.fn(() => slow.promise),
    went_out: vi.fn(() => null),
  };
  const call: ReminderPart = {
    still_counts: async () => ({
      title: 'Call',
      body: 'Friday',
      route: '#/calls',
      wait_until_shown: true,
    }),
    went_out: () => null,
  };
  const participant = reminder_clock(
    new Map([
      ['event', calendar],
      ['call', call],
    ]),
  );
  db.write((tx) => {
    for (const name of ['early', 'late', 'same']) due(tx, name, event, person, now);
    due(tx, 'phone', { kind: 'call', id: 'one' }, person, now - 3600);
  });
  participant.poll(db, time);
  participant.poll(db, time);
  await new Promise((resolve) => setImmediate(resolve));
  expect(calendar.still_counts).toHaveBeenCalledTimes(3);
  expect(notices(db)).toEqual([
    {
      name: 'phone',
      recipient_id: 'sam',
      content: expect.objectContaining({ wait_until_shown: true }),
    },
  ]);
  db.write((tx) => {
    due(tx, 'early', event, person, now + 60);
    over(tx, 'late');
    over(tx, 'same');
    due(tx, 'same', event, person, now);
    over(tx, 'phone');
  });
  slow.resolve(notice);
  await participant.settled();
  expect(calendar.went_out).not.toHaveBeenCalled();
  expect(notices(db)).toEqual([]);
  participant.poll(db, time);
  await participant.settled();
  expect(notices(db)).toEqual([{ name: 'same', recipient_id: 'sam', content: notice }]);
  time.set('2027-01-03T10:01:00Z');
  participant.poll(db, time);
  await participant.settled();
  expect(notices(db).map((n) => n.name)).toEqual(['early', 'same']);
});

test('a failed series write retries after restart and a skipped occurrence still advances', async () => {
  let db = fixture();
  const time = clock(),
    now = time.nowUnix();
  db.write((tx) => {
    due(tx, 'first', event, person, now);
    due(tx, 'late', event, person, now + 600);
  });
  const seen: string[] = [];
  let fail = true;
  const calendar: ReminderPart = {
    async still_counts(entry) {
      seen.push(entry.name);
      return entry.name === 'late' ? null : notice;
    },
    went_out(_tx, entry) {
      if (fail) throw new Error('series write failed');
      if (entry.name === 'first') return { name: 'late', at: now + 60 };
      if (entry.name === 'late') return { name: 'last', at: now + 180 };
      return { name: entry.name, at: now + 240 };
    },
  };
  async function restart() {
    db = crashed_copy(db);
    const participant = reminder_clock(new Map([['event', calendar]]));
    participant.poll(db, time);
    await participant.settled();
  }
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await restart();
    expect(log).toHaveBeenCalledOnce();
  } finally {
    log.mockRestore();
  }
  expect(notices(db)).toEqual([]);
  fail = false;
  await restart();
  expect(notices(db).map((n) => n.name)).toEqual(['first']);
  expect(db.read((sql) => sql.all('SELECT name, at FROM due_entries'))).toEqual([
    { name: 'late', at: now + 60 },
  ]);
  await restart();
  time.set('2027-01-03T10:02:00Z');
  await restart();
  time.set('2027-01-03T10:03:00Z');
  await restart();
  await restart();
  expect(seen).toEqual(['first', 'first', 'late', 'last']);
  expect(notices(db).map((n) => n.name)).toEqual(['first', 'last']);
});
