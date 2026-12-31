// A home that moves to its new folder is off for that time. If the move cannot end, only this app can say so.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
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
      const lines = readFileSync(report, 'utf8').trim().split('\n');
      // The report also has the earlier moves. Each one ended with this line.
      const first = lines[lines.findLastIndex(line => line.includes(' works at its ')) + 1];
      const started = Date.parse(first?.split(' ')[0] ?? '') || statSync(list).mtimeMs;
      return now - started < MOVE_MILLISECONDS ? { state: 'moves' } : { state: 'stopped', report };
    } catch {
      continue;
    }
  }
  return null;
}

type Run = (file: string, args: string[]) => Promise<unknown>;
const execute: Run = (file, args) => promisify(execFile)(file, args, { timeout: 30_000 });
/** The move is a service of its own that goes on where it stopped. A start does nothing while it runs. */
export async function continueHomeMove(account = homedir(), run = execute): Promise<void> {
  const name = INSTALLED_NAMES.home_move_service.newest;
  if (process.platform !== 'darwin') {
    await run('/usr/bin/systemctl', ['--user', 'start', '--no-block', name + '.service']);
    return;
  }
  const domain = `gui/${process.getuid!()}`;
  try {
    await run('/bin/launchctl', ['kickstart', `${domain}/${name}`]);
  } catch {
    // After a failed start, macOS does not know the job until the next sign-in.
    await run('/bin/launchctl', ['bootstrap', domain, join(account, 'Library/LaunchAgents', name + '.plist')]);
  }
}
