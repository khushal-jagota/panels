/** Reads a PDF in a process of its own, because the file can come from anyone. */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OwnedChildProcesses } from '../../lifecycle/contracts.ts';
import { MemoryCommandFailed, run_command } from '../command.ts';

const READER = fileURLToPath(new URL('./reader.ts', import.meta.url));
const LIMIT_SECONDS = 60;
const SCRIPT_MEMORY_MB = 512;

export class PdfNeedsPassword extends Error {
  constructor() {
    super('This PDF needs a password');
  }
}
export interface Pdf {
  /** A form feed stands between the pages. */
  readonly text: string;
  /** The pages that hold more than words, also those that are not in `shown`. */
  readonly pictures: number;
  /** PNG pictures of these pages: the asked ones, in order. */
  readonly shown: readonly Buffer[];
}
/** Reads the text of all pages, and at most `most` page pictures after the first `from` ones. */
export async function read_pdf(
  {
    children,
    signal,
    temporary,
  }: {
    readonly children: Pick<OwnedChildProcesses, 'spawn'>;
    readonly signal?: AbortSignal;
    readonly temporary: string;
  },
  path: string,
  { from = 0, most }: { readonly from?: number; readonly most: number },
): Promise<Pdf> {
  const folder = await mkdtemp(join(temporary, 'pdf-'));
  try {
    const result = await run_command(
      children,
      [
        process.execPath,
        `--max-old-space-size=${SCRIPT_MEMORY_MB}`,
        ...[READER, path, folder, String(from), String(most)],
      ],
      {},
      { limit_seconds: LIMIT_SECONDS, signal },
    );
    signal?.throwIfAborted();
    if (result.code !== 0) throw new MemoryCommandFailed('The PDF reader', result);
    const read = JSON.parse(await readFile(join(folder, 'pdf.json'), 'utf8')) as
      { needs_password: true } | { text: string; pictures: number; shown: number };
    if ('needs_password' in read) throw new PdfNeedsPassword();
    const shown = Array.from({ length: read.shown }, (_, n) => readFile(join(folder, `${n}.png`)));
    return { ...read, shown: await Promise.all(shown) };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
