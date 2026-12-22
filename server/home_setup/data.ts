/** Only a new home has this file. It goes with the first conversation, so an update never opens it. */
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { HomeSetup, HomeSetupStep } from './contracts.ts';

const note_path = (db_path: string) => join(dirname(resolve(db_path)), 'unfinished_setup.json');

export interface SetupNote {
  /** Null: the setup is finished, and The Boss has no conversation yet. */
  readonly unfinished_step: HomeSetupStep | null;
  /** These Worker types got their agent from this setup, so they follow a new choice. */
  readonly types_with_chosen_agent: readonly string[];
  readonly first_task?: HeldTask;
}
export interface HeldTask {
  readonly text: string;
  readonly message_id: string;
  readonly failed_starts: number;
}
function write_note(db_path: string, note: SetupNote): void {
  const path = note_path(db_path);
  writeFileSync(path + '.new', JSON.stringify(note) + '\n', { mode: 0o600 });
  renameSync(path + '.new', path);
}
export function read_note(db_path: string): SetupNote | null {
  try {
    return JSON.parse(readFileSync(note_path(db_path), 'utf8')) as SetupNote;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    // A home must open, with or without its setup.
    console.error('the note of the setup cannot be read', error);
    return null;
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
  if (note?.unfinished_step) write_note(db_path, { ...note, unfinished_step });
}
export function read_types_with_chosen_agent(db_path: string): readonly string[] {
  return read_note(db_path)?.types_with_chosen_agent ?? [];
}
export function save_types_with_chosen_agent(db_path: string, types: readonly string[]): void {
  const note = read_note(db_path);
  if (note) write_note(db_path, { ...note, types_with_chosen_agent: types });
}
export function finish_home_setup(db_path: string, first_task: string | null): void {
  const note = read_note(db_path);
  if (!note?.unfinished_step) return;
  write_note(db_path, {
    ...note,
    unfinished_step: null,
    ...(first_task === null ? {} : { first_task: held(first_task) }),
  });
}
const held = (text: string, failed_starts = 0): HeldTask => ({
  text,
  message_id: 'first_task_' + randomUUID(),
  failed_starts,
});
export function hold_first_task_again(db_path: string, text: string, failed_starts: number): void {
  const note = read_note(db_path);
  if (note) write_note(db_path, { ...note, first_task: held(text, failed_starts) });
}
/** Another agent gets its own tries. */
export function forget_failed_starts(db_path: string): void {
  const note = read_note(db_path);
  if (note?.first_task)
    write_note(db_path, { ...note, first_task: { ...note.first_task, failed_starts: 0 } });
}
export function remove_home_setup(db_path: string): void {
  rmSync(note_path(db_path), { force: true });
}
