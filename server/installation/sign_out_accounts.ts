/** The accounts that a person added to a home sign out before the home goes. */
import { join } from 'node:path';
import { executor_link_socket_path } from '../core/http/executor_link.ts';
import type { ExecutorPaths } from '../executor/machine/configuration.ts';
import { login_folders_on_disk } from '../executor/machine/login_folders/delete.ts';
import { sign_out_added_accounts } from '../executor/machine/removal/sign_out.ts';
import { read_server_database } from '../executor/machine/server_move/old_servers.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../lifecycle/configuration.ts';
import type { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { OneShotChildren } from '../lifecycle/one_shot_children.ts';
import { create_worker_supervision_runtime } from '../worker_supervision/composition.ts';
import type { LeftThing } from './contracts.ts';
import { home_paths } from './home_work.ts';

const WHY_OPEN = {
  shared: 'Another home on this computer has the same account, so it stays signed in.',
  sign_out_failed:
    'Not sure. Its sign-out did not work, so its session can still be open. End the session on the website of the provider.',
  provider_not_told:
    'Its login is deleted. The provider can still list the login. End the session on the website of the provider.',
};
/** Returns each account whose login can still be open at the provider. */
export async function sign_out_accounts(
  root: string,
  environment: Readonly<NodeJS.ProcessEnv>,
  others: readonly ExecutorPaths[],
  { child_processes, signal }: { child_processes: ChildProcesses; signal: AbortSignal },
): Promise<LeftThing[]> {
  const data = join(root, 'data');
  const commands = new OneShotChildren(child_processes);
  const worker_supervision = create_worker_supervision_runtime({ one_shot_children: commands });
  try {
    const open = await sign_out_added_accounts({
      paths: home_paths(root),
      panels_server_url: executor_link_socket_path(join(data, 'planner.db')),
      environment,
      child_processes,
      worker_supervision,
      signal,
      shared: others.flatMap((other) => login_folders_on_disk(other.root)),
    });
    return open.map(({ program, account_id, because }) => {
      const name = read_server_database(data, (database) =>
        database.prepare('SELECT name FROM agent_accounts WHERE account_id=?').get(account_id),
      )?.name;
      return {
        what: `${program} account "${String(name ?? account_id)}"`,
        reason: WHY_OPEN[because],
      };
    });
  } finally {
    void worker_supervision
      .close({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS })
      .catch(() => {});
    await worker_supervision.shutdown_settled;
    commands.seal();
    await commands.settled();
  }
}
