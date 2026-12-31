import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { path_is_within } from '../core/path_containment.ts';
import { randomUUID } from 'node:crypto';
import { decode_native_path, native_path_bytes } from '../executor/machine/platform.ts';
export const RETIRED_REGULAR_STAFF_SKILL_NAMES = new Set([
  'panels-rollover',
  'panels-sprint-planning',
  'panels-ticket-management',
  'panels-update-chief-of-staff',
]);
export const WORKER_ONLY_SKILL_NAMES = new Set([
  'panels-worker-personal-task',
  'panels-worker-planning-day',
  'panels-worker-planning-midday-check',
  'panels-worker-planning-sprint',
]);
function realExisting(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(realExisting(parent), path.slice(parent.length + (parent === '/' ? 0 : 1)));
  }
}
function stat(path: string) {
  try {
    return lstatSync(native_path_bytes(path));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    return null;
  }
}
/** Test composition supplies a fresh owned HOME. Validate before any directory/link mutation. */
export function require_synthetic_destination(home: string, destination: string): void {
  const canonical = realpathSync(home),
    absolute = resolve(destination);
  if (
    !path_is_within(resolve(home), absolute) ||
    !path_is_within(canonical, realExisting(absolute))
  )
    throw new Error(`synthetic destination escapes owned home: ${destination}`);
}
function publish_server_skills(
  home: string,
  source_directory: string,
  options: { test_home?: string; required_skill_names?: readonly string[] } = {},
): string {
  if (options.test_home) require_synthetic_destination(options.test_home, home);
  const source = realExisting(source_directory);
  const hidden = new Set([
    ...RETIRED_REGULAR_STAFF_SKILL_NAMES,
    ...[...WORKER_ONLY_SKILL_NAMES].filter((n) => !options.required_skill_names?.includes(n)),
  ]);
  const target = join(home, 'skills');
  if (options.test_home) require_synthetic_destination(options.test_home, target);
  mkdirSync(dirname(target), { recursive: true });
  const names = new Set(
    readdirSync(source, { withFileTypes: true })
      .filter(
        (e) =>
          !hidden.has(e.name) && e.isDirectory() && existsSync(join(source, e.name, 'SKILL.md')),
      )
      .map((e) => e.name),
  );
  if (stat(target)?.isSymbolicLink()) {
    const previous = realExisting(target);
    rmSync(target);
    mkdirSync(target);
    if (existsSync(previous) && stat(previous)?.isDirectory())
      for (const entry of readdirSync(previous)) {
        if (!names.has(entry) && !hidden.has(entry))
          symlinkSync(join(previous, entry), join(target, entry));
      }
  }
  if (!existsSync(target)) mkdirSync(target, { recursive: true });
  if (!lstatSync(target).isDirectory())
    throw new Error(`native backend skills path is not a directory: ${target}`);
  for (const name of hidden) rmSync(join(target, name), { recursive: true, force: true });
  for (const name of readdirSync(target)) {
    const link = join(target, name);
    if (
      stat(link)?.isSymbolicLink() &&
      !existsSync(link) &&
      realExisting(dirname(resolve(target, readlinkSync(link)))) === source
    )
      rmSync(link);
  }
  for (const name of names) {
    const link = join(target, name),
      origin = join(source, name);
    if (stat(link)?.isSymbolicLink() && realExisting(link) === origin) continue;
    rmSync(link, { recursive: true, force: true });
    symlinkSync(origin, link, 'dir');
  }
  return source;
}

export interface NativePublicationDirectory {
  list(): { name: string; target: string | null }[];
  read(name: string): string | null | undefined;
  assert_current(): void;
  is_directory(name: string): boolean;
  is_current(name: string): boolean;
  remove(name: string): void;
  create(name: string, target: string): void;
  replace(source: string, target: string): void;
}
export type NativePublicationPolicy =
  | { kind: 'server' }
  | {
      kind: 'mac-owned';
      state_root: string;
      skills_directory: string;
      source_names: readonly string[];
      personal_failure?: (name: string, error: unknown) => void;
      personal_sources?: ReadonlyMap<string, string>;
      personal_names?: ReadonlySet<string>;
      directory: NativePublicationDirectory;
    };
export interface NativePublicationOptions {
  test_home?: string;
  required_skill_names?: readonly string[];
  policy: NativePublicationPolicy;
}
export function resolve_native_skill_path(path: string, active = new Set<string>()): string {
  let current = '/';
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      current = dirname(current);
      continue;
    }
    const candidate = join(current, part);
    if (stat(candidate)?.isSymbolicLink()) {
      if (active.has(candidate)) throw new Error(`symbolic link loop: ${candidate}`);
      active.add(candidate);
      const target = decode_native_path(
        readlinkSync(native_path_bytes(candidate), { encoding: 'buffer' }),
      );
      current = resolve_native_skill_path(
        isAbsolute(target) ? target : current + '/' + target,
        active,
      );
      active.delete(candidate);
    } else current = candidate;
  }
  return current;
}
const TEMPORARY_SKILL =
  /^\.panels-skill-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
