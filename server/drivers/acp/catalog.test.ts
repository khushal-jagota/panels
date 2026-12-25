import { expect, test, vi } from 'vitest';
import type { StatusProbeContext } from '../core/status.ts';
import { copilot_driver } from '../copilot/driver.ts';
import { grok_build_driver } from '../grok_build/driver.ts';
import { create_catalog } from './catalog.ts';

const time_limit = () => new DOMException('/private/token', 'TimeoutError');
const cancel = () => new DOMException('/private/token', 'AbortError');
type Stop = 'own limit' | 'app limit' | 'app cancel' | 'custody cancel' | 'shutdown';

// Risk: a caller's time limit left an empty model list with no reason, and a cancelled read could
// blame the agent. A machine that borrows its key must not name a sign-in of its own. The service tests hold the same signals, but their fake catalogs give no diagnosis.
test('only a time limit that comes first explains an empty model list', async () => {
  const read = async (...stops: Stop[]) => {
    const own = new AbortController();
    const app = new AbortController();
    const custody = new AbortController();
    const limit = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(own.signal);
    const entered = Promise.withResolvers<void>();
    const { status, shutdown } = create_catalog(
      {
        driver: grok_build_driver,
        launch_args: [],
        environment: (_environment, _cwd, signal) =>
          new Promise((_resolve, reject) => {
            signal!.addEventListener('abort', () => reject(new Error('/private/token')));
            entered.resolve();
          }),
        read_models: () => Promise.reject(new Error('unexpected launch')),
      },
      { environment: {}, child_processes: null as never },
      {
        probe: (run) => run(custody.signal),
        retain: (error) => error,
        log: () => {},
        stop_options: () => undefined,
      },
    );
    const card = status.probe({
      environment: {
        executable_path: () => '/private/grok',
        run: async () => ({ exit_code: 0, standard_output: '9.9.9', standard_error: '' }),
      },
      signal: app.signal,
    } as unknown as StatusProbeContext);
    await entered.promise;
    const closing: Promise<void>[] = [];
    for (const stop of stops)
      if (stop === 'own limit') own.abort(time_limit());
      else if (stop === 'app limit') app.abort(time_limit());
      else if (stop === 'app cancel') app.abort(cancel());
      else if (stop === 'custody cancel') custody.abort(cancel());
      else closing.push(shutdown());
    const result = await card;
    const { diagnoses, available_models, models_complete } = result;
    expect(result.models_failed === true).toBe(stops[0]?.endsWith('limit'));
    await Promise.all(closing);
    limit.mockRestore();
    expect({ available_models, models_complete }).toEqual({
      available_models: [],
      models_complete: false,
    });
    return diagnoses;
  };
  const warning = ['Grok Build could not list models. Grok Build did not respond in time.'];
  expect(await read('own limit')).toEqual(warning);
  expect(await read('app limit')).toEqual(warning);
  for (const stop of ['app cancel', 'custody cancel', 'shutdown'] as const) {
    expect(await read(stop), stop).toEqual([]);
    expect(await read(stop, 'own limit'), stop).toEqual([]);
    expect(await read('own limit', stop), stop).toEqual(warning);
  }
  expect(await read('custody cancel', 'app limit')).toEqual([]);
  expect(await read('app limit', 'custody cancel')).toEqual(warning);

  // Without a key at the home, the card starts no agent and sends the person to the home.
  const borrowed = await create_catalog(
    {
      driver: copilot_driver,
      launch_args: [],
      environment: () => Promise.reject(new Error('unexpected launch')),
    },
    {
      environment: {},
      child_processes: null as never,
      home_sign_in: {
        command: 'print',
        args: [],
        state: 'signed_out',
        check: async () => 'signed_out',
        secret: async () => null,
      },
    },
  ).status.probe({
    environment: {
      executable_path: () => '/private/copilot',
      run: async () => ({ exit_code: 0, standard_output: '9.9.9', standard_error: '' }),
    },
  } as unknown as StatusProbeContext);
  expect(borrowed.identity).toMatchObject({ status: 'unauthenticated', login_command: null });
  expect(borrowed.diagnoses.join(' ')).toContain('Put a new key in at the home');
  expect(borrowed.diagnoses.join(' ')).not.toContain('copilot login');
});
