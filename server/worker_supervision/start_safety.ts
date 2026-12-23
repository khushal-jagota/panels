import { basename } from 'node:path';
import { INSPECTION_SECONDS } from './config.ts';
import type { WorkerSupervisionRuntime } from './runtime.ts';

export async function retry_inspection<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

export type Problem = { ticket_id: string | null; reason: string; record_path?: string };

export async function start_blockers(
  runtime: WorkerSupervisionRuntime,
  root: string,
  problems: readonly Problem[],
  legacy: readonly number[] = [],
): Promise<Problem[]> {
  const blockers = problems.filter((item) => item.ticket_id);
  const unknown = problems.filter((item) => item.ticket_id === null);
  if (!unknown.length && !legacy.length) return blockers;
  const tokens = new Set(
    unknown.flatMap((item) => (item.record_path ? [basename(item.record_path, '.json')] : [])),
  );
  try {
    const found = await retry_inspection(async () => {
      const deadline = runtime.clock() + INSPECTION_SECONDS;
      const table = await runtime.primitives.snapshot(deadline);
      const groups = new Map<string, { pid: number; tickets: Set<string> }>();
      for (const { pid, zombie } of table.values()) {
        if (zombie || pid === process.pid) continue;
        if (runtime.clock() >= deadline) throw new Error('Worker inspection deadline expired');
        const identity = runtime.primitives.worker_identity?.(
          pid,
          root,
          tokens,
          legacy.includes(pid),
        );
        if (!identity && !legacy.includes(pid)) continue;
        const key = identity?.token ?? String(pid);
        const group = groups.get(key) ?? { pid, tickets: new Set<string>() };
        if (identity?.ticket_id) group.tickets.add(identity.ticket_id);
        groups.set(key, group);
      }
      return groups;
    });
    for (const { pid, tickets } of found.values()) {
      if (!tickets.size)
        blockers.push({
          ticket_id: null,
          reason: `Cannot identify the Ticket of Worker PID ${pid}. Check this process on the machine and stop it if it is an old Worker. Then retry.`,
        });
      for (const ticket_id of tickets)
        blockers.push({
          ticket_id,
          reason: `Old Worker PID ${pid} is still running. Check it on the machine and retry after it stops.`,
        });
    }
  } catch {
    blockers.push({
      ticket_id: null,
      reason:
        'Cannot read the Worker process list after three attempts. Check process access on this machine and retry.',
    });
  }
  return blockers;
}
