/**
 * Makes the file that homes of this system download, and prints its facts for `release.json`. It
 * publishes nothing. Use: node server/memory/make_programs_main.ts <new folder>
 */
import '../core/take_settings.ts';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { LINUX_HOME, MAC_HOME } from '../environments/release/contracts.ts';
import { with_publication_entry } from '../environments/release/publication_entry.ts';
import { PINNED } from './release_files.ts';
import { make_memory_programs } from './release_programs.ts';

process.exitCode = await with_publication_entry(async (execution, register_output) => {
  if (process.argv.length !== 3) throw new Error('Expected one new folder');
  const folder = resolve(process.argv[2]!);
  await mkdir(folder);
  register_output(folder);
  const name = `memory-programs-${PINNED.gbrain.version}-${process.platform}-${process.arch}.tar.zst`;
  const target = process.platform === 'darwin' ? MAC_HOME : LINUX_HOME;
  const facts = await make_memory_programs(join(folder, name), target, execution);
  console.log(JSON.stringify({ name, ...facts }, null, 2));
});
