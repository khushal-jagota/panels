import { read_records } from '../../../core/record_stream.ts';
/** Some programs check the native path before they accept a session outside the login folder. */
import { constants } from 'node:fs';
import { link, lstat, open, readlink, symlink, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  SessionContinuityFailed,
  type SavedSessionFormat,
} from '../../../conversation/backends/contracts.ts';
import { atomic_write_json } from '../../../environments/updates/attempts.ts';
import { ACCOUNT_ID, LOGIN_FOLDERS, missing, own_folder, type LoginFolders } from './index.ts';

export async function open_private_file(path: string) {
  const before = await lstat(path);
  if (!before.isFile() || before.nlink !== 1 || before.size === 0)
    throw new Error('Expected one private, nonempty file.');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (before.dev !== info.dev || before.ino !== info.ino || info.nlink !== 1)
      throw new Error('The saved session changed before opening.');
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

const info = (path: string) =>
  lstat(path).catch((error) => {
    if (missing(error)) return null;
    throw error;
  });

export function session_lookup(
  root: string,
  folders: LoginFolders,
  program: string,
  account_id: string,
  cursor: string,
  format: SavedSessionFormat,
) {
  const directories = format.lookup_directories;
  if (!directories) return;
  function native_file(account: string, name: string) {
    if (!ACCOUNT_ID.test(account) || basename(name) !== name || !format.matches(name))
      throw new Error('Invalid session lookup.');
    const home =
      account === program
        ? folders.open(program).home
        : own_folder(root, [LOGIN_FOLDERS, program, account], { make: false });
    if (!home) throw new Error('Missing account folder.');
    const parts = directories!(name);
    if (!parts.every((part, index) => format.directories[index]?.test(part)))
      throw new Error('Invalid session directory.');
    return join(own_folder(home, [format.folder, ...parts], { make: true })!, name);
  }

  // The marker precedes both changes. Restore only the exact file we saved, never a later replacement.
  async function recover(folder: string) {
    const marker = join(folder, 'lookup.json');
    if (!(await info(marker))) return;
    const record = await open_private_file(marker);
    try {
      const { account, name, slot, original } = JSON.parse(await record.readFile('utf8'));
      if (slot !== 'a' && slot !== 'b') throw new Error('Invalid session slot.');
      const path = native_file(account, name);
      const backup = path + '.regular-staff-original';
      const target = join(folder, slot, name);
      let active = await info(path);
      if (active?.isSymbolicLink() && (await readlink(path)) === target) {
        await unlink(path);
        active = null;
      }
      if (original) {
        const saved = await info(backup);
        const same = (file: typeof saved) =>
          file?.isFile() && file.dev === original.dev && file.ino === original.ino;
        if ((active && !same(active)) || (saved && !same(saved)) || (!saved && !active))
          throw new Error('The original session changed during lookup.');
        if (!active) await link(backup, path);
        if (saved) await unlink(backup);
      }
      await unlink(marker);
    } finally {
      await record.close();
    }
  }

  function expose(folder: string, target: string) {
    return async function lookup<T>(resume: () => Promise<T>): Promise<T> {
      const name = basename(target);
      const slot = basename(dirname(target));
      const path = native_file(account_id, name);
      const backup = path + '.regular-staff-original';
      const original = await info(path);
      if (original) {
        const saved = await open_private_file(path);
        try {
          let identity: unknown;
          for await (const line of read_records(saved.createReadStream({ autoClose: false }))) {
            identity = format.session_id(JSON.parse(line));
            break;
          }
          if (identity !== cursor || (await info(backup)))
            throw new SessionContinuityFailed(
              'Another file occupies this session path. No message was sent.',
            );
        } finally {
          await saved.close();
        }
      }
      atomic_write_json(join(folder, 'lookup.json'), {
        account: account_id,
        name,
        slot,
        original: original && { dev: original.dev, ino: original.ino },
      });
      try {
        if (original) {
          await link(path, backup);
          const preserved = await lstat(backup);
          const live = await lstat(path);
          if (
            !preserved.isFile() ||
            preserved.dev !== original.dev ||
            preserved.ino !== original.ino ||
            live.dev !== original.dev ||
            live.ino !== original.ino ||
            live.nlink !== 2
          )
            throw new SessionContinuityFailed(
              'The saved chat changed before resume. No message was sent.',
            );
          await unlink(path);
        }
        await symlink(target, path);
        return await resume();
      } finally {
        await recover(folder);
      }
    };
  }
  return { recover, expose };
}
