/** Only a new home has this file. It goes when the setup is finished, so an update never opens it. */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { HomeSetup, HomeSetupStep } from './contracts.ts';

const note_path = (db_path: string) => join(dirname(resolve(db_path)), 'unfinished_setup.json');

interface UnfinishedSetup {
  readonly unfinished_step: HomeSetupStep;
  /** These Worker types got their agent from this setup, so they follow a new choice. */
  readonly types_with_chosen_agent: readonly string[];
}
function write_note(db_path: string, note: UnfinishedSetup): void {
  writeFileSync(note_path(db_path), JSON.stringify(note) + '\n', { mode: 0o600 });
}
function read_note(db_path: string): UnfinishedSetup | null {
  try {
    return JSON.parse(readFileSync(note_path(db_path), 'utf8')) as UnfinishedSetup;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
export function begin_home_setup(db_path: string): void {
  write_note(db_path, { unfinished_step: 'agents', types_with_chosen_agent: [] });
}
export function read_home_setup(db_path: string): HomeSetup {
  return { unfinished_step: read_note(db_path)?.unfinished_step ?? null };
}
/** On a finished home nothing changes: a page can stay open on another device. */
export function save_setup_step(db_path: string, unfinished_step: HomeSetupStep): void {
  const note = read_note(db_path);
  if (note) write_note(db_path, { ...note, unfinished_step });
}
export function read_types_with_chosen_agent(db_path: string): readonly string[] {
  return read_note(db_path)?.types_with_chosen_agent ?? [];
}
export function save_types_with_chosen_agent(db_path: string, types: readonly string[]): void {
  const note = read_note(db_path);
  if (note) write_note(db_path, { ...note, types_with_chosen_agent: types });
}
export function finish_home_setup(db_path: string): void {
  rmSync(note_path(db_path), { force: true });
}
