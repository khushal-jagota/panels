// A home that moves to its new folder is off for that time. If the move cannot end, only this app can say so.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { HomeMoveState } from '../bridge';
import { INSTALLED_NAMES } from '../installation_names';

/** The longest move, as `FOLDER_MOVE_SECONDS` in the server says it. */
const MOVE_MILLISECONDS = 10 * 60_000;

/** Null while no home in this account moves. `account` is the home folder of the account. */
export function homeMoveHere(account = homedir(), now = Date.now()): HomeMoveState | null {
  const folders = process.platform === 'darwin' ? INSTALLED_NAMES.mac_home_folder : INSTALLED_NAMES.linux_home_folder;
  const root = join(account, folders.newest);
  const name = basename(root);
  if (!existsSync(dirname(root))) return null;
  for (const entry of readdirSync(dirname(root))) {
    if (!entry.startsWith(name) || !/^(-\d+)?\.move$/.test(entry.slice(name.length))) continue;
    const list = join(dirname(root), entry, 'move.json');
    const report = join(dirname(root), entry, 'report.txt');
    try {
      if (JSON.parse(readFileSync(list, 'utf8')).result !== null) continue;
      // The first line of this move. The program writes the list again and again.
      const lines = readFileSync(report, 'utf8').split('\n').filter(line => line.includes(' moves from '));
      const started = Date.parse(lines.at(-1)?.split(' ')[0] ?? '') || statSync(list).mtimeMs;
      return now - started < MOVE_MILLISECONDS ? { state: 'moves' } : { state: 'stopped', report };
    } catch {
      continue;
    }
  }
  return null;
}
