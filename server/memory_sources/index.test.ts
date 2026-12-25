import { afterEach, expect, test, vi } from 'vitest';
import type { ActionAnswer, ActionRequest, BuiltInScript } from '../connections/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { OutsidePage, OutsideSource } from '../memory/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { setup } from '../tests/conversation_core_fixture.ts';
import type { MemorySourcesRuntime } from './index.ts';
import { MemorySources } from './index.ts';

afterEach(() => void vi.useRealTimers());
// The accounts and the services here are invented. Connections has its own tests for the approval.
const START = Date.parse('2026-12-24T12:00:00Z') / 1000;
type Answers = (tool: string | null, input: Record<string, unknown>) => unknown;
function home(answers: Answers) {
  const { database } = setup();
  const accounts = new Map<string, Record<string, unknown>>();
  const approved = new Set<string>();
  const connect = (account_id: string, service: string, name: string, auth_type = 'oauth2') => {
    accounts.set(account_id, {
      ...{ account_id, service, service_name: service, name, auth_type, state: 'active' },
    });
    database.write((tx) =>
      tx.run(
        `INSERT OR IGNORE INTO connection_accounts(account_id,service,service_name,connector_service,auth_type,permission,state,created_at,updated_at)
        VALUES(?,?,?,?,?,'changes','active',1,1)`,
        [account_id, service, service, service, auth_type],
      ),
    );
  };
  const connections = {
    accounts: {
      list: () => [...accounts.values()],
      show: (id: string) => accounts.get(id)!,
      person: (id: string) => String(accounts.get(id)!.name),
    },
    permissions: {
      built_in_is_approved: (_: ReadSql, id: string) => approved.has(id),
      approve_built_in: (_: TransactionSql, id: string, __: BuiltInScript, covers: string) => {
        expect(covers).toBe('reading');
        approved.add(id);
      },
      take_back_built_in: (_: TransactionSql, id: string) => approved.delete(id),
    },
    run: async (_: BuiltInScript, { account, tool, input }: ActionRequest) => {
      if (!approved.has(account)) throw new PlannerError('agent_forbidden', 'not approved');
      const result = answers(tool, input);
      return (tool ? { state: 'done', result } : result) as ActionAnswer;
    },
  } as unknown as MemorySourcesRuntime['connections'];
  let now = START;
  const sources = new MemorySources({ database, connections, now: () => now });
  /** The timer of the reading fires once after this time. */
  const wait = async (minutes: number) => {
    now += minutes * 60;
    vi.advanceTimersByTime(60_000);
    await sources.settled();
  };
  return { sources, connect, approved, wait };
}

// Risk: the memory reads a channel that the person did not choose, or the channels of the person
// who was signed in before.
test('a person chooses accounts, channels and links, and a new person starts again', async () => {
  const channel = (channelId: string, isMember = true) => ({
    ...{ channelId, isMember, name: channelId.toLowerCase(), isPrivate: channelId === 'C2' },
  });
  const { sources, connect, approved } = home((_, { cursor }) =>
    cursor
      ? { conversations: [channel('C2')] }
      : { conversations: [channel('C1'), channel('C3', false)], nextCursor: 'more' },
  );
  connect('person', 'slack', 'Northwind');
  connect('bot', 'slackbot', 'Northwind');
  connect('key', 'slack', 'Northwind', 'api_key');
  connect('notes', 'notion', 'Northwind');
  const row = (id: string) => sources.view().accounts.find(({ account_id }) => account_id === id);
  expect(row('notes')).toBeUndefined();
  expect(row('key')).toMatchObject({ learns: false, needs_sign_in: true });
  for (const account_id of ['notes', 'key'])
    await expect(sources.change({ account_id, learns: true })).rejects.toThrow('cannot');

  for (const account_id of ['person', 'bot']) await sources.change({ account_id, learns: true });
  expect(row('person')).toMatchObject({ learns: true, needs_sign_in: false, channels: 0 });
  expect(row('bot')).toMatchObject({ learns: true, channels: 2 });
  await sources.change({ account_id: 'person', channels: ['C2'] });
  expect(await sources.channels('person')).toEqual([
    { channel_id: 'C1', name: 'c1', private: false, chosen: false },
    { channel_id: 'C2', name: 'c2', private: true, chosen: true },
  ]);
  await sources.change({ account_id: 'person', learns: false });
  await sources.change({ account_id: 'person', learns: true });
  expect(row('person')).toMatchObject({ channels: 1 });
  // Connections forgets the approval when another person signs in.
  approved.delete('person');
  connect('person', 'slack', 'Another company');
  await sources.change({ account_id: 'person', learns: true });
  expect(row('person')).toMatchObject({ learns: true, channels: 0 });

  for (const add_link of ['northwind.example/blog', 'https://www.youtube.com/@northwind'])
    await sources.change({ add_link });
  await sources.change({ add_link: 'https://northwind.example/blog#top' });
  const { links } = sources.view();
  expect(links.map(({ url, kind }) => [url, kind])).toEqual([
    ['https://northwind.example/blog', 'feed'],
    ['https://www.youtube.com/@northwind', 'youtube_channel'],
  ]);
  for (const add_link of ['file:///etc/passwd', 'words', 'https://youtube.com/watch?v=1'])
    await expect(sources.change({ add_link })).rejects.toThrow('Enter');
  await sources.change({ remove_link: links[0]!.link_id });
  expect(sources.view().links).toHaveLength(1);
});

