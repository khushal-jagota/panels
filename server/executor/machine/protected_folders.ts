import { opendir } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { MAC_FOLDER_REFUSED_REASON } from '../../conversation/backends/safe_failures.ts';
import type { MacFolder } from '../../shared/connections.ts';
import { path_is_within } from '../../core/path_containment.ts';

export const PROTECTED_FOLDERS = ['Desktop', 'Documents', 'Downloads'] as const;
/** macOS can wait a long time for the answer of the person. The start goes on without it. */
const ANSWER_MS = 10_000;
/** The folders that macOS refused since this program started, with the path that it refused. */
const refused = new Map<string, string>();

async function opens(path: string, open_folder = opendir): Promise<boolean> {
  try {
    const folder = await open_folder(path);
    await folder.read().finally(() => folder.close());
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'EPERM';
  }
}
/** Opens a working folder before its agent does, so that a refusal has a reason that a person can read. */
export async function open_working_folder(
  path: string,
  home: string,
  platform = process.platform,
  open_folder = opendir,
): Promise<void> {
  const name = PROTECTED_FOLDERS.find((folder) => path_is_within(join(home, folder), path));
  if (platform !== 'darwin' || !name) return;
  const answer = opens(path, open_folder).then((open) => {
    if (open) refused.delete(name);
    else refused.set(name, path);
    return open;
  });
  if ((await Promise.race([answer, sleep(ANSWER_MS, true, { ref: false })])) === false)
    throw new Error(MAC_FOLDER_REFUSED_REASON);
}
/** After a refusal macOS asks no more, so this look shows no question on the Mac. */
export async function refused_folders(updates: string): Promise<MacFolder[]> {
  if (!refused.size || !has_new_name(updates)) return [];
  return Promise.all(
    [...refused].map(async ([name, path]) => ({ name, allowed: await opens(path) })),
  );
}
/** An update of this Mac changed the identity that macOS gives the rights to. */
function has_new_name(updates: string): boolean {
  const receipts = join(updates, 'launcher-receipts');
  try {
    return readdirSync(receipts).some(
      (file) =>
        (
          JSON.parse(readFileSync(join(receipts, file), 'utf8')) as {
            signing_requirement_changed?: boolean;
          }
        ).signing_requirement_changed === true,
    );
  } catch {
    return false;
  }
}
