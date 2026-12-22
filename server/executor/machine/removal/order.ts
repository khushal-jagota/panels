import { readFile } from 'node:fs/promises';
import { atomic_write_json } from '../../../environments/updates/attempts.ts';
import type { ExecutorPaths } from '../configuration.ts';

/** From now on this machine starts no agent, also after a restart. */
export async function order_removal(paths: ExecutorPaths, server_id: string): Promise<void> {
  atomic_write_json(paths.removal_order, { server_id });
}
/** The server that ordered it, or null. */
export async function removal_ordered(paths: ExecutorPaths): Promise<string | null> {
  try {
    const order = JSON.parse(await readFile(paths.removal_order, 'utf8')) as { server_id: string };
    return order.server_id;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
