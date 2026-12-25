/** The exact files of the makers from which a release gets the memory. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { INSTALLATION_FILES_TAG } from '../environments/release/installation_files.ts';
import { RELEASE_REPOSITORY } from '../environments/release/source.ts';

export interface PinnedFile {
  readonly name: string;
  readonly sha256: string;
  readonly address: string;
  /** The name of our own copy. Some makers give each version the same file name. */
  readonly copy_name: string;
}
interface PinnedProgram<File extends string> {
  readonly version: string;
  readonly address: string;
  readonly files: Readonly<Record<File, { readonly name: string; readonly sha256: string }>>;
}
interface PinnedRelease {
  readonly gbrain: PinnedProgram<'linux' | 'darwin'>;
  readonly postgres: PinnedProgram<'linux' | 'darwin'>;
  readonly pgvector: PinnedProgram<'source'>;
}
const release = JSON.parse(
  readFileSync(new URL('./release.json', import.meta.url), 'utf8'),
) as PinnedRelease;

function files_of<File extends string>(
  program: string,
  { version, address, files }: PinnedProgram<File>,
): Record<File, PinnedFile> {
  return Object.fromEntries(
    Object.entries<{ name: string; sha256: string }>(files).map(([key, { name, sha256 }]) => [
      key,
      {
        name,
        sha256,
        address: `${address}/${name}`,
        copy_name: `${program}-${version}-${name}`,
      },
    ]),
  ) as Record<File, PinnedFile>;
}
export const PINNED_FILES = {
  gbrain: files_of('gbrain', release.gbrain),
  postgres: files_of('postgres', release.postgres),
  pgvector: files_of('pgvector', release.pgvector),
};

/** From the maker, or from our own copy when the maker does not give the file any more. */
export async function read_pinned_file(file: PinnedFile, signal: AbortSignal): Promise<Buffer> {
  const own_copy = `https://github.com/${RELEASE_REPOSITORY}/releases/download/${INSTALLATION_FILES_TAG}/${file.copy_name}`;
  const problems: string[] = [];
  for (const address of [file.address, own_copy]) {
    try {
      const response = await fetch(address, { signal });
      if (!response.ok) throw new Error(`the answer is ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (sha256 !== file.sha256) throw new Error(`the checksum is ${sha256}`);
      return bytes;
    } catch (error) {
      signal.throwIfAborted();
      problems.push(`${address}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`No good copy of ${file.name}. ${problems.join('. ')}`);
}
