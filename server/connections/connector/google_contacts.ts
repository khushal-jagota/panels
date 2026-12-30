/**
 * Google Contacts, which the connector does not have. It runs in the process of the connector, next
 * to the other services, so it gets the same sign-in, permissions and limits as they do.
 */
import {
  type CustomProvider,
  defineOAuthProviderExecutors,
  defineProviderAction,
  defineProviderProxy,
  providerFetch,
  ProviderRequestError,
  s,
} from '@oomol-lab/open-connector/provider';
import { is_record } from '../../core/records.ts';

const SERVICE = 'googlecontacts';
const API = 'https://people.googleapis.com/v1';
const SCOPE = 'https://www.googleapis.com/auth/contacts';
const FIELDS =
  'names,emailAddresses,phoneNumbers,organizations,addresses,birthdays,urls,biographies,metadata';

interface Asking {
  accessToken: string;
  fetcher: typeof fetch;
  signal?: AbortSignal;
}
type Input = Record<string, unknown>;

async function ask(
  { accessToken, fetcher, signal }: Asking,
  address: string,
  { method = 'GET', query = {}, body }: { method?: string; query?: Input; body?: Input } = {},
): Promise<Input> {
  const url = new URL(address);
  for (const [name, value] of Object.entries(query))
    if (value !== undefined) url.searchParams.set(name, String(value));
  const response = await fetcher(url, {
    method,
    headers: {
      authorization: `Bearer ${accessToken}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  });
  const answer = as_record(await response.json().catch(() => null)) ?? {};
  if (response.ok) return answer;
  const message = as_record(answer.error)?.message;
  throw new ProviderRequestError(
    response.status,
    typeof message === 'string' ? message : `Google Contacts answered ${response.status}.`,
    answer,
  );
}
const as_record = (value: unknown): Input | null => (is_record(value) ? value : null);
const records = (value: unknown): Input[] => (Array.isArray(value) ? value.filter(is_record) : []);

/** Google keeps each fact as a list with sources. An agent gets plain fields. */
function contact_of(person: Input) {
  const [name = {}] = records(person.names);
  const [work = {}] = records(person.organizations);
  const birthday = as_record(records(person.birthdays)[0]?.date);
  const typed = (value: unknown, kind: unknown) => ({ value, type: kind ?? null });
  return {
    contactId: person.resourceName,
    name: name.displayName ?? null,
    givenName: name.givenName ?? null,
    familyName: name.familyName ?? null,
    emails: records(person.emailAddresses).map(({ value, type }) => typed(value, type)),
    phones: records(person.phoneNumbers).map(({ value, type }) => typed(value, type)),
    company: work.name ?? null,
    jobTitle: work.title ?? null,
    addresses: records(person.addresses).map(({ formattedValue, type }) =>
      typed(formattedValue, type),
    ),
    birthday: birthday
      ? { year: birthday.year ?? null, month: birthday.month ?? null, day: birthday.day ?? null }
      : null,
    urls: records(person.urls).map(({ value, type }) => typed(value, type)),
    notes: records(person.biographies)[0]?.value ?? null,
  };
}
/** The facts of Google that these fields change. What else such a fact held stays. */
function changed_facts(input: Input, person: Input = {}): Input {
  const facts: Input = {};
  const part = (fact: string, names: Readonly<Record<string, string>>) => {
    const given = Object.entries(names).filter(([field]) => input[field] !== undefined);
    if (!given.length) return;
    // Google makes the shown name again from its parts.
    const {
      displayName: _,
      displayNameLastFirst: __,
      unstructuredName: ___,
      ...kept
    } = records(person[fact])[0] ?? {};
    facts[fact] = [
      { ...kept, ...Object.fromEntries(given.map(([field, name]) => [name, input[field]])) },
      ...records(person[fact]).slice(1),
    ];
  };
  part('names', { givenName: 'givenName', familyName: 'familyName' });
  part('organizations', { company: 'name', jobTitle: 'title' });
  if (input.emails !== undefined) facts.emailAddresses = input.emails;
  if (input.phones !== undefined) facts.phoneNumbers = input.phones;
  if (input.notes !== undefined)
    facts.biographies = [{ value: input.notes, contentType: 'TEXT_PLAIN' }];
  return facts;
}

const page = {
  pageSize: s.integer('How many to return.', { minimum: 1, maximum: 1000 }),
  pageToken: s.string('The nextPageToken of the page before.'),
};
const contactId = s.string('The ID of the contact, such as people/c123.', {
  pattern: '^people/[A-Za-z0-9]+$',
});
const values = (description: string) =>
  s.array(
    description,
    s.object(
      'One value.',
      { value: s.nonEmptyString('The value.'), type: s.string('Such as home, work or mobile.') },
      { required: ['value'] },
    ),
  );
const fields = {
  givenName: s.string('First name.'),
  familyName: s.string('Last name.'),
  emails: values('Email addresses. On an update, this list takes the place of the old one.'),
  phones: values('Phone numbers. On an update, this list takes the place of the old one.'),
  company: s.string('Company.'),
  jobTitle: s.string('Job title.'),
  notes: s.string('Notes. On an update, this text takes the place of the old one.'),
};
const contact = s.looseObject('A contact.', {});
const contacts = s.array('Contacts.', contact);
const nextPageToken = s.nullableString('Gives the next page, or null.');

interface Action {
  effect: 'read' | 'write' | 'destructive';
  does: string;
  input: Parameters<typeof s.actionInput>;
  output: Parameters<typeof s.actionOutput>[0];
  run(input: Input, asking: Asking): Promise<unknown>;
}
const ACTIONS: Readonly<Record<string, Action>> = {
  list_contacts: {
    effect: 'read',
    does: 'List the contacts of the account, the last changed first.',
    input: [page],
    output: { contacts, nextPageToken },
    async run({ pageSize = 100, pageToken }, asking) {
      const found = await ask(asking, `${API}/people/me/connections`, {
        query: {
          ...{ personFields: FIELDS, sortOrder: 'LAST_MODIFIED_DESCENDING' },
          ...{ pageSize, pageToken },
        },
      });
      return {
        contacts: records(found.connections).map(contact_of),
        nextPageToken: found.nextPageToken ?? null,
      };
    },
  },
  search_contacts: {
    effect: 'read',
    does: 'Find contacts by the start of a name, an email address, a phone number or a company.',
    input: [
      {
        query: s.nonEmptyString('The text to find.'),
        pageSize: s.integer('How many to return.', { minimum: 1, maximum: 30 }),
      },
      ['query'],
    ],
    output: { contacts },
    async run({ query, pageSize = 10 }, asking) {
      const search = (text: unknown) =>
        ask(asking, `${API}/people:searchContacts`, {
          query: { query: text, pageSize, readMask: FIELDS },
        });
      // Google asks for this empty search first. Without it, new contacts can be missing.
      await search('');
      const found = records((await search(query)).results);
      return { contacts: found.map(({ person }) => contact_of(as_record(person) ?? {})) };
    },
  },
  get_contact: {
    effect: 'read',
    does: 'Get one contact.',
    input: [{ contactId }, ['contactId']],
    output: { contact },
    run: async (input, asking) => ({
      contact: contact_of(
        await ask(asking, `${API}/${input.contactId}`, { query: { personFields: FIELDS } }),
      ),
    }),
  },
  list_contact_groups: {
    effect: 'read',
    does: 'List the labels that group the contacts.',
    input: [page],
    output: { groups: s.array('Groups.', s.looseObject('A group.', {})), nextPageToken },
    async run({ pageSize = 100, pageToken }, asking) {
      const found = await ask(asking, `${API}/contactGroups`, { query: { pageSize, pageToken } });
      const groups = records(found.contactGroups).map((group) => ({
        groupId: group.resourceName,
        name: group.formattedName ?? group.name,
        contacts: group.memberCount ?? 0,
      }));
      return { groups, nextPageToken: found.nextPageToken ?? null };
    },
  },
  create_contact: {
    effect: 'write',
    does: 'Add a contact.',
    input: [fields, []],
    output: { contact },
    run: async (input, asking) => ({
      contact: contact_of(
        await ask(asking, `${API}/people:createContact`, {
          ...{ method: 'POST', query: { personFields: FIELDS }, body: changed_facts(input) },
        }),
      ),
    }),
  },
  update_contact: {
    effect: 'write',
    does: 'Change a contact. Fields that are not given stay as they are.',
    input: [{ contactId, ...fields }, ['contactId']],
    output: { contact },
    async run(input, asking) {
      const address = `${API}/${input.contactId}`;
      const person = await ask(asking, address, { query: { personFields: FIELDS } });
      const facts = changed_facts(input, person);
      if (!Object.keys(facts).length)
        throw new ProviderRequestError(400, 'Give at least one field to change.');
      // Google refuses the change when somebody else changed the contact after this etag.
      const body = { etag: person.etag, metadata: person.metadata, ...facts };
      const query = { updatePersonFields: Object.keys(facts).join(','), personFields: FIELDS };
      return {
        contact: contact_of(
          await ask(asking, `${address}:updateContact`, { method: 'PATCH', query, body }),
        ),
      };
    },
  },
  delete_contact: {
    effect: 'destructive',
    does: 'Delete a contact.',
    input: [{ contactId }, ['contactId']],
    output: { deleted: s.boolean('True when Google deleted it.') },
    async run(input, asking) {
      await ask(asking, `${API}/${input.contactId}:deleteContact`, { method: 'DELETE' });
      return { deleted: true };
    },
  },
};

export const google_contacts: CustomProvider = {
  definition: {
    service: SERVICE,
    displayName: 'Google Contacts',
    categories: ['Productivity', 'Communication'],
    authTypes: ['oauth2'],
    auth: [
      {
        type: 'oauth2',
        authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        tokenUrl: 'https://oauth2.googleapis.com/token',
        revocationUrl: 'https://oauth2.googleapis.com/revoke',
        scopes: [SCOPE, 'openid', 'email', 'profile'],
        tokenEndpointAuthMethod: 'client_secret_post',
        authorizationParams: { access_type: 'offline', prompt: 'consent' },
      },
    ],
    homepageUrl: 'https://contacts.google.com',
    actions: Object.entries(ACTIONS).map(([name, { effect, does, input, output }]) =>
      defineProviderAction(SERVICE, {
        name,
        description: does,
        operationType: effect,
        requiredScopes: [SCOPE],
        providerPermissions: [SCOPE],
        inputSchema: s.actionInput(...input),
        outputSchema: s.actionOutput(output),
      }),
    ),
  },
  load: async () => ({
    executors: defineOAuthProviderExecutors(
      SERVICE,
      Object.fromEntries(Object.entries(ACTIONS).map(([name, { run }]) => [name, run])),
      { skipDnsValidation: true },
    ),
    proxy: defineProviderProxy({
      service: SERVICE,
      baseUrl: API,
      auth: { type: 'oauth_bearer' },
      skipDnsValidation: true,
    }),
    credentialValidators: {
      async oauth2({ accessToken }, { signal }) {
        const person = await ask(
          { accessToken, fetcher: providerFetch, ...(signal ? { signal } : {}) },
          'https://www.googleapis.com/oauth2/v3/userinfo',
        );
        const email = String(person.email ?? person.sub);
        return {
          profile: { accountId: email, displayName: String(person.name ?? email) },
          metadata: { currentAccount: person },
        };
      },
    },
  }),
};
