/** A home with invented services behind the real Connections, for the tests of the copy. */
import { vi } from 'vitest';
import { create_connections } from '../../connections/compose.ts';
import { ConversationHttpWriteScope } from '../../conversation/http/writes.ts';
import { FIRST_PERSON } from '../../core/authority/person.ts';
import { loadConfig } from '../../core/config.ts';
import type { Database } from '../../core/database/contracts.ts';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { saved_keys_at } from '../../testing/saved_keys.ts';
import { setup } from '../../tests/conversation_core_fixture.ts';
import type { Act, By } from '../../things/index.ts';
import { Events } from '../index.ts';
import type { EventsRuntime } from '../index.ts';
import { InventedGoogle } from '../services/google/invented.ts';
import { google_calendar_reads } from '../services/google/reads.ts';
import { outlook_calendar_reads } from '../services/outlook/reads.ts';
import { calendar_services } from '../services/index.ts';
import { apply_without_record } from '../without_record.ts';
import type { ServiceCalendar } from '../services/contracts.ts';
import { InventedAccount, invented_service } from './invented_service.ts';
import { SampleHome } from './sample.ts';
import { ACCOUNTS, NOW } from './sample_events.ts';
import type { SampleAccountId } from './sample_events.ts';
import { service_calendars, service_found } from './sample_service.ts';

export const PERSON = FIRST_PERSON;
export const BY_PERSON: By = { who: PERSON, for_whom: null };

