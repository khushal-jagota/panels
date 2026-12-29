import { join } from 'node:path';
import { OWNERSHIP_FILE } from '../contracts.ts';
import type { WorkspaceMarker } from '../contracts.ts';
import { entry_stat, json } from './shared.ts';

/** The name and the folder of each further checkout that Regular Staff made for this Ticket. */
export async function further_checkouts(root: string): Promise<[string, string][]> {
  const path = join(root, OWNERSHIP_FILE);
  if (!(await entry_stat(path))?.isFile()) return [];
  const { further = {} } = await json<WorkspaceMarker>(path);
  const found: [string, string][] = [];
  for (const name of Object.keys(further).sort())
    if (await entry_stat(join(root, name))) found.push([name, join(root, name)]);
  return found;
}
