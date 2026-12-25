import { expect, test } from 'vitest';
import type { BackendProbeEnvironment } from '../../conversation/snapshot/contracts.ts';
import type { ExecutorDriverHost, HomeSignInOnMachine } from '../core/executor.ts';
import { codex_executor } from './executor.ts';

// Risk: the card of a machine that borrows the sign-in tells a person to sign in on that machine.
test('with the sign-in of the home, nothing asks for a sign-in on the machine', async () => {
  let home_sign_in: HomeSignInOnMachine | undefined;
  const host = {
    environment: {},
    executable: '/bin/codex',
    home: '/nowhere',
    get home_sign_in() {
      return home_sign_in;
    },
  } as unknown as ExecutorDriverHost;
  const source = codex_executor.catalog(host, {} as never);
  expect(source.sign_in).toBeDefined();

  home_sign_in = {
    command: 'print',
    args: [],
    state: 'signed_out',
    check: async () => 'signed_out',
  };
  expect(source.sign_in).toBeUndefined();
  expect(await source.allowance_usage!.refresh()).toMatchObject({ outcome: 'unsupported' });
  const commands: string[] = [];
  const card = await source.status.probe({
    environment: {
      executable_path: () => '/bin/codex',
      run: async (argv: readonly string[]) => {
        commands.push(argv.slice(1).join(' '));
        return { exit_code: 0, standard_output: 'codex-cli 1.2.3', standard_error: '' };
      },
    } as unknown as BackendProbeEnvironment,
    refresh: true,
    discover_update_advisory: false,
    now: new Date(),
  });
  expect(commands).toEqual(['--version']);
  expect(card.identity).toMatchObject({ status: 'unauthenticated', login_command: null });
  expect(card.diagnoses.join(' ')).toContain('Sign in again at the home');
  expect(card.diagnoses.join(' ')).not.toContain('codex login');
});
