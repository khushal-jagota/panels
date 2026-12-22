/** Only a new home has this file. It goes when the setup is finished, so an update never opens it. */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { HomeSetup, HomeSetupStep } from './contracts.ts';

const note_path = (db_path: string) => join(dirname(resolve(db_path)), 'unfinished_setup.json');

export function begin_home_setup(db_path: string): void {
  write_home_setup(db_path, 'agents');
}
export function write_home_setup(db_path: string, unfinished_step: HomeSetupStep): void {
  const setup: HomeSetup = { unfinished_step };
  writeFileSync(note_path(db_path), JSON.stringify(setup) + '\n', { mode: 0o600 });
}
export function read_home_setup(db_path: string): HomeSetup {
  try {
    return JSON.parse(readFileSync(note_path(db_path), 'utf8')) as HomeSetup;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { unfinished_step: null };
    throw error;
  }
}
export function finish_home_setup(db_path: string): void {
  rmSync(note_path(db_path), { force: true });
}
