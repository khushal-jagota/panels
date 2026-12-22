import { readFile } from 'node:fs/promises';
import { atomic_write_json } from '../../../environments/updates/attempts.ts';
import type { ExecutorPaths } from '../configuration.ts';

/** Every path that the erase can delete, as the search left it. Nothing is looked up again. */
export interface ErasePlan {
  readonly start_file: string | null;
  /** The start file of a first home on a Mac is a link into the folder of that home. */
  readonly start_file_target: string | null;
  readonly servers: readonly { readonly root: string; readonly service: string | null }[];
  readonly scratch: readonly string[];
  /** The programs. They go last, because a restart in the middle needs them. */
  readonly programs: readonly string[];
}
export interface RemovalOrder {
  /** The server that ordered it. */
  readonly server_id: string;
  /** Nothing was found that only this machine has. A half-deleted folder cannot be judged again. */
  readonly erasing?: ErasePlan;
}
/** From now on this machine starts no agent, also after a restart. */
export async function order_removal(paths: ExecutorPaths, order: RemovalOrder): Promise<void> {
  atomic_write_json(paths.removal_order, { ...order });
}
export async function removal_order(paths: ExecutorPaths): Promise<RemovalOrder | null> {
  try {
    return JSON.parse(await readFile(paths.removal_order, 'utf8')) as RemovalOrder;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
