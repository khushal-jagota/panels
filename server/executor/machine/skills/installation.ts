import { remove_server_account_skill_links } from './legacy_server_links.ts';
import { createHash, randomUUID } from 'node:crypto';
import {
  constants,
  fstatSync,
  lstatSync,
  readFileSync,
  rmSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { isMainThread } from 'node:worker_threads';
import { setTimeout as pause } from 'node:timers/promises';
import { BackendSpawnFailed } from '../../../conversation/backends/contracts.ts';
import {
  COPY_MARKER,
  copied_skill_source,
  prepare_native_skill_publication,
  temporary_skill_name,
} from '../../../skills/native_publication.ts';
import {
  close_native_descriptor,
  flock_descriptor,
  open_directory_components,
  open_directory_descriptor,
  open_relative,
  mkdir_relative,
  rename_relative,
  unlink_relative,
  rmdir_relative,
  directory_open_flags,
  read_directory_names,
  readlink_relative,
  relative_directory_components,
  symlink_relative,
  sync_file_descriptor,
  sync_directory_descriptor,
  cleanup_directory_readers,
  owns_directory_readers,
} from '../platform.ts';
import type { CanonicalSkillSnapshot } from '../../wire.generated.ts';
import { SKILL_LOCK_RETRY_MS } from './contracts.ts';
import { validate_skill_snapshot, type SkillFolder } from '../../skills.ts';
export { validate_skill_snapshot } from '../../skills.ts';
import type { SkillInstallation } from './contracts.ts';
import { failure_detail } from '../failure_detail.ts';

if (isMainThread) throw new Error('Canonical skill publication requires its owned worker.');
const retained_descriptors = new Set<number>();
function retain(fd: number): number {
  retained_descriptors.add(fd);
  return fd;
}
function open_directory_at(parent: number, name: string): number {
  return retain(open_relative(parent, name, directory_open_flags));
}
function close_handle(fd: number): void {
  close_native_descriptor(fd);
  retained_descriptors.delete(fd);
}
export function cleanup_handles(): void {
  cleanup_directory_readers();
  for (const fd of retained_descriptors) close_handle(fd);
}
export function owns_handles(): boolean {
  return retained_descriptors.size > 0 || owns_directory_readers();
}
process.once('uncaughtExceptionMonitor', () => {
  try {
    cleanup_handles();
  } catch (error) {
    console.error('Mac skill handle cleanup failed:', failure_detail(error));
  }
});
process.once('exit', () => {
  try {
    cleanup_handles();
  } catch (error) {
    console.error('Mac skill handle cleanup failed:', failure_detail(error));
  }
});
function invalid(message: string, cause?: unknown): never {
  throw new Error(message, cause === undefined ? undefined : { cause });
}

function stat(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return null;
  }
}
function no_linked_state_ancestors(root: string): void {
  if (!isAbsolute(root) || resolve(root) !== root)
    invalid('executor state root must be an absolute normalized path');
  let current = '/';
  for (const component of root.split('/').filter(Boolean)) {
    current = join(current, component);
    // On macOS, /tmp and /var are links, so a state root spelled through them is refused; use the
    // canonical native path.
    if (stat(current)?.isSymbolicLink())
      invalid(`executor state root contains a linked ancestor: ${current}`);
  }
}
function require_same_directory(path: string, descriptor: number): void {
  const expected = fstatSync(descriptor, { bigint: true }),
    actual = lstatSync(path, { bigint: true });
  if (
    actual.isSymbolicLink() ||
    !actual.isDirectory() ||
    expected.dev !== actual.dev ||
    expected.ino !== actual.ino
  )
    invalid(`directory changed during canonical skill publication: ${path}`);
}
function generation_digest(snapshot: CanonicalSkillSnapshot): string {
  const digest = createHash('sha256');
  for (const source of [...snapshot.sources].sort((a, b) =>
    a.skill_name < b.skill_name ? -1 : a.skill_name > b.skill_name ? 1 : 0,
  )) {
    const values = [source.skill_name, source.source_text];
    // Preserve the generation name used by older machines for text-only snapshots.
    if (source.files?.length) {
      const files = [...source.files].sort((a, b) =>
        a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
      );
      values.push(JSON.stringify(files.map((file) => [file.path, file.content, file.executable])));
    }
    for (const value of values) {
      const bytes = Buffer.from(value, 'utf8'),
        length = Buffer.alloc(8);
      length.writeBigUInt64BE(BigInt(bytes.length));
      digest.update(length);
      digest.update(bytes);
    }
  }
  return digest.digest('hex');
}
function check_files(folder: number, files: SkillFolder, copy = false): void {
  if (!copy) {
    const names = read_directory_names(folder);
    if (names.length !== files.size || names.some((name) => !files.has(name)))
      invalid('canonical skill directory content differs');
  }
  for (const [name, entry] of files) {
    if (entry instanceof Map) {
      check_folder(folder, name, entry);
      continue;
    }
    const file = retain(
      open_relative(folder, name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK),
    );
    try {
      const stats = fstatSync(file);
      if (
        !stats.isFile() ||
        Boolean(stats.mode & 0o100) !== entry.executable ||
        !readFileSync(file).equals(entry.bytes)
      )
        invalid('canonical skill generation bytes or mode differ');
    } finally {
      close_handle(file);
    }
  }
}
function check_folder(parent: number, name: string, files: SkillFolder, copy = false): void {
  const folder = open_directory_at(parent, name);
  try {
    check_files(folder, files, copy);
  } finally {
    close_handle(folder);
  }
}
function is_current(parent: number, name: string, files: SkillFolder, copy = false): boolean {
  const before_check = new Set(retained_descriptors);
  try {
    check_folder(parent, name, files, copy);
    return true;
  } catch (error) {
    if ([...retained_descriptors].some((fd) => !before_check.has(fd)) || owns_directory_readers())
      throw error;
    return false;
  }
}
function create_file(
  folder: number,
  name: string,
  bytes: Buffer | string,
  executable = false,
): void {
  const file = retain(
    open_relative(
      folder,
      name,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      executable ? 0o777 : 0o666,
    ),
  );
  try {
    writeFileSync(file, bytes);
    sync_file_descriptor(file);
  } finally {
    close_handle(file);
  }
}
function create_files(folder: number, files: SkillFolder): void {
  for (const [name, entry] of files) {
    if (entry instanceof Map) {
      mkdir_relative(folder, name, 0o777);
      const child = open_directory_at(folder, name);
      try {
        create_files(child, entry);
      } finally {
        close_handle(child);
      }
    } else create_file(folder, name, entry.bytes, entry.executable);
  }
  sync_directory_descriptor(folder);
}
function remove_staged_files(folder: number, files: SkillFolder): void {
  for (const name of read_directory_names(folder)) {
    const entry = files.get(name);
    if (entry instanceof Map) {
      const child = open_directory_at(folder, name);
      try {
        remove_staged_files(child, entry);
      } finally {
        close_handle(child);
      }
      rmdir_relative(folder, name);
    } else if (entry) unlink_relative(folder, name);
  }
}
function create_generation(
  parent: number,
  name: string,
  files: SkillFolder,
  replace_invalid: boolean,
): void {
  const temporary = '.stage-' + randomUUID();
  mkdir_relative(parent, temporary, 0o700);
  const stage = open_directory_at(parent, temporary);
  let installed = false;
  try {
    create_files(stage, files);
    if (replace_invalid) rename_relative(parent, name, parent, `.invalid-${name}-${randomUUID()}`);
    rename_relative(parent, temporary, parent, name);
    installed = true;
    sync_directory_descriptor(parent);
  } finally {
    try {
      if (!installed) remove_staged_files(stage, files);
    } finally {
      close_handle(stage);
    }
    if (!installed) rmdir_relative(parent, temporary);
  }
}
export async function install_native_skill_snapshot(
  input: SkillInstallation,
  signal: AbortSignal,
): Promise<string> {
  const sources = validate_skill_snapshot(input.snapshot, input.owner_kind);
  if (input.legacy_server_skill_parent !== undefined) {
    const warning = remove_server_account_skill_links(input.legacy_server_skill_parent, [
      {
        path: input.native_home,
        skills_directory: input.native_skills_directory,
      },
    ]);
    if (warning !== null) invalid(warning);
  }
  let root_fd: number | undefined,
    parent: number | undefined,
    lock: number | undefined,
    home_fd: number | undefined,
    target_fd: number | undefined;
  try {
    signal.throwIfAborted();
    const { snapshot, root, native_home, native_skills_directory } = input;
    no_linked_state_ancestors(root);
    // This argument comes from the trusted adapter host, never from the command snapshot.
    if (
      !isAbsolute(native_home) ||
      !stat(native_home)?.isDirectory() ||
      stat(native_home)?.isSymbolicLink()
    )
      invalid(`native provider home must be an absolute existing real directory: ${native_home}`);
    const home = resolve(native_home);
    if (realpathSync(native_home) !== home)
      invalid(`configured native provider home resolves elsewhere: ${native_home}`);
    home_fd = retain(open_directory_descriptor(home));
    try {
      target_fd = retain(
        open_directory_components(
          home_fd,
          relative_directory_components(native_skills_directory),
          0o700,
        ),
      );
    } catch (error) {
      invalid(
        `native provider skills entry must be a real directory: ${join(home, native_skills_directory)} (${(error as NodeJS.ErrnoException).code ?? 'unknown'})`,
        error,
      );
    }
    const held_home = home_fd,
      held_target = target_fd;
    const assert_current = () => {
      no_linked_state_ancestors(root);
      // Metadata rechecks never supply mutation authority. All mutations keep held_target.
      require_same_directory(home, held_home);
      require_same_directory(join(home, native_skills_directory), held_target);
      if (root_fd !== undefined) require_same_directory(root, root_fd);
    };
    const digest = generation_digest(snapshot),
      skills = join(root, 'skills'),
      generation = join(skills, digest);
    const folder = join(home, native_skills_directory);
    const read = (name: string) =>
      readlink_relative(held_target, name) ?? copied_skill_source(folder, name);
    const remove = (name: string) => {
      if (typeof readlink_relative(held_target, name) === 'string')
        unlink_relative(held_target, name);
      else rmSync(join(folder, name), { recursive: true });
    };
    const create_copy = (name: string, source: string) => {
      mkdir_relative(held_target, name, 0o777);
      const copy = open_directory_at(held_target, name);
      try {
        // First, so a copy that a crash cuts short is still ours to remove.
        create_file(copy, COPY_MARKER, source);
        create_files(copy, sources.get(basename(source))!);
      } finally {
        close_handle(copy);
      }
    };
    // Plan and inspect every account entry before even a derived state directory is created.
    const publication = prepare_native_skill_publication(home, join(generation, 'skills'), {
      required_skill_names: snapshot.required_skill_names,
      policy: {
        kind: 'mac-owned',
        state_root: root,
        skills_directory: native_skills_directory,
        source_names: snapshot.sources.map((value) => value.skill_name),
        personal_names: new Set(
          snapshot.sources.filter((value) => value.personal).map((value) => value.skill_name),
        ),
        directory: {
          assert_current,
          is_directory: (name) => stat(join(folder, name))?.isDirectory() === true,
          list: () =>
            read_directory_names(held_target).flatMap((name) => {
              const target = read(name);
              // The agent program writes its own files here too, through temporary ones.
              return target === undefined ? [] : [{ name, target }];
            }),
          read,
          is_current: (name) =>
            input.skill_form === 'links'
              ? typeof readlink_relative(held_target, name) === 'string'
              : readlink_relative(held_target, name) === null &&
                is_current(held_target, name, sources.get(name)!, true),
          remove,
          create: (name, target) =>
            input.skill_form === 'links'
              ? symlink_relative(held_target, name, target)
              : create_copy(name, target),
          // These rechecks do not coordinate same-user programs writing this folder, because
          // rename is not an atomic ownership comparison.
          replace: (source, target) => {
            const current = readlink_relative(held_target, target);
            if (current === undefined || (current !== null && input.skill_form === 'links'))
              return rename_relative(held_target, source, held_target, target);
            // A folder cannot replace a link or a full folder in one rename.
            const previous = temporary_skill_name();
            rename_relative(held_target, target, held_target, previous);
            rename_relative(held_target, source, held_target, target);
            remove(previous);
          },
        },
      },
    });
    root_fd = retain(open_directory_descriptor(root, { create: true }));
    try {
      mkdir_relative(root_fd, 'skills', 0o777);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    sync_directory_descriptor(root_fd);
    parent = open_directory_at(root_fd, 'skills');
    lock = retain(
      open_relative(
        parent,
        '.install.lock',
        constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        0o600,
      ),
    );
    if (!fstatSync(lock).isFile()) invalid('canonical skill lock is not a regular file');
    // Root-local serialization only. Other installations do not share this account lock.
    while (!flock_descriptor(lock, 'try-exclusive'))
      await pause(SKILL_LOCK_RETRY_MS, undefined, { signal });
    signal.throwIfAborted();
    const files: SkillFolder = new Map([['skills', sources]]);
    if (!is_current(parent, digest, files))
      create_generation(parent, digest, files, readlink_relative(parent, digest) !== undefined);
    publication.publish();
    sync_directory_descriptor(held_target);
    return generation;
  } catch (error) {
    if (
      signal.aborted &&
      (error === signal.reason || (error instanceof Error && error.name === 'AbortError'))
    )
      throw signal.reason;
    throw new BackendSpawnFailed(
      `cannot install canonical skill snapshot: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    if (lock !== undefined) close_handle(lock);
    if (parent !== undefined) close_handle(parent);
    if (root_fd !== undefined) close_handle(root_fd);
    if (target_fd !== undefined) close_handle(target_fd);
    if (home_fd !== undefined) close_handle(home_fd);
  }
}
