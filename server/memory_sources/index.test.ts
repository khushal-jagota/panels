import { OWNER, CHIEF } from '../core/contracts.ts';
import Fastify from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { create_memory_source_routes } from './routes.ts';
import { afterEach, expect, test, vi } from 'vitest';
import { create_connections } from '../connections/compose.ts';
import type { Connector } from '../connections/connector/process.ts';
import type { ConnectionAccount } from '../shared/connections.ts';
import { ConversationHttpWriteScope } from '../conversation/http/writes.ts';
import { loadConfig } from '../core/config.ts';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import type { OutsidePage, OutsideSource } from '../memory/contracts.ts';
import { saved_keys_at } from '../testing/saved_keys.ts';
import { setup } from '../tests/conversation_core_fixture.ts';
import { source_id } from './logic/gbrain_sources.ts';
import { MemorySources } from './index.ts';
import { AgentAnswerRefused } from '../drivers/core/question.ts';
import { failed_items, read_service, ServiceRefused } from './readers/index.ts';
import type { AskService } from './readers/index.ts';

afterEach(() => void vi.useRealTimers());
// The services here are invented. The accounts and their approvals are the ones of Connections.
const START = Date.parse('2026-12-24T12:00:00Z') / 1000;
type Answers = (tool: string | null, input: Record<string, unknown>) => unknown;
const TOOLS = [
  ...['list_calls', 'list_contacts', 'list_conversations', 'list_messages'],
  ...['list_phone_numbers', 'user_lookup_me', 'list_meetings'],
].map((name) => ({ name, description: name, operationType: 'read', inputSchema: {} }));
/** Answers as the connector does. */
function invented_connector(answers: Answers) {
  const logins: Array<Record<string, unknown>> = [];
  const said = (status: number, body: object, refusal: object | null = null) =>
    ({ status, body: JSON.stringify(body), refusal, unanswered: false }) as Awaited<
      ReturnType<Connector['call']>
    >;
  const call: Connector['call'] = async (_, { method, path, body }) => {
    const sent = body === null ? {} : JSON.parse(body);
    const service = path.split('/')[3]!;
    const data = (value: unknown) => said(200, { success: true, data: value });
    if (path.startsWith('/api/providers/')) return said(200, { actions: TOOLS });
    if (path.endsWith('/connect/api-key')) {
      const { person, authType } = sent.extra;
      const id = `login-${logins.length}`;
      const login = { id, service, authType, alias: id, status: 'active' };
      logins.push({ ...login, displayName: person, providerAccountId: person ?? 'unknown' });
      return data(logins.at(-1));
    }
    if (path === '/v1/connections') return data(logins);
    if (path.startsWith('/v1/connections/by-id/'))
      return data(logins.find(({ id }) => path.endsWith(`/${String(id)}`)));
    if (method === 'DELETE') return said(200, {});
    if (method !== 'POST') throw new Error(`unexpected ${method} ${path}`);
    // X says how long it wants to rest, and Quo does not.
    const is_direct = path.startsWith('/v1/proxy/');
    const tool = is_direct ? null : path.split('.').at(-1)!;
    const answer = await answers(tool, is_direct ? sent : sent.input);
    return answer instanceof ServiceRefused
      ? said(
          429,
          { success: false, errorCode: 'rate_limited', message: answer.message },
          { status: 429, retry_after: is_direct ? '7200' : null },
        )
      : data(answer);
  };
  return { call, rest: async () => {}, stop: async () => {} };
}
function home(answers: Answers) {
  const { core, database, database_path } = setup();
  const db_path = `${database_path}.home/db.sqlite`;
  let now = START;
  const connections = create_connections(
    {
      ...{ database, core, now: () => now },
      config: Object.assign(loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' }), { db_path }),
      writes: new ConversationHttpWriteScope(),
      child_processes: new ChildProcesses(),
      saved_keys: saved_keys_at(database, db_path),
    },
    {},
    () => invented_connector(answers),
  );
  /** Without a person, the service does not say whose account it is. */
  const connect = async (
    service: string,
    person: string | null,
    { authType = 'oauth2', again }: { authType?: string; again?: ConnectionAccount } = {},
  ) =>
    await connections.accounts.connect_with_fields({
      ...{ service, account_id: again?.account_id ?? null, mcp_address: null },
      ...{ auth_type: 'api_key', fields: { apiKey: 'invented', person, authType } as never },
    });
  const sources = new MemorySources({ database, connections, now: () => now });
  /** The timer of the reading fires once after this time. */
  const wait = async (minutes: number) => {
    now += minutes * 60;
    vi.advanceTimersByTime(60_000);
    await sources.settled();
  };
  return { sources, connect, wait };
}

// Risk: the memory reads a channel that the person did not choose, or the channels of the person
// who was signed in before.
test('a person chooses accounts, channels, calendars and links, and a new person starts again', async () => {
  const channel = (channelId: string, isMember = true) => ({
    ...{ channelId, isMember, name: channelId.toLowerCase(), isPrivate: channelId === 'C2' },
  });
  let signs_in = async () => {};
  const { sources, connect, wait } = home(async (tool, { cursor }) => {
    if (tool === 'list_phone_numbers') return { data: [{ id: 'P1', name: 'Office' }] };
    if (tool === 'list_messages') {
      await signs_in();
      return { data: [{ createdAt: '2026-12-24T10:00:00Z', direction: 'outgoing', text: 'Hi' }] };
    }
    await signs_in();
    return cursor
      ? { conversations: [channel('C2')] }
      : {
          conversations: [channel('C1'), channel('C3', false)],
          nextCursor: 'more',
          data: [{ id: 'T1', phoneNumberId: 'P1', participants: ['+15550100'] }],
        };
  });
  const person = await connect('slack', 'Northwind');
  const bot = await connect('slackbot', 'Northwind');
  const key = await connect('slack', 'Contoso', { authType: 'api_key' });
  const notes = await connect('notion', 'Northwind');
  const row = (of: ConnectionAccount) =>
    sources.view().accounts.find(({ account_id }) => account_id === of.account_id);
  expect(row(notes)).toBeUndefined();
  expect(row(key)).toMatchObject({ learns: false, needs_sign_in: true });
  for (const { account_id } of [notes, key])
    await expect(sources.change({ account_id, learns: true })).rejects.toThrow('cannot');

  for (const { account_id } of [person, bot]) await sources.change({ account_id, learns: true });
  expect(row(person)).toMatchObject({ learns: true, needs_sign_in: false, channels: 0 });
  expect(row(bot)).toMatchObject({ learns: true, channels: 2 });
  await sources.change({ account_id: person.account_id, channels: ['C2'] });
  expect(await sources.channels(person.account_id)).toEqual([
    { channel_id: 'C1', name: 'c1', private: false, chosen: false },
    { channel_id: 'C2', name: 'c2', private: true, chosen: true },
  ]);
  await sources.change({ account_id: person.account_id, learns: false });
  await sources.change({ account_id: person.account_id, learns: true });
  expect(row(person)).toMatchObject({ channels: 1 });
  // Connections forgets the approval when another person signs in.
  const other = await connect('slack', null, { again: person });
  expect(other.account_id).toBe(person.account_id);
  expect(row(person)).toMatchObject({ learns: false });
  await sources.change({ account_id: person.account_id, learns: true });
  expect(row(person)).toMatchObject({ learns: true, channels: 0 });
  // Another person signs in to the bot while its channels come.
  signs_in = async () => {
    signs_in = async () => {};
    await connect('slackbot', null, { again: bot });
  };
  await connect('slackbot', null, { again: bot });
  await sources.change({ account_id: bot.account_id, learns: true });
  expect(row(bot)).toMatchObject({ learns: false, channels: 0 });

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
  for (const { link_id } of links) await sources.change({ remove_link: link_id });
  expect(sources.view().links).toEqual([]);

  // Quo does not say who this is. Another person signs in while a reading waits for an answer.
  for (const { account_id } of [person, bot]) await sources.change({ account_id, learns: false });
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const first = await connect('quo', null, { authType: 'api_key' });
  const { account_id } = first;
  const saved: string[] = [];
  const read = async ({ id, from }: OutsideSource) => {
    if ('pages' in from) saved.push(...from.pages.map(() => id));
  };
  sources.start(() => ({ time_zone: 'UTC', read, read_mac: async () => {} }));
  await sources.change({ account_id, learns: true });
  await wait(1);
  expect(saved).toHaveLength(1);
  // The switch alone changes no person.
  for (const learns of [false, true]) await sources.change({ account_id, learns });
  signs_in = async () => {
    signs_in = async () => {};
    await connect('quo', null, { authType: 'api_key', again: first });
    await sources.change({ account_id, learns: true });
  };
  await wait(300);
  expect(new Set(saved).size).toBe(1);
  const before = saved.length;
  await wait(300);
  expect(saved.length).toBeGreaterThan(before);
  expect(new Set(saved.slice(before)).size).toBe(1);
  expect(saved.at(-1)).not.toBe(saved[0]);
  await sources.close();
  await check_calendars();
});

async function check_calendars() {
  const person = 'mira@northwind.example';
  const holiday = 'en.uk#holiday@group.v.calendar.google.com';
  const shared = { id: 'team@northwind.example', summary: 'Team' };
  const items = [{ id: holiday, summary: 'Holidays' }];
  let still_learns: OutsideSource['still_learns'];
  const { sources, connect, wait } = home((tool, { endpoint, query }) => {
    if (tool === 'list_meetings') return { meetings: [] };
    if (endpoint !== '/users/me/calendarList') throw new Error('Unexpected request');
    const page = (query as Record<string, string>).pageToken
      ? { items }
      : {
          items: [
            { id: person, primary: true, summary: 'Home' },
            { id: 'busy', accessRole: 'freeBusyReader' },
          ],
          nextPageToken: 'more',
        };
    return { status: 200, data: page };
  });
  const account = await connect('googlecalendar', person);
  const { account_id } = account;
  await sources.change({ account_id, learns: true });
  let failure: number | null = null;
  let denied = true;
  const archived = new Set<string>();
  const read: string[][] = [];
  sources.start(() => ({
    archive: {
      hidden: (id) => archived.has(id),
      list: async () =>
        [...new Set(['default', ...read.map((row) => row[0]!)])].map((id) => ({
          id,
          archived: archived.has(id),
        })),
      change: async (id, hide) => {
        if (hide) archived.add(id);
        else archived.delete(id);
      },
    },
    read_mac: async () => {},
    time_zone: 'UTC',
    read: async ({ id, from, still_learns: asks }) => {
      still_learns = asks;
      if ('options' in from) {
        read.push([id, ...from.options]);
        if (from.summary_id && denied) return 'access_denied' as const;
        if (failure && from.options.includes(holiday)) throw new ServiceRefused('refused', failure);
      }
    },
  }));
  await wait(1);
  expect(read).toHaveLength(2);
  expect(read[0]![0]).toBe(source_id('googlecalendar', person));
  expect(read[0]).not.toContain('--calendar-id');
  expect(read[1]!.slice(-2)).toEqual(['--calendar-id', holiday]);
  expect(read[1]![0]).not.toBe(read[0]![0]);
  items.push(shared);
  await wait(5);
  expect(read[4]!.slice(-2)).toEqual(['--calendar-id', shared.id]);
  const app = Fastify();
  let principal = CHIEF;
  app.register(create_memory_source_routes(sources), {
    identity: () => ({
      principal,
      conversationId: null,
      who: { kind: 'not_known' },
      for_whom: null,
    }),
  } as Pick<AreaServices, 'identity'> as AreaServices);
  const url = '/memory/sources';
  const list = () => app.inject({ method: 'GET', url: `${url}/${account_id}/calendars` });
  const pick = (calendars: string[] | 'all') =>
    app.inject({ method: 'PATCH', url, payload: { account_id, calendars } });
  const archive = (action: string) =>
    app.inject({ method: 'POST', url: `${url}/${account_id}/archive`, payload: { action } });
  expect((await archive('archive')).body).toContain('Only the User');
  expect((await list()).body).toContain('Only the User');
  expect((await pick([holiday])).body).toContain('Only the User');
  for (const choice of [{ learns: true }, { learns_contacts: true }]) {
    const payload = { account_id, ...choice };
    expect((await app.inject({ method: 'PATCH', url, payload })).body).toContain('Only the User');
  }
  principal = OWNER;
  expect((await list()).json().calendars).toHaveLength(3);
  expect((await pick([holiday])).json().accounts[0].calendars).toBe(1);
  await expect(sources.change({ account_id, calendars: ['missing'] })).rejects.toThrow('changed');
  expect(
    (await sources.calendars(account_id)).calendars.filter((c) => c.chosen).map((c) => c.name),
  ).toEqual(['Holidays']);
  await wait(5);
  expect(read.slice(5)).toEqual([read[1]]);
  expect((await pick('all')).json().accounts[0].calendars).toBe('all');
  await wait(5);
  expect(read.slice(6)).toEqual(read.slice(2, 5));
  failure = 404;
  await wait(5);
  expect(sources.view().accounts[0]!.unreadable).toBe(true);
  await wait(5);
  expect(read.slice(12)).toEqual([read[0], read[4]]);
  failure = null;
  await wait(5);
  expect(read.slice(14)).toEqual(read.slice(2, 5));
  expect(sources.view().accounts[0]!.unreadable).toBe(false);
  failure = 401;
  await wait(5);
  await wait(5);
  expect(read.slice(17)).toEqual([read[0], read[1]]);
  await sources.change({ account_id, learns: false });
  await wait(5);
  expect(read).toHaveLength(19);
  await sources.change({ account_id, learns: true });
  await pick([holiday]);
  expect((await archive('archive')).json()).toEqual({ active: 0, archived: 3 });
  expect(archived.has('default')).toBe(false);
  expect(sources.view().accounts[0]!.learns).toBe(false);
  await expect(sources.change({ account_id, learns: true })).rejects.toThrow('Restore');
  expect((await archive('restore')).json()).toEqual({ active: 3, archived: 0 });
  const recorder = await connect('fireflies', 'Quartz');
  await sources.change({ account_id: recorder.account_id, learns: true });
  const previous = source_id('fireflies', 'Quartz');
  read.push([previous]);
  await wait(1);
  const full = read.at(-1)!;
  expect(full[0]).not.toBe(previous);
  expect(full.slice(full.indexOf('--transcript'), full.indexOf('--transcript') + 2)).toEqual([
    '--transcript',
    'full',
  ]);
  const shown = () => sources.view().accounts.find((a) => a.account_id === recorder.account_id);
  expect(shown()?.summary_fallback).toBe('access_denied');
  denied = false;
  await wait(60);
  expect(shown()?.summary_fallback).toBeUndefined();
  expect(still_learns!()).toBe(true);
  expect(await sources.archive(recorder.account_id, 'archive')).toEqual({ active: 0, archived: 2 });
  expect(still_learns!()).toBe(false);
  // Without a new meeting, an earlier one can still wait to be filed.
  still_learns = undefined;
  const { account_id: notes } = await connect('circleback', 'Quartz');
  await sources.change({ account_id: notes, learns: true });
  await wait(1);
  expect(still_learns!()).toBe(true);
  await sources.change({ account_id: notes, learns: false });
  expect(still_learns!()).toBe(false);
  expect(archived.has(previous)).toBe(true);
  expect(sources.view().accounts[0]!.learns).toBe(false);
  await app.close();
  await sources.close();
}

// Risk: a post or a message is lost when a page was not saved, or comes again and again, or the
// memory asks a service that said "slow down" or that the person turned off.
test('X and Quo are read on their times, and again when a page was not saved', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const asked: Array<Record<string, unknown>> = [];
  let refused = false;
  let asked_who = 0;
  let messages_left = Infinity;
  const x = (endpoint: unknown, query: Record<string, string>) => {
    asked.push(query);
    if (refused) return new ServiceRefused('slow down', 429);
    const post = { id: '7', author_id: '1', created_at: '2026-12-24T09:00:00Z', text: 'We open.' };
    const own = endpoint === '/users/1/tweets' && !query.since_id;
    const data = own ? { data: [post] } : {};
    return { status: 200, data: { ...data, meta: own ? { newest_id: '7' } : {} } };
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
    if (tool === 'list_messages' && messages_left-- <= 0)
      return new ServiceRefused('slow down', 429);
    return quo[tool];
  });
  const { account_id: x_id } = await connect('twitter', 'Mira');
  const { account_id: quo_id } = await connect('quo', 'Northwind', { authType: 'api_key' });
  const pages: OutsidePage[] = [];
  let memory: 'off' | 'full' | 'used up' | 'on' = 'off';
  const read = async ({ from }: OutsideSource) => {
    if (memory === 'full') throw new Error('the disk is full');
    if (memory === 'used up') throw new AgentAnswerRefused('usage_limit', 'limit');
    if ('pages' in from) pages.push(...from.pages);
  };
  sources.start(() =>
    memory === 'off' ? null : { time_zone: 'UTC', read, read_mac: async () => {} },
  );
  await sources.change({ account_id: x_id, learns: true });
  await wait(1);
  expect(asked).toEqual([]);
  memory = 'full';
  await wait(1);
  // X charges for each post, so it is not asked again for a page that was not saved.
  const unreadable = () => sources.view().accounts.map((account) => account.unreadable);
  expect(asked).toHaveLength(1);
  expect(unreadable()).toEqual([true, false]);
  await wait(59);
  await wait(1);
  expect(asked).toHaveLength(1);
  // The wait gets longer after each failure.
  memory = 'on';
  await wait(119);
  expect(pages).toEqual([]);
  await wait(1);
  expect(unreadable()).toEqual([false, false]);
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
  // X charges for this answer.
  expect(asked_who).toBe(1);

  await sources.change({ account_id: x_id, learns: false });
  await sources.change({ account_id: quo_id, learns: true });
  await wait(1);
  expect(pages).toEqual([
    {
      ...{ slug: 'quo/T1/2026-12-24', type: 'note', title: 'Quo with Tomas, 2026-12-24' },
      date: '2026-12-24',
      text: '10:00 Tomas: Is the height final?\n10:05 Office: Yes, 2,440.\n11:00 Call from them, 3 min, ended',
    },
  ]);
  // The page holds the whole day, so the next read goes 25 hours back.
  asked.length = 0;
  await wait(300);
  expect(asked).toContainEqual(
    expect.objectContaining({ createdAfter: '2026-12-23T16:33:00.000Z' }),
  );
  expect(asked).not.toContainEqual(expect.objectContaining({ max_results: '100' }));

  // Each reading is cut after one talk. It gets on, so the wait does not grow.
  quo.list_conversations = {
    data: ['T2', 'T3', 'T4'].map((id) => ({
      ...{ id, phoneNumberId: 'P1', participants: ['+15550100'] },
    })),
  };
  pages.length = 0;
  for (const minutes of [30, 60, 60]) {
    messages_left = 1;
    await wait(minutes);
  }
  expect(pages.map(({ slug }) => slug)).toEqual(
    ['T2', 'T3', 'T4'].map((id) => `quo/${id}/2026-12-24`),
  );

  // A used-up account is no fault of the place. It is read at once when there is room.
  pages.length = 0;
  messages_left = Infinity;
  memory = 'used up';
  await wait(60);
  expect(unreadable()).toEqual([false, false]);
  memory = 'on';
  sources.agents_changed();
  await sources.settled();
  expect(pages).not.toEqual([]);
  await sources.close();
});

