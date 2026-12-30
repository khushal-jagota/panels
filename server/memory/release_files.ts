/** The exact files of the memory. Our repository of GBrain keeps them. */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface PinnedFile {
  readonly name: string;
  readonly sha256: string;
}
interface PinnedProgram<File extends string> {
  readonly version: string;
  readonly files: Readonly<Record<File, PinnedFile>>;
}
export const PINNED = JSON.parse(
  readFileSync(new URL('./release.json', import.meta.url), 'utf8'),
) as {
  /** What a home downloads: the files below, made ready by `make_programs_main.ts`. */
  readonly programs: {
    readonly address: string;
    readonly files: Readonly<Record<string, PinnedFile & { readonly bytes: number }>>;
  };
  readonly address: string;
  readonly gbrain: PinnedProgram<'linux' | 'darwin'> & {
    readonly commit: string;
    /** Its skills are not in its release files, so they come from its source at the same commit. */
    readonly skills: { readonly source: string; readonly sha256: string };
    /** `helper` is GBrain's app for a Mac. It is absent until we sign it for this version. */
    readonly files: { readonly helper?: PinnedFile };
  };
  readonly postgres: PinnedProgram<'linux' | 'darwin'>;
  readonly pgvector: PinnedProgram<'source'>;
};

async function read_file(address: string, signal: AbortSignal): Promise<Buffer> {
  const response = await fetch(address, { signal });
  if (!response.ok) throw new Error(`${address} gave ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}
export async function read_pinned_file(
  file: PinnedFile,
  signal: AbortSignal,
  address = PINNED.address,
): Promise<Buffer> {
  const bytes = await read_file(`${address}/${file.name}`, signal);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== file.sha256) throw new Error(`${file.name} has another checksum: ${sha256}`);
  return bytes;
}
/** A release without this file leaves each home without its memory. So a release build looks first. */
export async function require_public_programs(signal: AbortSignal): Promise<void> {
  const { address, files } = PINNED.programs;
  const file = files[`${process.platform}-${process.arch}`];
  if (!file) throw new Error('release.json names no programs of the memory for this system');
  const { length } = await read_pinned_file(file, signal, address);
  if (length !== file.bytes) throw new Error(`${file.name} has another size: ${length}`);
}
export const read_gbrain_source = (signal: AbortSignal): Promise<Buffer> =>
  read_file(`${PINNED.gbrain.skills.source}/${PINNED.gbrain.commit}`, signal);

/** GitHub can pack the same source in another way, so the checksum is of the files themselves. */
export function folder_sha256(folder: string): string {
  const names = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1))
    .sort();
  const whole = createHash('sha256');
  for (const name of names) {
    const file = createHash('sha256').update(readFileSync(join(folder, name)));
    whole.update(`${name}\0${file.digest('hex')}\n`);
  }
  return whole.digest('hex');
}
