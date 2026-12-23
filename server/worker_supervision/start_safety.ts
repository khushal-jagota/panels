import { setTimeout as pause } from 'node:timers/promises';
import { failure_detail } from '../executor/machine/failure_detail.ts';
import { basename, join } from 'node:path';
import { INSPECTION_SECONDS } from './config.ts';
import type { WorkerSupervisionRuntime } from './runtime.ts';

export async function retry_inspection<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (attempt === 3) throw error;
      await pause(attempt === 1 ? 50 : 150);
    }
  }
}

export type Problem = {
  ticket_id: string | null;
  reason: string;
  record_path?: string;
  agent_key?: string;
};

export async function start_blockers(
  runtime: WorkerSupervisionRuntime,
  root: string,
  problems: readonly Problem[],
  legacy: readonly number[] = [],
): Promise<Problem[]> {
  const blockers = problems.filter((item) => item.ticket_id);
  const unknown = problems.filter((item) => !item.ticket_id);
  if (!unknown.length && !legacy.length) return blockers;
  const tokens = new Set(
    unknown.flatMap((item) => (item.record_path ? [basename(item.record_path, '.json')] : [])),
  );
  try {
    const found = await retry_inspection(async () => {
      const deadline = runtime.clock() + INSPECTION_SECONDS;
      const table = await runtime.primitives.snapshot(deadline);
      // A supervised child without group custody still has its exact launch identity.
      const recorded = new Map<string, string>();
      for (const { ticket_id, child_id, incarnation } of runtime.record_tickets.values())
        if (child_id && incarnation)
          recorded.set(JSON.stringify([incarnation, child_id]), ticket_id);
      const groups = new Map<string, { pid: number; tickets: Set<string>; agents: Set<string> }>();
      const jobs = runtime.jobs;
      if (jobs?.running_pid) {
        for (const token of tokens) {
          if (!/^[a-f0-9]{32}$/.test(token)) continue;
          const pid = await jobs.running_pid(jobs.identity(root, token), deadline);
          if (pid !== null) groups.set(token, { pid, tickets: new Set(), agents: new Set() });
        }
      }
      for (const { pid, zombie } of table.values()) {
        if (zombie || pid === process.pid) continue;
        if (runtime.clock() >= deadline) throw new Error('Worker inspection deadline expired');
        if (!runtime.primitives.worker_identity)
          throw new Error('Worker identity inspection unavailable');
        const identity = runtime.primitives.worker_identity(
          pid,
          root,
          tokens,
          legacy.includes(pid),
        );
        if (!identity && !legacy.includes(pid)) continue;
        const token = identity?.token;
        if (!legacy.includes(pid) && !(token && tokens.has(token))) {
          if (token && runtime.record_tickets.has(join(root, token + '.json'))) continue;
          if (
            identity?.child_id &&
            identity.incarnation &&
            identity.ticket_id &&
            recorded.get(JSON.stringify([identity.incarnation, identity.child_id])) ===
              identity.ticket_id
          )
            continue;
        }
        const key = token ?? String(pid);
        const group = groups.get(key) ?? {
          pid,
          tickets: new Set<string>(),
          agents: new Set<string>(),
        };
        if (identity?.agent_key) group.agents.add(identity.agent_key);
        if (identity?.ticket_id) group.tickets.add(identity.ticket_id);
        groups.set(key, group);
      }
      return groups;
    });
    for (const { pid, tickets, agents } of found.values()) {
      for (const agent_key of agents)
        blockers.push({
          ticket_id: '',
          agent_key,
          reason: `Previous agent PID ${pid} is still running. Check this process and retry after it stops.`,
        });
      if (!tickets.size && !agents.size)
        blockers.push({
          ticket_id: null,
          reason: `Cannot identify the agent running as PID ${pid}. Check this process on the machine and stop it if it is an old agent. Then retry.`,
        });
      for (const ticket_id of tickets)
        blockers.push({
          ticket_id,
          reason: `Old Worker PID ${pid} is still running. Check it on the machine and retry after it stops.`,
        });
    }
  } catch (error) {
    const reason = `Cannot read the Worker process list after three attempts. ${failure_detail(error)}. Check process access on this machine and retry.`;
    console.warn(reason);
    blockers.push({ ticket_id: null, reason });
  }
  return blockers;
}
