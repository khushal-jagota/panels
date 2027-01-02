import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { file_type } from '../files/mime.ts';
import type { OwnedChildProcesses } from '../lifecycle/contracts.ts';
import { run_command } from '../memory/command.ts';
import { read_pdf } from '../memory/pdf/pdf.ts';

const WORD_READER = fileURLToPath(new URL('./word_reader.ts', import.meta.url));

export async function file_words(
  path: string,
  name: string,
  media_type: string,
  children: Pick<OwnedChildProcesses, 'spawn'>,
) {
  if (media_type === 'application/pdf')
    return (await read_pdf({ children, temporary: tmpdir() }, path, { most: 0 })).text;
  if (['.doc', '.docx', '.docm'].includes(extname(name).toLowerCase())) {
    const result = await run_command(
      children,
      [process.execPath, '--max-old-space-size=512', WORD_READER, path],
      {},
      { limit_seconds: 60 },
    );
    return result.code === 0 ? result.out : '';
  }
  if (
    media_type.startsWith('text/') ||
    file_type(name).mime.startsWith('text/') ||
    ['application/json', 'application/x-ndjson'].includes(media_type)
  )
    return readFile(path, 'utf8');
  return '';
}
