/**
 * Circleback, which the connector does not have, from its public API. The tools only read. For the
 * rest, an agent can send a direct request.
 */
import {
  type CustomProvider,
  defineApiKeyProviderExecutors,
  defineProviderAction,
  defineProviderProxy,
  ProviderRequestError,
  s,
} from '@oomol-lab/open-connector/provider';
import { is_record } from '../../core/records.ts';

const SERVICE = 'circleback';
const API = 'https://circleback.ai/api';
type Input = Record<string, unknown>;
interface Asking {
  apiKey: string;
  fetcher: typeof fetch;
  signal?: AbortSignal;
}
async function ask({ apiKey, fetcher, signal }: Asking, path: string, query: Input = {}) {
  const url = new URL(API + path);
  for (const [name, value] of Object.entries(query))
    if (value !== undefined) url.searchParams.set(name, String(value));
  const response = await fetcher(url, {
    headers: { authorization: `Bearer ${apiKey}` },
    ...(signal ? { signal } : {}),
  });
  const answer: unknown = await response.json().catch(() => null);
  if (!response.ok)
    throw new ProviderRequestError(
      response.status,
      is_record(answer) && typeof answer.error === 'string'
        ? answer.error
        : `Circleback answered ${response.status}.`,
      answer,
    );
  // The next page is only in this header.
  const next = /<([^>]+)>;\s*rel="?next"?/.exec(response.headers.get('link') ?? '')?.[1];
  return { answer, next_cursor: next ? new URL(next, API).searchParams.get('cursor') : null };
}
const cursor = s.string('The nextCursor of the page before.');
const meetings = {
  meetings: s.array(
    'Meetings with their notes, attendees and action items.',
    s.looseObject('A meeting.', {}),
  ),
  nextCursor: s.nullableString('Gives the next page, or null.'),
};
interface Action {
  does: string;
  input: Parameters<typeof s.actionInput>;
  output: Parameters<typeof s.actionOutput>[0];
  run(input: Input, asking: Asking): Promise<unknown>;
}
const ACTIONS: Readonly<Record<string, Action>> = {
  list_meetings: {
    does: 'List the meetings of the account, with their notes and action items.',
    input: [
      {
        ownership: s.stringEnum('Whose meetings. Without it, only those of this person.', [
          'All',
          'Mine',
          'Shared',
        ]),
        createdAtGte: s.string('Only meetings made at or after this ISO 8601 time.'),
        createdAtLte: s.string('Only meetings made at or before this ISO 8601 time.'),
        cursor,
      },
    ],
    output: meetings,
    async run(input, asking) {
      const { answer, next_cursor } = await ask(asking, '/meetings', input);
      return { meetings: answer, nextCursor: next_cursor };
    },
  },
  search_meetings: {
    does: 'Find meetings by words in their name, notes or transcript.',
    input: [{ searchTerm: s.nonEmptyString('The words to find.'), cursor }, ['searchTerm']],
    output: meetings,
    async run(input, asking) {
      const { answer, next_cursor } = await ask(asking, '/search', input);
      return { meetings: answer, nextCursor: next_cursor };
    },
  },
  get_transcript: {
    does: 'Get who said what in one meeting.',
    input: [{ meetingId: s.nonEmptyString('The id of the meeting.') }, ['meetingId']],
    output: {
      transcript: s.array('What was said, in order.', s.looseObject('One turn.', {})),
    },
    async run({ meetingId }, asking) {
      const path = `/meeting/${encodeURIComponent(String(meetingId))}/transcript`;
      return { transcript: (await ask(asking, path)).answer };
    },
  },
};

export const circleback: CustomProvider = {
  definition: {
    service: SERVICE,
    displayName: 'Circleback',
    categories: ['AI', 'Productivity', 'Communication'],
    authTypes: ['api_key'],
    auth: [
      {
        type: 'api_key',
        label: 'API key',
        placeholder: 'cb_...',
        description: 'Make it in Circleback, under Settings, API keys.',
      },
    ],
    homepageUrl: 'https://circleback.ai',
    actions: Object.entries(ACTIONS).map(([name, { does, input, output }]) =>
      defineProviderAction(SERVICE, {
        name,
        description: does,
        operationType: 'read',
        requiredScopes: [],
        providerPermissions: [],
        inputSchema: s.actionInput(...input),
        outputSchema: s.actionOutput(output),
      }),
    ),
  },
  load: async () => ({
    executors: defineApiKeyProviderExecutors(
      SERVICE,
      Object.fromEntries(Object.entries(ACTIONS).map(([name, { run }]) => [name, run])),
      { skipDnsValidation: true },
    ),
    proxy: defineProviderProxy({
      service: SERVICE,
      baseUrl: API,
      auth: { type: 'api_key_authorization', prefix: 'Bearer ' },
      skipDnsValidation: true,
    }),
    credentialValidators: {
      async apiKey({ apiKey }, { fetcher, signal }) {
        const asking = { apiKey, fetcher, ...(signal ? { signal } : {}) };
        const { answer } = await ask(asking, '/oauth/test');
        const email = is_record(answer) && typeof answer.email === 'string' && answer.email;
        // Connections knows that `unknown` is nobody. Two keys without an email stay two accounts.
        const accountId = email || 'unknown';
        return { profile: { accountId, displayName: accountId } };
      },
    },
  }),
};
