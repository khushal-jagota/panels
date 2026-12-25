/** The real connector in this process, with an invented service in place of the network. */
import dns from 'node:dns/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnectorRuntime } from '@oomol-lab/open-connector';
import { expect, vi } from 'vitest';
import { Accounts } from '../accounts/index.ts';
import { NotTaken } from '../../core/http/not_taken.ts';
import { EarlyClock } from '../connector/early_clock.ts';
import { LOGIN_HEADER } from '../connector/messages.ts';
import { LoginTurns } from '../login_turns.ts';

const ADMIN = 'a'.repeat(40);
// Risk: a call sends a login that its renewal just ended, or the renewal saves a wrong end time or
// sends the request that only made the connector renew.
export async function check_early_renewal(): Promise<void> {
  const cleanups: (() => unknown)[] = [];
  try {
    await renew_between_calls(cleanups);
    await renew_only_what_a_machine_needs();
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
}
/** A renewal waits for the running call, new calls wait for it, and it sends only its own request. */
async function renew_between_calls(cleanups: (() => unknown)[]): Promise<void> {
  const real_now = Date.now;
  const real_lookup = dns.lookup;
  const real_fetch = globalThis.fetch;
  cleanups.push(() => {
    Date.now = real_now;
    dns.lookup = real_lookup;
    globalThis.fetch = real_fetch;
    syncBuiltinESMExports();
  });
  dns.lookup = (async () => [{ address: '93.184.216.34', family: 4 }]) as never;
  syncBuiltinESMExports();
  const sent: string[] = [];
  const first_call = Promise.withResolvers<void>();
  const token_answer = Promise.withResolvers<void>();
  const turns = new LoginTurns();
  const clock = new EarlyClock();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    clock.request_leaves();
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('token')) {
      sent.push('token');
      await token_answer.promise;
      return Response.json({ access_token: 'new', refresh_token: 'r2', expires_in: 3600 });
    }
    sent.push(new Headers(init?.headers).get('authorization')!);
    if (sent.length === 1) await first_call.promise;
    return Response.json({ id: 'me' });
  }) as typeof fetch;

  const directory = mkdtempSync(join(tmpdir(), 'login-turns-'));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const start = () =>
    createConnectorRuntime({
      dataDir: directory,
      publicOrigin: 'http://localhost',
      adminToken: ADMIN,
      runtimeToken: ADMIN,
      providerHttpDispatch: {
        beforeAttempt: ({ context }) =>
          clock.may_send(context.operation) ? { allow: true } : { allow: false },
      },
    });
  await (await start()).close();
  const ends_at = Date.now() + 20 * 60_000;
  const open = () => {
    const store = new DatabaseSync(join(directory, 'connect.sqlite'));
    cleanups.push(() => store.isOpen && store.close());
    return store;
  };
  const store = open();
  store
    .prepare(
      'INSERT INTO connections (id,revision,service,connection_name,value,updated_at) VALUES (?,?,?,?,?,?)',
    )
    .run(
      'login',
      'r1',
      'airtable',
      'default',
      JSON.stringify({
        authType: 'oauth2',
        accessToken: 'old',
        tokenType: 'Bearer',
        refreshToken: 'r1',
        expiresAt: new Date(ends_at).toISOString(),
        profile: { accountId: 'a', displayName: 'A', grantedScopes: [] },
        metadata: { oauthClientConfig: { clientId: 'c', clientSecret: 's' }, expires_in: 3600 },
      }),
      new Date().toISOString(),
    );
  store.close();
  const runtime = await start();
  cleanups.push(() => runtime.close());
  const request = () =>
    runtime.fetch(
      new Request('http://localhost/v1/proxy/airtable', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ADMIN}`,
          'content-type': 'application/json',
          [LOGIN_HEADER]: 'login',
        },
        body: JSON.stringify({ method: 'GET', endpoint: '/v0/meta/whoami' }),
      }),
    );

  const first = turns.call('login', request);
  await vi.waitFor(() => expect(sent).toEqual(['Bearer old']));
  const renewal = turns.renew('login', () => clock.renew(ends_at, request));
  const later = turns.call('login', request);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(sent).toEqual(['Bearer old']);
  first_call.resolve();
  await vi.waitFor(() => expect(sent).toEqual(['Bearer old', 'token']));
  token_answer.resolve();
  expect((await first).status).toBe(200);
  expect((await renewal)!.status).toBe(429);
  expect((await later).status).toBe(200);
  expect(sent).toEqual(['Bearer old', 'token', 'Bearer new']);
  const saved = open();
  const { value } = saved.prepare('SELECT value FROM connections').get() as { value: string };
  saved.close();
  const left = Date.parse((JSON.parse(value) as { expiresAt: string }).expiresAt) - real_now();
  expect(left).toBeGreaterThan(59 * 60_000);
  expect(left).toBeLessThan(61 * 60_000);
}

/** Risk: the home ends logins that no other machine has, or a machine gets one that ends soon. */
async function renew_only_what_a_machine_needs(): Promise<void> {
  const hour = 60 * 60_000;
  const left = { fresh: 0.6 * hour, half_gone: 0.4 * hour, at_home_only: 0.1 * hour };
  const renewed: string[] = [];
  let closed = true;
  const rows = Object.keys(left).map((id) => ({
    account_id: id,
    connector_id: id,
    state: 'active',
  }));
  const accounts = new Accounts({
    database: { read: () => rows },
    now: () => 0,
    renewable_logins: () =>
      new Map(Object.entries(left).map(([id, ends_at]) => [id, { ends_at, lifetime: hour }])),
    client: { renew: async (_service: string, login: string) => void renewed.push(login) },
    logins: { heard: async () => {} },
    cards: {
      shield_operation: async (work: () => Promise<unknown>) => {
        if (closed) throw new NotTaken('closed', 'update_in_progress');
        return await work();
      },
    },
  } as never);
  // Risk: the home renews a login that a move already copied, and the new home has a dead one.
  await accounts.renew_early(new Set(['fresh', 'half_gone']));
  expect(renewed).toEqual([]);
  closed = false;
  await accounts.renew_early(new Set(['fresh', 'half_gone']));
  expect(renewed).toEqual(['half_gone']);
}
