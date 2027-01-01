import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { probe_signed_launcher } from '../../executor/machine/runtime/launcher_trial.ts';
import { INSTALLED_NAMES } from '../../installation/names.ts';
import { MAC_HOME_LAUNCHER_APP } from '../../installation/service_definition.ts';
import { MAC_START_PROGRAM_FILE } from './configuration.ts';
import type { ReleaseExecution } from './contracts.ts';
import { run_release_command } from './process.ts';

/**
 * The signed app from the machine code of release
 * server-e35f1ec530e22355489e7fed12e1de57b5ea9b18-51267867523-1. A pull request builds the package
 * of a home and nothing signs it later, so the package needs a program that is already signed.
 */
const SHA256 = '9d97c99b4f5f2202e0d2ed24a4a02f55793c0ebecef8fdb5b74b22a78067dc80';
const OUR_SIGNATURE =
  `=identifier "${INSTALLED_NAMES.mac_joined_machine_app_identifier.earlier[0]}" and anchor apple generic` +
  ' and certificate 1[field.1.2.840.113635.100.6.2.6] exists' +
  ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' +
  ' and certificate leaf[subject.OU] = "FB99BBDJBA"';

/** Puts the program that starts each job of a home in its package. Any difference stops the build. */
export async function add_mac_start_program(
  app_root: string,
  execution: ReleaseExecution,
  bytes?: Buffer,
): Promise<void> {
  bytes ??= await readFile(
    fileURLToPath(new URL('../../../' + MAC_START_PROGRAM_FILE, import.meta.url)),
  );
  const found = createHash('sha256').update(bytes).digest('hex');
  if (found !== SHA256) throw new Error(`The signed start program has another checksum: ${found}`);
  const app = join(app_root, MAC_HOME_LAUNCHER_APP);
  const folder = dirname(app);
  const archive = join(folder, basename(MAC_START_PROGRAM_FILE));
  const run = (argv: readonly string[]) =>
    run_release_command(argv, { timeout_seconds: 60 }, execution);
  await mkdir(folder);
  await writeFile(archive, bytes);
  // Only `ditto` keeps the signature of an app as it is.
  await run(['/usr/bin/ditto', '-x', '-k', archive, folder]);
  await rm(archive);
  await run(['/usr/bin/codesign', '--verify', '--strict', '-R', OUR_SIGNATURE, app]);
  await probe_signed_launcher(app);
}
