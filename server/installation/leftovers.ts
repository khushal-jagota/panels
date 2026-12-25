/**
 * The hidden folder that an installer unpacks into, next to the home, and the removal of those
 * that a stopped installer left.
 */
import { lstatSync, readdirSync } from 'node:fs';
import { uptime } from 'node:os';
import { join } from 'node:path';
import type { ReleaseExecution } from '../environments/release/contracts.ts';
import { assert_release_execution } from '../environments/release/process.ts';
import { remove_root } from './unfinished.ts';

const HIDDEN_FOLDER = '.panels-home-admission-';

/** For `mkdtemp`, which adds six characters. The name says which process made the folder. */
export const hidden_folder_prefix = () => `${HIDDEN_FOLDER}${process.pid}-`;

/** One of another account counts too. */
export function process_runs(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** `isLeftover` in desktop/src/this_computer/package.ts has the same rule. */
function is_leftover(parent: string, name: string): boolean {
  const info = lstatSync(join(parent, name));
  if (!info.isDirectory() || info.uid !== process.getuid!()) return false;
  const maker = /^([1-9]\d*)-[A-Za-z0-9]{6}$/.exec(name.slice(HIDDEN_FOLDER.length))?.[1];
  // Only an older version made a folder that names no process.
  return maker ? !process_runs(Number(maker)) : info.mtimeMs < Date.now() - uptime() * 1000;
}

/** A folder that cannot go does not stop the install. */
export function remove_leftovers(parent: string, execution: ReleaseExecution): void {
  let names: string[] = [];
  try {
    names = readdirSync(parent).filter((name) => name.startsWith(HIDDEN_FOLDER));
  } catch {
    // The installer can write in a folder that it cannot list.
  }
  for (const name of names) {
    try {
      if (is_leftover(parent, name)) remove_root(join(parent, name), execution);
    } catch {
      // An app can remove the same folder now.
      assert_release_execution(execution);
    }
  }
}
