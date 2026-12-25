import { afterEach, expect, test, vi } from 'vitest';
import { google_contacts } from './google_contacts.ts';

afterEach(() => void vi.unstubAllGlobals());

// Risk: a change of one field loses the others, or writes over a change that somebody else made.
test('a change of a contact keeps what the agent did not name', async () => {
  const sent: Array<{ at: string; method: string; body: unknown }> = [];
  const person = {
    resourceName: 'people/c1',
    etag: 'first',
    metadata: { sources: [{ type: 'CONTACT', id: '1' }] },
    names: [{ displayName: 'Dr Tomas Lind', honorificPrefix: 'Dr', givenName: 'Tomas' }],
    organizations: [{ name: 'Harbour', title: 'Architect' }, { name: 'Old work' }],
    emailAddresses: [{ value: 'tomas@harbour.example', type: 'work' }],
  };
  vi.stubGlobal('fetch', async (input: URL | string, init: RequestInit) => {
    const url = new URL(input);
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer invented');
    const { method = 'GET' } = init;
    sent.push({ at: url.pathname, method, body: init.body && JSON.parse(String(init.body)) });
    if (method === 'PATCH' && url.searchParams.get('updatePersonFields') !== 'names,organizations')
      return Response.json({ error: { message: 'Wrong fields.' } }, { status: 400 });
    return Response.json(person);
  });
  const { executors } = await google_contacts.load();
  const credential = {
    ...{ authType: 'oauth2', accessToken: 'invented', tokenType: 'Bearer' },
    ...{ profile: {}, metadata: {} },
  };
  const context = { getCredential: async () => credential } as never;
  const run = (tool: string, input: Record<string, unknown>) =>
    executors[`googlecontacts.${tool}`]!(input, context);
  const change = { contactId: 'people/c1', familyName: 'Lind-Berg', jobTitle: 'Partner' };
  expect(await run('update_contact', change)).toMatchObject({
    ok: true,
    output: { contact: { contactId: 'people/c1', company: 'Harbour' } },
  });
  expect(sent.at(-1)).toEqual({
    at: '/v1/people/c1:updateContact',
    method: 'PATCH',
    body: {
      etag: 'first',
      metadata: person.metadata,
      names: [{ honorificPrefix: 'Dr', givenName: 'Tomas', familyName: 'Lind-Berg' }],
      organizations: [{ name: 'Harbour', title: 'Partner' }, { name: 'Old work' }],
    },
  });
  expect(await run('update_contact', { contactId: 'people/c1', notes: 'x' })).toMatchObject({
    ok: false,
    error: { message: 'Wrong fields.' },
  });
});
