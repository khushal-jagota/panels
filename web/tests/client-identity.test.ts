import { afterEach, expect, it, vi } from 'vitest';
import { tabStorage } from './support/tabStorage';
import { get } from 'svelte/store';

// A reload must report the same device. An external artifact must not receive that ID.
// A removed browser must erase itself on the home's refusal and come back as a new device;
// any other refusal, or one from another address, leaves it alone.
it('retains browser identity across module reloads, keeps it on Regular Staff requests, and drops it on device removed', async () => {
  const values = new Map<string, string>();
  // Plain HTTP exposes getRandomValues, but not the secure-context randomUUID API.
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
  vi.stubGlobal('location', { href: 'http://panels.example/', origin: 'http://panels.example', protocol: 'http:' });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size; },
  });
  vi.stubGlobal('window', { localStorage });
  vi.stubGlobal('document', { querySelector: () => ({ content: 'boot-sha' }) });
  const request = vi.fn<typeof fetch>(async () => new Response('{}'));
  vi.stubGlobal('fetch', request);
  const sent = (index: number) => JSON.parse((request.mock.calls[index][1]?.headers as Record<string, string>)['X-Regular-Staff-Client']);
  const first = await import('../src/lib/clientIdentity');
  await first.clientFetch('/api/meta', { headers: { 'X-Regular-Staff-Client': 'renderer override' } });
  const identity = sent(0);
  expect(identity).toMatchObject({ kind: 'browser', version: 'boot-sha', device_id: expect.any(String) });
  vi.resetModules();
  const second = await import('../src/lib/clientIdentity');
  await second.clientFetch('/files/tickets/note.md');
  expect(sent(1)).toEqual(identity);
  await second.clientFetch('https://external.example/note.md');
  expect(request.mock.calls[2][1]?.headers).toBeUndefined();

  const { browserRemoved } = await import('../src/lib/deviceRemoval');
  const refusal = (code: string) => new Response(JSON.stringify({ error: { code, message: 'x', detail: {} } }), { status: 410 });
  values.set('draft', 'unsent words');
  request.mockImplementation(async () => refusal('gone'));
  expect((await second.clientFetch('/api/tickets')).status).toBe(410);
  expect(get(browserRemoved)).toBe(false);
  expect(values.get('draft')).toBe('unsent words');
  // Only this page's own home can remove it: not an answer that a redirect fetched elsewhere.
  for (const url of ['https://elsewhere.example/api/tickets', 'http://panels.example.evil/api/tickets']) {
    request.mockImplementation(async () => Object.defineProperties(refusal('device_removed'), {
      url: { value: url }, redirected: { value: true },
    }));
    expect((await second.clientFetch('/api/tickets')).status).toBe(410);
  }
  await Promise.resolve();
  expect(get(browserRemoved)).toBe(false);
  expect(values.get('draft')).toBe('unsent words');
  // The home must remove the message database too. A late save cannot open it again.
  tabStorage(true);
  const database = vi.spyOn(indexedDB, 'open');
  const outbox = await import('../src/lib/outbox/storage');
  await outbox.put('draft', {words: 'unsent words'});
  expect(await outbox.read('draft')).toEqual({words: 'unsent words'});
  const removed = vi.fn();
  Object.assign(indexedDB, {
    databases: async () => [{name: database.mock.calls[0]![0]}],
    deleteDatabase: removed
  });
  // A skip waits for the server in the outbox.
  const { reviewSkips, skipCard } = await import('../src/lib/review/skipStore.svelte');
  const skip = { kind: 'ticket', id: 't', marks: { proposal: null, messages: {}, asks: {} } } as const;
  skipCard('server', skip);
  expect([...values.keys()].filter((name) => name.startsWith('panels:outbox:review-skips:'))).toHaveLength(1);
  request.mockImplementation(async () => refusal('device_removed'));
  expect((await (await second.clientFetch('/api/tickets')).json()).error.code).toBe('device_removed');
  await vi.waitFor(() => expect(values.size).toBe(0));
  expect(get(browserRemoved)).toBe(true);
  await vi.waitFor(() => expect(removed).toHaveBeenCalledWith('panels-web-outbox'));
  await expect(outbox.put('draft', {words: 'late save'})).rejects.toThrow('removed');
  expect(database).toHaveBeenCalledOnce();
  // The browser drops its copies of files only on the home's own answer to the removed id.
  expect(request.mock.calls.at(-1)?.[0]).toBe('/api/meta');
  expect(sent(request.mock.calls.length - 1)).toEqual(identity);
  // The outbox is erased too, and the open page writes nothing back.
  skipCard('server', { ...skip, id: 'later' });
  expect(values.size).toBe(0);
  expect(Object.keys(reviewSkips.waiting('server'))).not.toContain('["ticket","later"]');
  // Nothing more reaches the home: a new id would add this browser to the list again.
  const calls = request.mock.calls.length;
  expect((await second.clientFetch('/api/meta')).status).toBe(410);
  expect(request.mock.calls.length).toBe(calls);
});

// Risk: the page believes a foreign or older answer, and sends the person to another server.
it('offers a new address only from the server that this page came from', async () => {
  vi.stubGlobal('location', { href: 'https://old.example/#/review', origin: 'https://old.example', pathname: '/', search: '', hash: '#/review' });
  vi.resetModules();
  const { movedAddress, noteServer, openMovedServer } = await import('../src/lib/serverMove');
  const answer = (state: string, move_number: number, server_url: string | null, server_id = 'own') =>
    new Response('{}', { status: state === 'moved' ? 503 : 200, headers: {
      'x-regular-staff-server-location': btoa(JSON.stringify({ server_id, move_number, server_url, state })),
    } });
  noteServer(answer('moved', 4, 'https://new.example'));
  expect(get(movedAddress)).toBe(null);
  noteServer(answer('active', 4, null));
  const redirected = Object.defineProperty(answer('moved', 4, 'https://new.example'), 'redirected', { value: true });
  for (const refused of [answer('moved', 4, 'https://new.example', 'foreign'), answer('moved', 3, 'https://new.example'),
    answer('moved', 4, 'javascript:alert(1)'), redirected, new Response('', { status: 503 })]) {
    noteServer(refused);
    expect(get(movedAddress)).toBe(null);
  }
  noteServer(answer('moved', 4, 'https://new.example'));
  expect(get(movedAddress)).toBe('https://new.example');
  const open = vi.fn();
  vi.stubGlobal('window', { open });
  openMovedServer(get(movedAddress)!);
  expect(open).toHaveBeenCalledWith('https://new.example/#/review', '_blank', 'noopener');
  // The server came back to this address.
  noteServer(answer('active', 6, 'https://old.example'));
  expect(get(movedAddress)).toBe(null);
});

afterEach(() => vi.unstubAllGlobals());
