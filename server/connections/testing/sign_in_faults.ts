import timers from 'node:timers/promises';
import { syncBuiltinESMExports } from 'node:module';
import { expect, vi } from 'vitest';
import { Accounts } from '../accounts/index.ts';
import type { SignInState } from '../accounts/ways/contracts.ts';

/** Risk: one look that fails ends a sign-in with a short code, or nobody hears that it ended. */
export async function check_sign_in_faults(): Promise<void> {
  const real_delay = timers.setTimeout;
  timers.setTimeout = ((_time: number, ...rest: []) => real_delay(1, ...rest)) as never;
  syncBuiltinESMExports();
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  let now = 0;
  let looks = 0;
  let look: () => Promise<SignInState>;
  const accounts = new Accounts({
    now: () => now,
    service: () => ({ name: 'Invented', mcp_address: null, google: false }),
    database: { read: () => [] },
    client: { login: async () => Promise.reject(new Error('The connector is away.')) },
    cards: { shield_operation: async (work: () => Promise<unknown>) => await work() },
    ways: () => ({
      start: async () => ({
        started: { attempt_id: `sign-in-${looks}`, sign_in_url: '', expires_at: now + 10 },
        oauth_state: null,
        home_follows: true,
        poll: async () => (looks++, await look()),
      }),
    }),
  } as never);
  const start = async (): Promise<string> => {
    const request = { service: 'invented', account_id: null, mcp_address: null, client: null };
    const wanted = { ...request, setup_of: null, iphone_scheme: null };
    return (await accounts.start_sign_in(wanted, 'https://home.example')).attempt_id;
  };
  const fails = async (): Promise<never> => Promise.reject(new Error('one look failed'));
  try {
    // Only the home looks here, as after the User closed the app.
    look = fails;
    const refused = await start();
    await vi.waitFor(() => expect(looks).toBeGreaterThan(2));
    look = async () => ({ state: 'not_approved' });
    const before = looks;
    await vi.waitFor(() => expect(looks).toBeGreaterThan(before));
    look = fails;
    expect((await accounts.attempt(refused)).state).toBe('not_approved');

    const late = await start();
    now += 10;
    expect((await accounts.attempt(late)).state).toBe('timed_out');

    look = async () => ({ state: 'approved', login: { login_id: 'x' } as never });
    expect((await accounts.attempt(await start())).state).toBe('failed');
  } finally {
    warned.mockRestore();
    timers.setTimeout = real_delay;
    syncBuiltinESMExports();
  }
}
