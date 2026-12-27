import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ConnectionOperations } from '../connections/service.ts';
import { boxes_of_accounts, fly_program } from './compose.ts';
import { boxes_key, FlySignIn } from './sign_in.ts';

/** Fly as its own page describes it, with one person and one sign-in. */
let server: Server;
let sign_in: FlySignIn;
let approved: boolean;
let revoked_by_person: boolean;
let live: Set<string>;
let made: number;
let away: boolean;
let makes_keys: boolean;
let fly_address: string;

beforeEach(async () => {
  [approved, revoked_by_person, live, made, away, makes_keys] = [
    false,
    false,
    new Set(),
    0,
    false,
    false,
  ];
  const login = () => {
    live.add(`access-${++made}`);
    return {
      access_token: `access-${made}`,
      sprites_token: `boxes-${made}`,
      identity_assertion: 'identity',
    };
  };
  const answer = (path: string, text: string, key: string): [number, unknown] => {
    if (away) return [503, { error: 'temporarily_unavailable' }];
    const form = new URLSearchParams(text);
    if (path === '/tokens/self') return [200, { max_child_ttl: makes_keys ? 3600 : 0 }];
    if (path.startsWith('/sprites'))
      return live.has(key.replace('Bearer boxes', 'access'))
        ? [200, { sprites: [], next_continuation_token: null }]
        : [401, { error: 'authentication failed' }];
    if (path === '/agent/identity')
      return (JSON.parse(text) as { login_hint: string }).login_hint.includes('@')
        ? [
            200,
            {
              claim_token: 'claim',
              claim: {
                user_code: '123456',
                verification_uri: 'https://fly.io/claim',
                expires_in: 600,
                interval: 0,
              },
            },
          ]
        : [400, { error: 'invalid_request' }];
    if (path === '/oauth2/revoke') return [live.delete(form.get('token')!) ? 200 : 400, {}];
    if (form.get('claim_token') === 'claim')
      return approved
        ? [200, { ...login(), assertion_expires: '2027-03-25' }]
        : [400, { error: 'authorization_pending' }];
    return form.get('assertion') === 'identity' && !revoked_by_person
      ? [200, login()]
      : [400, { error: 'invalid_grant' }];
  };
  server = createServer((request, response) => {
    let text = '';
    request.on('data', (part) => (text += String(part)));
    request.on('end', () => {
      const [status, body] = answer(request.url!, text, request.headers.authorization ?? '');
      response.writeHead(status).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fly_address = address;
  sign_in = new FlySignIn({ address, boxes_address: address });
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

test('a sign-in waits for the person, renews, and leaves no login at Fly when it ends', async () => {
  const told = vi.spyOn(console, 'info').mockImplementation(() => {});
  await expect(sign_in.start('no address')).rejects.toThrow('did not accept this email address');
  const attempt = await sign_in.start('mira@example.com');
  expect(attempt).toMatchObject({ user_code: '123456', sign_in_url: 'https://fly.io/claim' });
  expect(await attempt.poll()).toEqual({ state: 'waiting' });
  approved = true;
  // Each link needs a key that this login makes. The person must hear now that it cannot.
  expect(await attempt.poll()).toMatchObject({
    state: 'failed',
    message: expect.stringContaining('cannot open a link'),
  });
  expect(live.size).toBe(0);
  makes_keys = true;
  const first = await attempt.poll();
  if (first.state !== 'approved') throw new Error(first.state);
  const next = await sign_in.renew(first.login);
  if (next.state !== 'renewed') throw new Error(next.state);
  expect(boxes_key(next.login)).toBe('boxes-3');
  // Fly says one time when the person must sign in again. The log keeps it, without the login.
  expect(told.mock.calls.flat().at(-1)).toBe(
    'Fly.io login renewed: assertion_expires "2027-03-25"',
  );
  expect(await sign_in.login_works(next.login)).toBe(true);
  expect(await sign_in.end_login(next.login)).toBe(true);
  expect(live.size).toBe(0);
  expect(await sign_in.login_works(next.login)).toBe(false);
});

test('only a clear answer of Fly ends a login', async () => {
  approved = makes_keys = true;
  // While the cloud is off, nothing goes to Fly.
  const off = fly_program({ task_count: () => 0, can_sign_in: () => false, sign_in });
  await expect(off.sign_in.start({ email: 'mira@example.com' })).rejects.toThrow('are off');
  const first = await (await sign_in.start('mira@example.com')).poll();
  if (first.state !== 'approved') throw new Error(first.state);
  away = true;
  expect(await sign_in.renew(first.login)).toEqual({ state: 'no_answer' });
  expect(await sign_in.login_works(first.login)).toBe(null);
  expect(await sign_in.end_login(first.login)).toBe(false);
  away = false;
  // Connections must hear a refused login, or it never renews one.
  const heard: boolean[] = [];
  const use: ConnectionOperations['use'] = async (_caller, _action, act) => {
    const acted = await act(first.login);
    heard.push(acted.signed_in);
    return { state: 'done', value: acted.signed_in ? acted.value : await acted.pass_on() };
  };
  const boxes = boxes_of_accounts({ use }, fly_address)('account');
  expect(await boxes.list()).toEqual([]);
  live.clear();
  await expect(boxes.list()).rejects.toMatchObject({ kind: 'login_ended' });
  expect(heard).toEqual([true, false]);
  revoked_by_person = true;
  expect(await sign_in.renew(first.login)).toEqual({ state: 'ended' });
});