type Connector = ReturnType<Parameters<typeof create_connections>[2] & object>;
/** What Microsoft answers to one address. */
export type InventedMicrosoft = (endpoint: string, query: Record<string, string>) => unknown;
/** Keeps the logins that a test connects. Only these accounts answer a tool. */
function invented_connector(
  google: ReadonlyMap<string, InventedGoogle>,
  outlook: ReadonlyMap<string, InventedMicrosoft>,
) {
  const logins: Array<Record<string, unknown>> = [];
  const listed = [...google_calendar_reads.tools, ...outlook_calendar_reads.tools].map((name) => ({
    ...{ name, description: name, operationType: 'read', inputSchema: {} },
  }));
  const said = (status: number, body: object) => ({
    ...{ status, body: JSON.stringify(body), refusal: null, unanswered: false },
  });
  const call: Connector['call'] = async (_, { method, path, headers, body }) => {
    const sent = body === null ? {} : JSON.parse(body);
    const data = (value: unknown) => said(200, { success: true, data: value });
    if (path.startsWith('/api/providers/')) return said(200, { actions: listed });
    if (path.endsWith('/connect/api-key')) {
      const id = `login-${logins.length}`;
      const login = { id, service: path.split('/')[3]!, authType: 'oauth2', alias: id };
      const { person } = sent.extra;
      logins.push({ ...login, status: 'active', displayName: person, providerAccountId: person });
      return data(logins.at(-1));
    }
    if (path === '/v1/connections') return data(logins);
    if (path.startsWith('/v1/connections/by-id/'))
      return data(logins.find(({ id }) => path.endsWith(`/${String(id)}`)));
    if (method === 'DELETE') return said(200, {});
    const login = logins.find(({ id }) => id === headers['x-oo-connector-app-id']);
    const account = google.get(String(login?.displayName));
    if (account) {
      const [, tool] = /^\/v1\/actions\/googlecalendar\.(\w+)$/.exec(path) ?? [];
      const answer = tool
        ? await account.request({ tool, input: sent.input })
        : await account.request(instances_at(sent));
      if (answer.state === 'failed') throw new Error(answer.message);
      return data(tool ? answer.result : { status: 200, headers: {}, data: answer.result });
    }
    const microsoft = outlook.get(String(login?.displayName));
    if (microsoft && path === '/v1/proxy/outlook_calendar' && sent.method === 'GET')
      return data({ status: 200, headers: {}, data: microsoft(sent.endpoint, sent.query) });
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { call, rest: async () => {}, stop: async () => {} };
}
/** The one read that goes to an address and not to a tool of the connector. */
function instances_at({ method, endpoint, query }: Record<string, any>) {
  const [, calendar, event] = /^\/calendars\/([^/]+)\/events\/([^/]+)\/instances$/.exec(endpoint)!;
  if (method !== 'GET') throw new Error(`unexpected ${method} ${endpoint}`);
  const ids = {
    calendarId: decodeURIComponent(calendar!),
    eventId: decodeURIComponent(event!),
  };
  return { tool: 'list_event_instances', input: { ...query, ...ids } };
}

export interface TestHome {
  readonly events: Events;
  readonly database: Database;
  readonly connections: ReturnType<typeof create_connections>;
  /** What the reading handed in, in this order. */
  readonly acts: Act[];
  /** How often the calendar opened a write. */
  writes: number;
  /** The services, by the address of each account. */
  readonly outside: Map<string, InventedAccount>;
  /** Accounts that the real service for Google reads, through the real Connections. */
  readonly google_accounts: Map<string, InventedGoogle>;
  readonly outlook_accounts: Map<string, InventedMicrosoft>;
  connect(service: string, address: string): Promise<string>;
  /** Lets this time go by, and waits until the home read all that was due. */
  wait(seconds: number): Promise<void>;
  /** The home stops in the middle and starts again on the same database. */
  restart(): Promise<void>;
}
export function test_home(accounts_to_come: number, now = NOW): TestHome {
  vi.useFakeTimers({
    ...{ toFake: ['setInterval', 'clearInterval', 'Date'], now: Date.parse(now) },
  });
  const { core, database, database_path } = setup();
  const db_path = `${database_path}.home/db.sqlite`;
  let now_ms = Date.parse(now) - accounts_to_come * 1000;
  const google_accounts = new Map<string, InventedGoogle>();
  const outlook_accounts = new Map<string, InventedMicrosoft>();
  const connections = create_connections(
    {
      ...{ database, core, now: () => Math.trunc(now_ms / 1000) },
      config: Object.assign(loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' }), { db_path }),
      writes: new ConversationHttpWriteScope(),
      child_processes: new ChildProcesses(),
      saved_keys: saved_keys_at(database, db_path),
    },
    {},
    () => invented_connector(google_accounts, outlook_accounts),
  );
  const outside = new Map<string, InventedAccount>();
  const { accounts } = new SampleHome().setup();
  for (const [connected_as, name] of [
    ['googlecalendar', 'google'],
    ['outlook_calendar', 'outlook'],
  ] as const) {
    const { cannot } = accounts.find(({ service }) => service === name)!;
    calendar_services.set(connected_as, invented_service({ name, cannot }, outside));
  }
  const acts: Act[] = [];
  const write: Database['write'] = (work, options) => {
    home.writes++;
    return database.write(work, options);
  };
  const runtime: EventsRuntime = {
    database: { write, read: (work) => database.read(work), close: () => database.close() },
    ...{ connections, now_ms: () => now_ms, can_write: () => true },
    apply(tx, act, changes) {
      acts.push(act);
      apply_without_record(tx, act, changes);
    },
  };
  const open = () => {
    const events = new Events(runtime);
    events.start();
    return events;
  };
  const home = {
    ...{ database, connections, outside, google_accounts, outlook_accounts, acts },
    writes: 0,
    events: undefined! as Events,
    async connect(service: string, person: string) {
      const connected = await connections.accounts.connect_with_fields({
        ...{ service, account_id: null, mcp_address: null },
        ...{ auth_type: 'api_key', fields: { apiKey: 'invented', person } as never },
      });
      // Connections lists accounts by the second in which they came.
      now_ms += 1000;
      return connected.account_id;
    },
    async wait(seconds: number) {
      now_ms += seconds * 1000;
      vi.advanceTimersByTime(1000);
      await home.events.settled();
    },
    async restart() {
      await home.events.close();
      home.events = open();
    },
  };
  home.events = open();
  return home;
}
/** The accounts of the sample at the two services. */
export const sample_account = (id: SampleAccountId): InventedAccount => {
  const calendars = service_calendars(id);
  const account = new InventedAccount(calendars);
  for (const { outside_id } of calendars)
    account.put(...service_found(outside_id.slice('outside-'.length)));
  return account;
};
/** Connects all of them, and opens the calendar for the first time. */
export async function sample_home(): Promise<TestHome & { ids: ReadonlyMap<string, string> }> {
  const home = test_home(3);
  const ids = new Map<string, string>();
  for (const { id, service, name } of ACCOUNTS) {
    if (service === 'regular_staff') continue;
    home.outside.set(name, sample_account(id));
    const connected_as = service === 'google' ? 'googlecalendar' : 'outlook_calendar';
    ids.set(await home.connect(connected_as, name), id);
  }
  home.events.opened(BY_PERSON);
  await home.events.settled();
  home.database.read((sql) => {
    for (const { calendar_id, outside_id } of sql.all<{ calendar_id: string; outside_id: string }>(
      'SELECT calendar_id,outside_id FROM calendar_calendars',
    ))
      ids.set(calendar_id, outside_id.slice('outside-'.length));
    for (const { event_id, outside_event_id } of sql.all<Record<string, string>>(
      'SELECT DISTINCT event_id,outside_event_id FROM calendar_copies',
    ))
      ids.set(event_id!, outside_event_id!.slice('outside-'.length));
  });
  return Object.assign(home, { ids });
}
export const ADDRESS = 'you@northlight.example';
/** One account with these calendars. It is not open yet, so the home read nothing. */
export async function small_home(...calendars: readonly ServiceCalendar[]) {
  const home = test_home(1);
  const google = new InventedAccount(calendars);
  home.outside.set(ADDRESS, google);
  const account_id = await home.connect('googlecalendar', ADDRESS);
  const titles = (from: string, until: string): string[] =>
    home.events
      .days(PERSON, { dates: { from, until }, time_zone: 'Europe/London', calendar_ids: null })
      .events.map(({ title, on_screen, when }) =>
        when.is === 'times' ? `${on_screen!.start} ${title}` : `${when.first} ${title}`,
      );
  const open = async () => {
    home.events.opened(BY_PERSON);
    await home.events.settled();
  };
  const state = () => home.events.setup(PERSON).accounts[0]!.state;
  return Object.assign(home, { google, account_id, titles, open, state });
}
