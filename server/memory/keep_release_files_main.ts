/** The release workflow runs this after it wrote the files for first installs. */
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INSTALLATION_FILES_TAG } from '../environments/release/installation_files.ts';
import { PINNED_FILES, read_pinned_file } from './release_files.ts';

const gh = (...args: string[]) => execFileSync('gh', ['release', ...args], { encoding: 'utf8' });
const { assets } = JSON.parse(gh('view', INSTALLATION_FILES_TAG, '--json', 'assets')) as {
  assets: { name: string }[];
};
const kept = new Set(assets.map(({ name }) => name));
const folder = await mkdtemp(join(tmpdir(), 'memory-files-'));
try {
  for (const file of Object.values(PINNED_FILES).flatMap((files) => Object.values(files))) {
    if (kept.has(file.copy_name)) continue;
    const path = join(folder, file.copy_name);
    await writeFile(path, await read_pinned_file(file, AbortSignal.timeout(5 * 60 * 1000)));
    gh('upload', INSTALLATION_FILES_TAG, path);
    console.log(`Kept a copy of ${file.copy_name}`);
  }
} finally {
  await rm(folder, { recursive: true, force: true });
}