export const temporary_skill_name = () => '.panels-skill-' + randomUUID();
/** Names, inside a copied skill, the machine's own skill that it came from. */
export const COPY_MARKER = '.panels-copied-from';
/** Null for a folder that a person made, also when they copied one of ours to another name. */
export function copied_skill_source(folder: string, name: string): string | null | undefined {
  const entry = stat(join(folder, name));
  if (entry === null) return undefined;
  const marker = join(folder, name, COPY_MARKER);
  if (!entry.isDirectory() || !stat(marker)?.isFile()) return null;
  const source = readFileSync(marker, 'utf8');
  return isAbsolute(source) && (basename(source) === name || TEMPORARY_SKILL.test(name))
    ? source
    : null;
}
export function prepare_native_skill_publication(
  home: string,
  source_directory: string,
  options: NativePublicationOptions,
): { publish(): string } {
  const policy = options.policy;
  if (policy.kind === 'server')
    return { publish: () => publish_server_skills(home, source_directory, options) };
  const directory = policy.directory,
    state = resolve(policy.state_root),
    source = resolve(source_directory);
  if (!path_is_within(state, source))
    throw new Error('Canonical skills source escapes the executor state root.');
  const hidden = new Set([
    ...RETIRED_REGULAR_STAFF_SKILL_NAMES,
    ...[...WORKER_ONLY_SKILL_NAMES].filter((name) => !options.required_skill_names?.includes(name)),
  ]);
  const wanted = new Set(policy.source_names.filter((name) => !hidden.has(name)));
  const reserved = new Map([...hidden, ...wanted].map((name) => [name.toLowerCase(), name]));
  const conflict = (name: string): never => {
    throw new Error(`native skill publication refuses entry: ${name}`);
  };
  const owned = (target: string) =>
    path_is_within(
      join(state, 'skills'),
      resolve_native_skill_path(
        isAbsolute(target) ? target : home + '/' + policy.skills_directory + '/' + target,
      ),
    );
  const scan = () => {
    directory.assert_current();
    const entries = directory
      .list()
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const remove: { name: string; target: string }[] = [];
    const personal = new Set<string>();
    for (const entry of entries) {
      const name = reserved.get(entry.name.toLowerCase());
      const ours = entry.target !== null && owned(entry.target); // Resolve every link, including unrelated loops, before mutation.
      if (name !== undefined && !ours) {
        if (
          entry.target === null &&
          !policy.personal_names?.has(name) &&
          !directory.is_directory(entry.name)
        )
          conflict(entry.name);
        personal.add(name);
      }
      // A new standard skill can replace our own previous copy with different casing.
      if (ours && (!wanted.has(entry.name) || TEMPORARY_SKILL.test(entry.name)))
        remove.push({ name: entry.name, target: entry.target! });
    }
    return { entries, remove, personal };
  };
  const initial = scan(),
    original = JSON.stringify(initial.entries);
  const check = (name: string, expected: string | undefined) => {
    directory.assert_current();
    if (expected !== undefined && !owned(expected)) conflict(name);
    if (directory.read(name) !== expected) conflict(name);
  };
  return {
    publish() {
      if (JSON.stringify(scan().entries) !== original)
        throw new Error('Native skills folder changed before publication.');
      for (const entry of initial.remove) {
        check(entry.name, entry.target);
        directory.remove(entry.name);
      }
      for (const name of wanted) {
        if (initial.personal.has(name)) continue;
        const expected = initial.entries.find((entry) => entry.name === name)?.target;
        const target = policy.personal_sources?.get(name) ?? join(source, name);
        try {
          if (!owned(target)) conflict(name);
          if (expected === target && directory.is_current(name)) continue;
          if (expected === null) return conflict(name);
          check(name, expected);
          const temporary = temporary_skill_name();
          let installed = false;
          try {
            directory.create(temporary, target);
            check(temporary, target);
            // This immediate recheck is not a conditional-inode rename or an account lock.
            check(name, expected);
            directory.replace(temporary, name);
            installed = true;
          } finally {
            if (!installed && directory.read(temporary) === target) {
              check(temporary, target);
              directory.remove(temporary);
            }
          }
        } catch (error) {
          if (!policy.personal_failure || !policy.personal_sources?.has(name)) throw error;
          if (expected && directory.read(name) === expected) {
            check(name, expected);
            directory.remove(name);
          }
          policy.personal_failure(name, error);
        }
      }
      return source;
    },
  };
}
