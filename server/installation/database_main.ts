import '../core/take_settings.ts';
import { lstatSync } from 'node:fs';
import { isAbsolute } from 'node:path';

try {
  if (
    ![3, 4].includes(process.argv.length) ||
    !isAbsolute(process.argv[2]!) ||
    process.argv[2]!.includes('\0')
  )
    throw new Error('Expected one absolute fresh home database path');
  const path = process.argv[2]!;
  // Refuse the original spelling before a test-path resolver can follow a symlink.
  try {
    lstatSync(path);
    throw new Error('Fresh home database path already exists');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  // Loading this takes most of the time of the program, and a refusal does not need it.
  const { create_home_database } = await import('./create_home_database.ts');
  await create_home_database(path, process.argv[3]);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
