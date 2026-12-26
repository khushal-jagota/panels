import { userInfo } from 'node:os';
import { shell_quote } from '../conversation/worker_unit/logic.ts';
import type { ReleaseExecution } from '../environments/release/contracts.ts';
import { HOME_SERVICE_OBSERVATION_TIMEOUT_SECONDS } from './configuration.ts';
import type { HomeInstallHost } from './contracts.ts';

/** Without lingering, systemd stops the services of a person who logs out. */
export async function turn_on_lingering(
  host: Pick<HomeInstallHost, 'command' | 'uid' | 'report_step'>,
  execution: ReleaseExecution,
  next_try: 'install' | 'move the server' = 'install',
): Promise<void> {
  const loginctl = (...args: string[]) =>
    host.command(['loginctl', ...args], execution, HOME_SERVICE_OBSERVATION_TIMEOUT_SECONDS, true);
  const lingers = async () => {
    const state = await loginctl('show-user', String(host.uid), '--property=Linger', '--value');
    return state.code === 0 && state.stdout.trim() === 'yes';
  };
  if (await lingers()) return;
  const { username } = userInfo();
  await loginctl('--no-ask-password', 'enable-linger', username);
  if (!(await lingers()))
    throw new Error(
      'This computer does not let Regular Staff run after you log out. Allow it with this ' +
        `command, then ${next_try} again: sudo loginctl enable-linger ${shell_quote(username)}`,
    );
  host.report_step?.(
    'Turned on a setting of this computer (lingering), so that Regular Staff keeps running ' +
      'after you log out.',
  );
}
