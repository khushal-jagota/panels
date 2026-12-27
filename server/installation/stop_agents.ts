/** Turn off says "off" only after each agent of the stopped machine code is gone. */
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { read_server_database } from '../executor/machine/server_move/old_servers.ts';
import { ExecutorPaths } from '../executor/machine/configuration.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../lifecycle/configuration.ts';
import { OneShotChildren } from '../lifecycle/one_shot_children.ts';
import { create_worker_supervision_runtime } from '../worker_supervision/composition.ts';
import { reconcile } from '../worker_supervision/inspection.ts';
import type { ReconciliationRecord } from '../worker_supervision/contracts.ts';
import { AGENT_STOP_TIMEOUT_SECONDS } from './configuration.ts';

/** The machine code must be stopped. Returns the names of the agents that still run. */
export async function stop_agents(
  machine_root: string,
  home_root: string,
  signal: AbortSignal,
): Promise<string[]> {
  const commands = new OneShotChildren();
  const runtime = create_worker_supervision_runtime({ one_shot_children: commands });
  const records = join(new ExecutorPaths(machine_root).run, 'worker-processes');
  const until = performance.now() + AGENT_STOP_TIMEOUT_SECONDS * 1000;
  try {
    for (;;) {
      signal.throwIfAborted();
      const result = await reconcile(records, { runtime });
      // A sent kill is complete for the machine code, but its process can remain.
      const left = result.records.filter(
        (record) => !record.result.complete || record.result.remains,
      );
      if (left.length === 0) return [];
      if (performance.now() >= until) return left.map((record) => agent_name(home_root, record));
      await pause(1000, undefined, { signal });
    }
  } finally {
    void runtime
      .close({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS })
      .catch(() => {});
    await runtime.shutdown_settled;
    commands.seal();
    await commands.settled();
  }
}
function agent_name(home_root: string, { ticket_id, result }: ReconciliationRecord): string {
  const title =
    ticket_id &&
    read_server_database(join(home_root, 'data'), (database) =>
      database
        .prepare(
          'SELECT title FROM tickets WHERE id = ? UNION ALL SELECT title FROM managers WHERE id = ?',
        )
        .get(ticket_id, ticket_id),
    )?.title;
  return title ? `the agent of "${String(title)}"` : `an agent (${ticket_id ?? result.reason})`;
}
