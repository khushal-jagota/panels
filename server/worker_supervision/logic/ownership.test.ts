import { expect, test } from 'vitest';
import type { WorkerProcess, WorkerProcessRecord } from '../contracts.ts';
import { index_processes } from '../observation.ts';
import { retirement_process_scope } from './ownership.ts';

// Risk: a tool that the agent started in its session outlives the agent, and a stop misses it.
// Gap: the other supervision tests keep the leader alive, or prove an empty session.
test('a stop also finds a process that a dead agent left in its session', () => {
  const root: WorkerProcess = {
    pid: 42,
    birth: '123',
    parent: 1,
    group: 42,
    session: 42,
    zombie: false,
  };
  const orphan = { ...root, pid: 43, birth: '456', group: 43 };
  const record = { root, processes: [root], isolated: true } as unknown as WorkerProcessRecord;
  const scope = (...running: WorkerProcess[]) => {
    const stable = new Map(running.map((process) => [process.pid, process]));
    const indexes = index_processes(stable);
    return retirement_process_scope(
      record,
      { stable, ...indexes, latest_sessions: indexes.sessions },
      true,
    ).map((process) => process.pid);
  };
  expect(scope(orphan)).toContain(43);
  // Another process took the leader's PID, so the session is not the agent's.
  expect(scope({ ...root, birth: '999' }, orphan)).not.toContain(43);
});
