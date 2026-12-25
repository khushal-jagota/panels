/** The exact files from which a release gets the memory. Our repository of GBrain keeps them. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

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
  readonly address: string;
  readonly gbrain: PinnedProgram<'linux' | 'darwin'>;
  readonly postgres: PinnedProgram<'linux' | 'darwin'>;
  readonly pgvector: PinnedProgram<'source'>;
};

export async function read_pinned_file(file: PinnedFile, signal: AbortSignal): Promise<Buffer> {
  const response = await fetch(`${PINNED.address}/${file.name}`, { signal });
  if (!response.ok) throw new Error(`${file.name} gave ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== file.sha256) throw new Error(`${file.name} has another checksum: ${sha256}`);
  return bytes;
}
