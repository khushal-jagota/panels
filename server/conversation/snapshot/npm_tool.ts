/**
 * The npm that installs and updates agents. A release carries Node and no npm, so a machine
 * without one gets this one, in the machine account and never on the person's PATH. The version
 * is npm's own: no agent version is fixed here.
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { extract } from 'tar';
import { account_folder } from './account_folder.ts';
import { AccountInstallStopped, download_file } from './checked_download.ts';
import { begin_run, remove_dead_runs } from './releases.ts';

const SIZE_LIMIT_BYTES = 50 * 1024 * 1024;
const NPM_VERSION = '12.2.3';
const NPM_SHA512 =
  'ovmNRRe76Jvcp1E6iOePQ6H9Zr4XMOrqgfaeGNhtRvP3XSl2Lo/a9C1N5/jRlLLrsqCem/omgGdZHpZ5a6yn1Q==';

/** Folders of a download that is not finished. */
const UNFINISHED = /^\.new-/;
export function npm_root(local: string): string {
  return account_folder(local, 'npm');
}
export async function remove_dead_npm_runs(local: string): Promise<void> {
  await remove_dead_runs(npm_root(local), UNFINISHED);
}

export async function private_npm(local: string, signal?: AbortSignal): Promise<string[]> {
  const root = npm_root(local);
  const folder = join(root, NPM_VERSION);
  const command = [process.execPath, join(folder, 'bin/npm-cli.js')];
  if (existsSync(command[1]!)) return command;
  await mkdir(root, { recursive: true, mode: 0o700 });
  await remove_dead_npm_runs(local);
  const temporary = await mkdtemp(join(root, '.new-'));
  const end_run = await begin_run(temporary);
  try {
    const archive = join(temporary, 'npm.tgz');
    const digest = await download_file(
      `https://registry.npmjs.org/npm/-/npm-${NPM_VERSION}.tgz`,
      archive,
      'sha512',
      SIZE_LIMIT_BYTES,
      signal,
    );
    if (digest.toString('base64') !== NPM_SHA512)
      throw new AccountInstallStopped('npm does not match its checksum, so it was not used.');
    const unpacked = join(temporary, 'npm');
    await mkdir(unpacked);
    await extract({ file: archive, cwd: unpacked, strip: 1, strict: true });
    // Two agents can need npm at once. The first one to finish wins.
    await rename(unpacked, folder).catch((error: unknown) => {
      if (!existsSync(command[1]!)) throw error;
    });
  } finally {
    await end_run();
    await rm(temporary, { recursive: true, force: true });
  }
  return command;
}