// Risk: posts are lost when more come than one reading takes, or the first reading costs years of posts.
// Risk: one refusal starts a long reading again, or an evening stands under the next day.
test('a reading that is cut goes on from there, with the days of the person', async () => {
  const ask = (answers: (tool: string, input: Record<string, unknown>) => unknown): AskService => ({
    tool: async (name, input) => answers(name, input),
    direct: async (endpoint, query) => answers(endpoint, query),
  });
  const read = async (service: string, from: AskService, last_read: unknown, now = START) => {
    const pages: OutsidePage[] = [];
    let last = last_read;
    let error: unknown = null;
    try {
      for await (const part of read_service(service, from, last, now, 'America/Los_Angeles')) {
        pages.push(...part.pages);
        // As the database keeps it.
        last = JSON.parse(JSON.stringify(part.last_read));
      }
    } catch (caught) {
      error = caught;
    }
    return { pages, last, error };
  };

  // The posts have the numbers 1 to `newest`, and X gives 100 of them for each question.
  let newest = 2000;
  let refuses_after = Infinity;
  const x = ask((endpoint, { since_id = 0, until_id, pagination_token }) => {
    if (endpoint === 'user_lookup_me') return { user: { id: '1', name: 'Mira', username: 'mira' } };
    if (endpoint.endsWith('mentions')) return {};
    if (refuses_after-- <= 0) throw new Error('refused');
    const top = Math.min(newest, Number(pagination_token ?? until_id ?? Infinity) - 1);
    const count = Math.max(0, Math.min(100, top - Number(since_id)));
    const data = Array.from({ length: count }, (_, index) => ({
      ...{
        id: String(top - index),
        author_id: '1',
        text: 'Hi',
        created_at: '2026-12-25T01:30:00Z',
      },
    }));
    const more = top - count > Number(since_id);
    const meta = { newest_id: data[0]?.id, ...(more && { next_token: data.at(-1)!.id }) };
    return { data, meta };
  });
  const numbers = (pages: readonly OutsidePage[]) => pages.map(({ slug }) => Number(slug.slice(2)));
  refuses_after = 2;
  const cut = await read('twitter', x, null);
  expect(cut.error).not.toBeNull();
  refuses_after = Infinity;
  const first = await read('twitter', x, cut.last);
  const both = numbers([...cut.pages, ...first.pages]);
  expect(both).toEqual(Array.from({ length: 500 }, (_, index) => 2000 - index));
  expect(first.pages[0]!.date).toBe('2026-12-24');
  newest = 3000;
  const one = await read('twitter', x, first.last);
  newest = 3010;
  const two = await read('twitter', x, one.last);
  const three = await read('twitter', x, two.last);
  expect([one, two, three].map(({ pages }) => pages.length)).toEqual([500, 500, 10]);
  const all = new Set(numbers([one, two, three].flatMap(({ pages }) => pages)));
  expect([all.size, Math.min(...all), Math.max(...all)]).toEqual([1010, 2001, 3010]);

  const asked: unknown[] = [];
  let refused = 'M3';
  const circleback = ask((tool, { meetingId }) => {
    if (tool === 'list_meetings')
      return {
        meetings: ['M1', 'M2', 'M3', 'M4'].map((id) => ({
          ...{ id, status: 'READY', name: id, createdAt: '2026-12-24T01:30:00Z' },
        })),
      };
    asked.push(meetingId);
    if (meetingId === refused) throw new ServiceRefused('refused', 429);
    return {};
  });
  const half = await read('circleback', circleback, null);
  expect(half.error).not.toBeNull();
  refused = '';
  const rest = await read('circleback', circleback, half.last, START + 7200);
  expect(asked).toEqual(['M1', 'M2', 'M3', 'M3', 'M4']);
  expect([...half.pages, ...rest.pages].map(({ slug, date }) => [slug, date])).toEqual(
    ['M1', 'M2', 'M3', 'M4'].map((id) => [`circleback/2026-12-24-${id}`, '2026-12-23']),
  );
  // What changed while it was cut comes at the next reading.
  expect(rest.last).toEqual({ until: '2026-12-24T12:00:00.000Z' });

  const said = ['2026-12-23T07:59:00Z', '2026-12-23T08:01:00Z', '2026-12-24T01:30:00Z'];
  const quo = ask((tool) => {
    if (tool === 'list_conversations')
      return {
        data: [{ id: 'T1', phoneNumberId: 'P1', participants: ['+15550100', '+15550101'] }],
      };
    return tool === 'list_messages'
      ? { data: said.map((createdAt) => ({ createdAt, text: 'Hi', from: '+15550100' })) }
      : { data: [{ id: 'P1', name: 'Office' }] };
  });
  // It starts in the middle of the 23rd, and leaves the page of the day before as it is.
  const evening = await read('quo', quo, { until: '2026-12-24T01:00:00.000Z' });
  expect(evening.pages.map(({ slug, text }) => [slug, text])).toEqual([
    ['quo/T1/2026-12-23', '00:01 Office: Hi\n17:30 Office: Hi'],
  ]);
});

