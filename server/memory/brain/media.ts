import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, extname, basename } from 'node:path';
import type { GBrainAccess } from './gbrain.ts';
import { run_command } from '../command.ts';

import type { Picture } from '../agents/tools.ts';
export interface MediaReading {
  text: string;
  pictures: Picture[];
}
export const pictures: Record<string, string> = {
  '.png': 'image/png',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};
export const media_file = (name: string) => {
  const ext = extname(name).toLowerCase();
  return !!pictures[ext] || ['.pdf', '.docx', '.xlsx', '.pptx'].includes(ext);
};

/** No credential, upload or shared database until the converted text has passed the secret check. */
export async function read_media(
  { children, program, signal, folder, home_environment }: GBrainAccess,
  path: string,
): Promise<MediaReading> {
  const ext = extname(path);
  if (pictures[ext])
    return {
      text: '',
      pictures: [{ mimeType: pictures[ext], data: await readFile(path, 'base64') }],
    };
  const home = await mkdtemp(join(folder.temporary, 'document-'));
  try {
    const run = async (args: string[]) => {
      const result = await run_command(
        children,
        args,
        {
          HOME: home,
          GBRAIN_HOME: home,
          TMPDIR: home,
          GBRAIN_SELF_UPGRADE_MODE: 'off',
          PATH: home_environment.PATH ?? '',
        },
        { signal },
      );
      if (result.code !== 0)
        throw new Error('Could not read the document with ' + basename(args[0]!));
      return result.out;
    };
    if (ext === '.pdf') {
      const text = await run(['pdftotext', '-layout', path, '-']);
      const images = [];
      const pages = text.split('\f');
      for (const [index, page] of pages.entries()) {
        if (page.trim() || index === pages.length - 1) continue;
        const n = String(index + 1);
        await run([
          'pdftoppm',
          '-png',
          '-scale-to',
          '1600',
          '-singlefile',
          '-f',
          n,
          '-l',
          n,
          path,
          join(home, 'scan'),
        ]);
        images.push({
          mimeType: 'image/png',
          data: await readFile(join(home, 'scan.png'), 'base64'),
        });
      }
      return { text, pictures: images };
    }
    // capture writes its conversion. Use a disposable offline brain to read it before filing.
    const root = join(home, 'pages');
    await run([
      program,
      'init',
      '--pglite',
      '--non-interactive',
      '--no-embedding',
      '--content-root',
      root,
    ]);
    await run([program, 'capture', '--file', path, '--slug', 'inbox/document']);
    const converted = await readFile(join(root, 'inbox/document.md'), 'utf8');
    return { text: converted.replace(/^---\n[\s\S]*?\n---\n/, ''), pictures: [] };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

export async function with_media_file<T>(
  folder: string,
  name: string,
  bytes: Buffer,
  read: (file: string) => Promise<T>,
) {
  const root = await mkdtemp(join(folder, 'media-'));
  try {
    const file = join(root, name);
    await writeFile(file, bytes, { mode: 0o600 });
    return await read(file);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
