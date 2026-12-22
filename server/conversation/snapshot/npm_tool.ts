/**
 * The npm that installs and updates agents. A release carries Node and no npm, so a machine
 * without one gets this one, in the machine account and never on the person's PATH. The version
 * is npm's own: no agent version is fixed here.
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { extract } from 'tar';
import { AccountInstallStopped, download_file } from './checked_download.ts';

const NPM_VERSION = '12.2.3';
const NPM_SHA512 =
  'ovmNRRe76Jvcp1E6iOePQ6H9Zr4XMOrqgfaeGNhtRvP3XSl2Lo/a9C1N5/jRlLLrsqCem/omgGdZHpZ5a6yn1Q==';

export async function private_npm(local: string, signal?: AbortSignal): Promise<string[]> {
  const root = join(local, 'share/panels/npm');
  const folder = join(root, NPM_VERSION);
  const command = [process.execPath, join(folder, 'bin/npm-cli.js')];
  if (existsSync(command[1]!)) return command;
  await mkdir(root, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(join(root, '.new-'));
  try {
    const archive = join(temporary, 'npm.tgz');
    const digest = await download_file(
      `https://registry.npmjs.org/npm/-/npm-${NPM_VERSION}.tgz`,
      archive,
      'sha512',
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
    await rm(temporary, { recursive: true, force: true });
  }
  return command;
}
