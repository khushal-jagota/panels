/** The programs of agents that Regular Staff installed in the machine account. */
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { move_folders, unmoved_folders } from '../../executor/machine/runtime/installation_move.ts';
import { INSTALLED_NAMES } from '../../installation/names.ts';

const NAME = INSTALLED_NAMES.agent_programs_folder;
/** `local` is `.local` in the home folder of the account. */
export const account_folder = (local: string, name: string) =>
  join(local, 'share', NAME.newest, name);

/** An earlier version on this machine, and an agent that runs, still find them at the old name. */
export function move_agent_programs(local: string): void {
  const folders = NAME.earlier.flatMap((earlier) =>
    ['backends', 'npm', 'installed-acp'].map((name) => ({
      from: join(local, 'share', earlier, name),
      to: account_folder(local, name),
    })),
  );
  const moves = unmoved_folders(folders);
  if (!moves.length) return;
  if (!existsSync(account_folder(local, '')))
    mkdirSync(account_folder(local, ''), { recursive: true, mode: 0o700 });
  move_folders(moves);
}
