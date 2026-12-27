import { randomUUID } from 'node:crypto';
import {
  constants,
  lstatSync,
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
  openSync,
  closeSync,
  fstatSync,
} from 'node:fs';
import { lstat, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { flock } from '../../core/locks/flock.ts';
import { git as shared_git } from '../../environments/ticket_scratch/collect.ts';
import { OWNERSHIP_FILE, TICKET_ID_PATTERN } from '../contracts.ts';
import { GIT_MISSING } from '../start_failures.ts';
import { LOGS_DIRECTORY } from '../../agent_homes/agent_home.ts';
import { ARRIVING } from '../../executor/logic/arrival_names.ts';
import { ARTIFACTS_DIRECTORY, workspace_machine_marker } from '../../files/logic/ticket_folder.ts';
import type { WorkspaceOptions, WorkspaceIdentity, WorkspaceMarker } from '../contracts.ts';
export const ticket_match = new RegExp(`^(${TICKET_ID_PATTERN})(?:-|$)`);
export const ticket_mentions = new RegExp(`${TICKET_ID_PATTERN}(?![a-z0-9])`, 'g');
export const token = () => randomUUID().replaceAll('-', '');
export function missing(error: unknown): boolean {
  return (
    error instanceof Error && 'code' in error && ['ENOENT', 'ENOTDIR'].includes(String(error.code))
  );
}
export function stat_sync(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}
export async function entry_stat(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}
export function uuid(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^(?:[0-9a-fA-F]{32}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/.test(
      value,
    )
  )
    throw new Error('Invalid workspace identity');
  return value.replaceAll('-', '').toLowerCase();
}
export function write_json_sync(path: string, value: unknown): void {
  const temporary = path + `.${token()}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n');
  renameSync(temporary, path);
}
export async function write_json(path: string, value: unknown): Promise<void> {
  const temporary = path + `.${token()}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n');
  await rename(temporary, path);
}
const asked_first = (path: string): boolean => {
  try {
    return (
      (JSON.parse(readFileSync(path, 'utf8')) as Partial<WorkspaceMarker>).asked_first === true
    );
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
};
/** An agent can ask first from the middle of a preparation that read its marker before. */
export function write_marker(path: string, marker: Partial<WorkspaceMarker>): void {
  write_json_sync(path, asked_first(path) ? { ...marker, asked_first: true } : marker);
}
export function note_asks_first(ticket_folder: string): void {
  const path = join(ticket_folder, OWNERSHIP_FILE);
  if (stat_sync(path)?.isFile() && !asked_first(path))
    write_json_sync(path, { ...JSON.parse(readFileSync(path, 'utf8')), asked_first: true });
}
/** These come from another computer with the Ticket, and the marker does not. */
const TRAVELS = new Set([ARTIFACTS_DIRECTORY, LOGS_DIRECTORY, ARRIVING]);
/** Without a marker nobody knows whether an agent that asks first worked here. */
async function takes_copied_settings(path: string): Promise<boolean> {
  let known = false;
  for (let folder = resolve(path); ; folder = dirname(folder)) {
    const marker = join(folder, OWNERSHIP_FILE);
    if (await entry_stat(marker)) {
      known = true;
      if (TRAVELS.has(relative(folder, resolve(path)).split(sep)[0]!)) return true;
      try {
        if ((await json<WorkspaceMarker>(marker)).asked_first) return true;
      } catch {
        return true;
      }
    }
    if (dirname(folder) === folder) return !known;
  }
}
export async function json<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}
export function admit(path: string, options: WorkspaceOptions): string {
  options.signal?.throwIfAborted();
  const absolute = resolve(path);
  return options.admit_path?.(absolute) ?? absolute;
}
export async function git(
  path: string,
  args: readonly string[],
  options: WorkspaceOptions = {},
  input?: string,
) {
  const timeout = AbortSignal.timeout(
    // A switch in a partial clone downloads the files.
    (args[0] === 'worktree' && args[1] === 'add') ||
      ['clone', 'fetch', 'clean', 'switch'].includes(args[0]!)
      ? 30 * 60 * 1000
      : 60 * 1000,
  );
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const environment = {
    ...(options.git_execution?.environment ?? process.env),
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
  };
  // The shared child owner strips inherited Git overrides; explicit flags survive that filter.
  const result = await shared_git(
    path,
    ['-c', 'core.askPass=', ...args],
    {
      ...options,
      checkout_asks_first:
        options.checkout_asks_first ?? (await takes_copied_settings(options.ticket_folder ?? path)),
      signal,
      git_execution: options.git_execution ? { ...options.git_execution, environment } : undefined,
    },
    input,
  ).catch((error: unknown) => {
    // The folder goes in as an argument, so only the program itself can be the missing file.
    throw missing(error) ? new Error(GIT_MISSING, { cause: error }) : error;
  });
  // A Mac without Apple's tools has a `git` that only offers to install them.
  if (
    result.returncode &&
    /^(?:xcode-select|xcrun): .*(?:developer tools|developer path)/im.test(result.stderr)
  )
    throw new Error(GIT_MISSING);
  return result;
}
export function read_workspace_machine(tickets_root: string): string {
  const marker = workspace_machine_marker(tickets_root);
  if (!stat_sync(marker)?.isFile()) throw new Error('Missing workspace machine identity');
  return uuid(readFileSync(marker, 'utf8').trim());
}
export function read_workspace_identity(
  ticket_root: string,
  expected_ticket?: string,
): WorkspaceIdentity {
  if (stat_sync(ticket_root)?.isSymbolicLink() || stat_sync(dirname(ticket_root))?.isSymbolicLink())
    throw new Error('Ticket workspace must not be a symlink');
  const marker = join(ticket_root, OWNERSHIP_FILE);
  if (stat_sync(marker)?.isSymbolicLink())
    throw new Error('Ticket ownership must not be a symlink');
  if (!stat_sync(marker)?.isFile()) throw new Error('Workspace marker is not a file');
  const value = JSON.parse(readFileSync(marker, 'utf8')) as WorkspaceMarker;
  if (expected_ticket !== undefined) {
    if (
      value.ticket_id !== expected_ticket ||
      read_workspace_machine(dirname(ticket_root)) !== uuid(value.machine_id)
    )
      throw new Error('Ticket or machine ownership changed');
  }
  return { machine_id: uuid(value.machine_id), workspace_id: uuid(value.workspace_id) };
}
export function workspace_identity(
  ticket_root: string,
  options: { create?: boolean } = {},
): WorkspaceIdentity {
  ticket_root = resolve(ticket_root);
  if (stat_sync(ticket_root)?.isSymbolicLink() || stat_sync(dirname(ticket_root))?.isSymbolicLink())
    throw new Error('Ticket workspace must not be a symlink');
  if (options.create !== false) mkdirSync(ticket_root, { recursive: true });
  const descriptor = openSync(ticket_root, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (flock(descriptor, 'exclusive')) throw new Error('Cannot lock Ticket workspace');
    const opened = fstatSync(descriptor),
      attached = lstatSync(ticket_root);
    if (opened.dev !== attached.dev || opened.ino !== attached.ino)
      throw new Error('Ticket workspace changed before ownership inspection');
    const machine_path = workspace_machine_marker(dirname(ticket_root));
    const machine = openSync(
      machine_path,
      constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW,
      0o600,
    );
    let machine_id: string;
    try {
      if (flock(machine, 'exclusive')) throw new Error('Cannot lock machine identity');
      const contents = readFileSync(machine, 'utf8').trim();
      machine_id = contents ? uuid(contents) : token();
      if (!contents) writeFileSync(machine, machine_id);
    } finally {
      closeSync(machine);
    }
    const marker_path = join(ticket_root, OWNERSHIP_FILE);
    if (stat_sync(marker_path)?.isSymbolicLink())
      throw new Error('Ticket ownership must not be a symlink');
    const marker = stat_sync(marker_path)
      ? (JSON.parse(readFileSync(marker_path, 'utf8')) as Partial<WorkspaceMarker>)
      : {};
    const ticket_id = ticket_match.exec(basename(ticket_root))?.[1] ?? basename(ticket_root);
    if (marker.ticket_id !== undefined && marker.ticket_id !== ticket_id)
      throw new Error('Ticket workspace ownership does not match');
    if (marker.machine_id !== undefined && marker.machine_id !== machine_id)
      throw new Error('Ticket workspace belongs to another machine');
    const workspace_id = marker.workspace_id ? uuid(marker.workspace_id) : token();
    if (!marker.ticket_id || !marker.machine_id || !marker.workspace_id)
      write_marker(marker_path, { ...marker, ticket_id, machine_id, workspace_id });
    return { machine_id, workspace_id };
  } finally {
    closeSync(descriptor);
  }
}
// Xcode DerivedData and SwiftPM .build keep package clones with absolute paths, so Git cannot
// read them after their folder moves.
const BUILD_CACHE_DIRECTORIES = ['.venv', 'node_modules', '.build'];
const build_cache = (name: string) =>
  BUILD_CACHE_DIRECTORIES.includes(name) || name.startsWith('DerivedData');
/** It has no work of anyone until it gets its real name. */
export const unfinished_clone = (root: string) => join(root, `.clone-${token()}`);
const is_unfinished_clone = (name: string) => /^\.clone-[0-9a-f]{32}$/.test(name);
export async function checkouts(root: string): Promise<string[]> {
  const found: string[] = [];
  async function visit(path: string): Promise<void> {
    if (!(await entry_stat(path))?.isDirectory()) return;
    const entries = await readdir(path, { withFileTypes: true });
    if (entries.some((entry) => entry.name === '.git')) found.push(path);
    for (const entry of entries)
      if (
        entry.isDirectory() &&
        entry.name !== '.git' &&
        !build_cache(entry.name) &&
        !is_unfinished_clone(entry.name)
      )
        await visit(join(path, entry.name));
  }
  await visit(root);
  return found;
}