// Risk: one item that always fails keeps all later ones out of the memory, or costs a request each time
// forever. Or a service that is down makes each item count as failed.
test('an item that fails does not hold up the others, and is tried less and less', async () => {
  const HOUR = 3600;
  let bad = ['M2'];
  const asked: string[] = [];
  let listed = ['M1', 'M2', 'M3'].map((id) => ({ id, name: id }));
  const ask: AskService = {
    direct: async () => ({}),
    tool: async (tool, { meetingId }) => {
      if (tool === 'list_meetings')
        return {
          meetings: listed.map((one) => ({
            ...{ ...one, status: 'READY', createdAt: '2026-12-24T01:30:00Z' },
          })),
        };
      asked.push(String(meetingId));
      if (bad.includes(String(meetingId))) throw new ServiceRefused('broken', 500);
      return {};
    },
  };
  let last: unknown = null;
  const read = async (hours: number) => {
    asked.length = 0;
    const pages: string[] = [];
    let stopped = false;
    try {
      for await (const part of read_service('circleback', ask, last, START + hours * HOUR, 'UTC')) {
        pages.push(...part.pages.map(({ title }) => title));
        last = JSON.parse(JSON.stringify(part.last_read));
      }
    } catch {
      stopped = true;
    }
    return { pages, asked: [...asked], stopped };
  };
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(await read(0)).toMatchObject({ pages: ['M1', 'M3'], stopped: false });
  listed = [];
  const tries = [];
  for (const hours of [0.5, 1, 2, 7, 31, 103, 500, 9000])
    if ((await read(hours)).asked.length) tries.push(hours);
  expect(tries).toEqual([1, 7, 31, 103]);
  expect(failed_items(last)).toEqual({ count: 1, tries_again: false });
  // Somebody changed it at the service.
  bad = [];
  listed = [{ id: 'M2', name: 'M2, again' }];
  expect(await read(9001)).toMatchObject({ pages: ['M2, again'] });
  expect(failed_items(last)).toBeNull();

  listed = ['A', 'B', 'C', 'D', 'E'].map((id) => ({ id, name: id }));
  bad = ['A', 'B', 'C', 'D', 'E'];
  expect(await read(9002)).toEqual({ pages: [], asked: ['A', 'B', 'C'], stopped: true });
  bad = ['A', 'B', 'C'];
  expect(await read(9002.5)).toEqual({ pages: ['D', 'E'], asked: ['D', 'E'], stopped: false });
  bad = [];
  listed = [];
  expect(await read(9004)).toMatchObject({ pages: ['A', 'B', 'C'] });
});
