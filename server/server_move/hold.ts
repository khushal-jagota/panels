import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { remove_logins_after_move } from '../connections/home_files.ts';
import type { ServerMoveAttempt, ServerMoveHeldMarker } from './contracts.ts';
import {
  SERVER_MOVE_ATTEMPT_FILE,
  SERVER_MOVE_DIRECTORY,
  SERVER_MOVE_HELD_FILE,
} from './contracts.ts';

function read_json(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function read_held_marker(data_directory: string): ServerMoveHeldMarker | null {
  const value = read_json(join(data_directory, SERVER_MOVE_HELD_FILE)) as ServerMoveHeldMarker;
  if (value === null) return null;
  if (typeof value?.move_id !== 'string' || !value.move_id)
    throw new Error(`The held marker is invalid: ${SERVER_MOVE_HELD_FILE}`);
  return value;
}

export function startup_move_hold(data_directory: string): string | null {
  const held = read_held_marker(data_directory);
  if (held !== null) return held.move_id;
  const attempt = read_json(join(data_directory, SERVER_MOVE_ATTEMPT_FILE)) as ServerMoveAttempt;
  if (attempt === null) return null;
  return attempt?.phase === 'committing' && typeof attempt.move_id === 'string'
    ? attempt.move_id
    : null;
}

/**
 * A server that moved can stop before it deletes its copy, which holds secrets. A failure here
 * must not keep the server from its answers with the new address.
 */
export async function remove_copy_after_move(data_directory: string): Promise<void> {
  try {
    const attempt = read_json(join(data_directory, SERVER_MOVE_ATTEMPT_FILE)) as ServerMoveAttempt;
    if (typeof attempt?.move_id === 'string' && attempt.move_id)
      await rm(join(data_directory, SERVER_MOVE_DIRECTORY, attempt.move_id), {
        recursive: true,
        force: true,
      });
    await remove_logins_after_move(data_directory);
  } catch (error) {
    console.warn('The copy of the finished move could not be removed', error);
  }
}
