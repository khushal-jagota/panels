/** The pushed branches at GitHub, for the parts that have only the database of the home. */
import type { Database } from '../core/database/contracts.ts';
import type { HomeGitHubAccess } from './access.ts';

type BranchReader = Pick<HomeGitHubAccess, 'branch_heads'>;
const homes = new WeakMap<Database, BranchReader>();

export function bind_branch_reader(database: Database, reader: BranchReader): void {
  homes.set(database, reader);
}
/** Null when no connected account can answer. */
export async function branch_heads(
  database: Database,
  repository: string,
  starts: readonly string[],
): Promise<ReadonlyMap<string, string> | null> {
  return (await homes.get(database)?.branch_heads(repository, starts)) ?? null;
}
