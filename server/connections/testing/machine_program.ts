/** The commands of an agent on a machine: the real CLI, socket and gateway, with an invented home. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import type { CommandResult } from '../../cli/contracts.ts';
import { run } from '../../cli/main.ts';
import type { GatewayOptions } from '../../executor/machine/ipc/contracts.ts';
import { AgentGateway } from '../../executor/machine/ipc/gateway.ts';
import { monotonic_seconds } from '../../lifecycle/configuration.ts';

export async function on_a_machine(
  { client, connections }: Pick<GatewayOptions, 'client' | 'connections'>,
  work: (command: (...words: string[]) => Promise<CommandResult>) => Promise<void>,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'program-'));
  const failures: Error[] = [];
  const gateway = new AgentGateway({
    client,
    connections,
    runner: {
      admission_stopped: false,
      authenticate: () => ({
        reference: { executor_incarnation: 'inc', child_id: 'child', conversation_id: 'agent' },
        active_turn: null,
        owner: { kind: 'ticket', id: 't_one' },
      }),
    } as unknown as GatewayOptions['runner'],
    outbox: {} as GatewayOptions['outbox'],
    presence: {} as GatewayOptions['presence'],
    request_exit() {},
    async settle_catalogs() {},
    on_failure: (error) => void failures.push(error),
  });
  const environment = {
    PLAN_EXECUTOR_ROOT: root,
    PLAN_EXECUTOR_CHILD_ID: 'child',
    PLAN_EXECUTOR_CAPABILITY: 'invented',
  };
  try {
    await gateway.start(join(root, 'run', 'executor.sock'));
    await work((...words) => run(words, environment, async () => Buffer.from('{}')));
    expect(failures).toEqual([]);
  } finally {
    // A failure is told above, and this rejects with the same one.
    await gateway.stop({ deadline: monotonic_seconds() + 5 }).catch(() => {});
    rmSync(root, { recursive: true, force: true });
  }
}
