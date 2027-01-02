/**
 * What each script of Regular Staff itself can read. A person approves the script for an account,
 * and this list says what that covers. All else is blocked and never makes a card.
 *
 * `tools` are names from the list of the service. A test fails when one of them is gone or is no
 * longer a read. `direct` are GET requests outside that list, and nothing says that they only read,
 * so a person who knows the service must add each one here. A `*` stands for one part of the path,
 * and a `#` for one part with only digits.
 */
import { mutations } from '../../../core/graphql.ts';
import { is_record } from '../../../core/records.ts';

import { gmail_reads, send_as } from '../../../people/messages/gmail/paths.ts';

interface ServiceReads {
  readonly tools?: readonly string[];
  readonly direct?: readonly string[];
  /** Takes each read as a POST with a GraphQL text, which must hold no change. */
  readonly graphql?: string;
}
/** GBrain 0.60.886.0 sends the direct requests. The readers in `server/memory_sources` use the tools. */
const MEMORY: Readonly<Record<string, ServiceReads>> = {
  gmail: {
    direct: [
      '/users/me/profile',
      '/users/me/labels',
      '/users/me/settings/sendAs',
      '/users/me/messages',
      '/users/me/history',
      '/users/me/threads/*',
    ],
  },
  googlecalendar: {
    direct: [
      '/users/me/calendarList',
      '/calendars/primary',
      '/calendars/*/events',
      '/calendars/*/events/*',
    ],
  },
  googlecontacts: { direct: ['/people/me/connections', '/people/*', '/contactGroups'] },
  // Slack also changes things with GET, so each method has its name here.
  ...Object.fromEntries(
    ['slack', 'slackbot'].map((service) => [
      service,
      {
        tools: ['list_conversations'],
        direct: [
          '/auth.test',
          '/users.list',
          '/conversations.info',
          '/conversations.history',
          '/conversations.replies',
        ],
      },
    ]),
  ),
  fireflies: { graphql: '/graphql' },
  // GitHub names the next page of a list with the number of the repository.
  github: {
    direct: [
      '/user',
      '/user/repos',
      ...['/repos/*/*', '/repositories/#'].flatMap((repository) =>
        [
          '',
          '/issues',
          '/issues/*',
          '/issues/*/comments',
          '/pulls',
          '/pulls/*',
          '/pulls/*/reviews',
          '/pulls/*/comments',
          '/commits/*/check-runs',
          '/commits/*/status',
        ].map((end) => repository + end),
      ),
    ],
  },
  twitter: { tools: ['user_lookup_me'], direct: ['/users/*/tweets', '/users/*/mentions'] },
  quo: {
    tools: [
      'list_phone_numbers',
      'list_contacts',
      'list_conversations',
      'list_messages',
      'list_calls',
    ],
  },
  circleback: { tools: ['list_meetings', 'get_transcript'] },
  imessage: { direct: ['/v1/imessage/threads', '/v1/imessage/thread'] },
};
const BUILT_IN_SCRIPTS: Readonly<
  Record<string, { own_switch: boolean; reads: Readonly<Record<string, ServiceReads>> }>
> = {
  people: {
    own_switch: true,
    reads: {
      gmail: { direct: gmail_reads },
      whatsapp_personal: { tools: ['search_messages', 'open_media'] },
      imessage: { direct: ['/people/messages', '/people/file'] },
    },
  },
  memory: { own_switch: true, reads: MEMORY },
  // The same Mac gives the contacts, and the person turns them on by themselves.
  memory_contacts: {
    own_switch: true,
    reads: { imessage: { direct: ['/v1/contacts/changes'] } },
  },
};

export function people_can_read(service: string): boolean {
  return Object.hasOwn(BUILT_IN_SCRIPTS.people!.reads, service);
}

/** Has a switch of its own on the page of the account, so the list of scripts leaves it out. */
export function has_own_switch(built_in: string): boolean {
  return Object.hasOwn(BUILT_IN_SCRIPTS, built_in) && BUILT_IN_SCRIPTS[built_in]!.own_switch;
}
/** Its list holds for each approval, also for one that says "everything". */
export function has_list(built_in: string): boolean {
  return Object.hasOwn(BUILT_IN_SCRIPTS, built_in);
}
/** The tools that a built-in script names, for the test that holds them against the connector. */
export function named_tools(): Array<{ service: string; tool: string }> {
  return Object.values(BUILT_IN_SCRIPTS).flatMap(({ reads }) =>
    Object.entries(reads).flatMap(([service, { tools = [] }]) =>
      tools.map((tool) => ({ service, tool })),
    ),
  );
}
export function is_listed_read(
  built_in: string,
  service: string,
  actions: readonly string[] | 'request',
  input: Readonly<Record<string, unknown>>,
): boolean {
  const reads = Object.hasOwn(BUILT_IN_SCRIPTS, built_in) && BUILT_IN_SCRIPTS[built_in]!.reads;
  if (!reads || !Object.hasOwn(reads, service)) return false;
  const { tools = [], direct = [], graphql } = reads[service]!;
  if (actions !== 'request')
    return actions.length > 0 && actions.every((tool) => tools.includes(tool));
  const { method, endpoint, headers, query, body } = input;
  if (typeof endpoint !== 'string') return false;
  // Some services take another method from a header or from the query.
  if (is_record(headers) && Object.keys(headers).some((name) => /override/i.test(name)))
    return false;
  if (
    query != null &&
    (!is_record(query) || Object.keys(query).some((name) => /method|override/i.test(name)))
  )
    return false;
  if (built_in === 'people' && service === 'gmail' && endpoint === send_as.endpoint)
    return (
      method === send_as.method &&
      body == null &&
      is_record(query) &&
      Object.keys(query).length === 1 &&
      query.fields === send_as.query.fields
    );
  if (method === 'GET') return body == null && direct.some((read) => fits(read, endpoint));
  return (
    method === 'POST' &&
    endpoint === graphql &&
    is_record(body) &&
    mutations(body.query)?.length === 0
  );
}
/** The query has its own field in a direct request, so an address with one does not fit. */
function fits(read: string, endpoint: string): boolean {
  const wanted = read.split('/');
  const parts = endpoint.split('/');
  return (
    wanted.length === parts.length &&
    wanted.every((part, index) =>
      part === '*'
        ? is_one_part(parts[index]!, index === 2 && wanted[1] === 'calendars')
        : part === '#'
          ? /^\d+$/.test(parts[index]!)
          : part === parts[index],
    )
  );
}
/** A calendar has a name such as `nora%40example.com`. No encoded sign can make a second part. */
function is_one_part(part: string, calendar: boolean): boolean {
  if (!/^[\w.@=+:~%-]+$/.test(part)) return false;
  try {
    const decoded = decodeURIComponent(part);
    return (calendar || !decoded.includes('#')) && !/[/\\%?\s]|^\.+$/.test(decoded);
  } catch {
    return false;
  }
}