// Risk: a post or a message is lost when a page was not saved, or comes again and again, or the
// memory asks a service that said "slow down" or that the person turned off.
test('X and Quo are read on their times, and again when a page was not saved', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const asked: Array<Record<string, unknown>> = [];
  let refused = false;
  let asked_who = 0;
  const x = (endpoint: unknown, query: Record<string, string>) => {
    asked.push(query);
    if (refused)
      return { state: 'failed', message: 'slow', status: 429, headers: { 'retry-after': '7200' } };
    const post = { id: '7', author_id: '1', created_at: '2026-12-24T09:00:00Z', text: 'We open.' };
    const own = endpoint === '/users/1/tweets' && !query.since_id;
    const data = own ? { data: [post] } : {};
    return {
      state: 'done',
      result: { status: 200, data: { ...data, meta: own ? { newest_id: '7' } : {} } },
    };
  };
  const quo: Record<string, unknown> = {
    list_phone_numbers: { data: [{ id: 'P1', name: 'Office' }] },
    list_conversations: { data: [{ id: 'T1', phoneNumberId: 'P1', participants: ['+15550100'] }] },
    list_contacts: {
      data: [{ defaultFields: { firstName: 'Tomas', phoneNumbers: [{ value: '+15550100' }] } }],
    },
    list_messages: {
      data: [
        { createdAt: '2026-12-24T10:05:00Z', direction: 'outgoing', text: 'Yes, 2,440.' },
        {
          ...{ createdAt: '2026-12-24T10:00:00Z', direction: 'incoming', from: '+15550100' },
          text: 'Is the height final?',
        },
      ],
    },
    list_calls: {
      data: [{ createdAt: '2026-12-24T11:00:00Z', direction: 'incoming', duration: 180 }],
    },
  };
  const { sources, connect, wait } = home((tool, input) => {
    if (tool === 'user_lookup_me') {
      asked_who += 1;
      return { user: { id: '1', name: 'Mira', username: 'mira' } };
    }
    if (tool === null) return x(input.endpoint, input.query as Record<string, string>);
    asked.push(input);
    return quo[tool];
  });
  connect('x', 'twitter', 'Mira');
  connect('quo', 'quo', 'Northwind', 'api_key');
  const pages: OutsidePage[] = [];
  let memory: 'off' | 'full' | 'on' = 'off';
  const read = async ({ from }: OutsideSource) => {
    if (memory === 'full') throw new Error('the disk is full');
    if ('pages' in from) pages.push(...from.pages);
  };
  sources.start(() => (memory === 'off' ? null : { time_zone: 'UTC', read }));
  await sources.change({ account_id: 'x', learns: true });
  await wait(1);
  expect(asked).toEqual([]);
  memory = 'full';
  await wait(1);
  expect(asked).toHaveLength(2);
  memory = 'on';
  await wait(29);
  expect(pages).toEqual([]);
  await wait(1);
  expect(pages.splice(0)).toEqual([
    {
      ...{ slug: 'x/7', type: 'tweet', title: 'Post by @mira on X, 2026-12-24' },
      date: '2026-12-24',
      text: 'Mira (@mira), 2026-12-24T09:00:00Z\n\nWe open.\n\nhttps://x.com/i/status/7',
    },
  ]);
  refused = true;
  await wait(30);
  expect(asked.at(-1)).toMatchObject({ since_id: '7' });
  asked.length = 0;
  await wait(60);
  expect(asked).toEqual([]);
  await wait(60);
  expect(asked).not.toEqual([]);
  // X charges for this answer. The second one is from the page that was not saved.
  expect(asked_who).toBe(2);

  await sources.change({ account_id: 'x', learns: false });
  await sources.change({ account_id: 'quo', learns: true });
  await wait(1);
  expect(pages).toEqual([
    {
      ...{ slug: 'quo/T1/2026-12-24', type: 'note', title: 'Quo with Tomas, 2026-12-24' },
      date: '2026-12-24',
      text: '10:00 Tomas: Is the height final?\n10:05 Office: Yes, 2,440.\n11:00 Call from them, 3 min, ended',
    },
  ]);
  // The page holds the whole day, so the next read starts at the beginning of that day.
  asked.length = 0;
  await wait(300);
  expect(asked).toContainEqual(
    expect.objectContaining({ createdAfter: '2026-12-24T00:00:00.000Z' }),
  );
  expect(asked).not.toContainEqual(expect.objectContaining({ max_results: '100' }));
  await sources.close();
});
