import yauzl from 'yauzl';
import { buffer } from 'node:stream/consumers';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, extname, basename } from 'node:path';
import type { GBrainAccess } from './gbrain.ts';
import { run_command } from '../command.ts';
import { read_pdf } from '../pdf/pdf.ts';

import type { Picture } from '../agents/tools.ts';
/** So many pictures of one file go into one question. */
export const PICTURES_AT_ONCE = 16;
export interface Document {
  readonly text: string;
  /** All pictures of the file, also those that were not read now. */
  readonly pictures: number;
}
export type ReadPicture = (picture: Picture) => Promise<void>;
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
  {
    children,
    program,
    signal,
    folder,
    home_environment,
  }: Pick<GBrainAccess, 'children' | 'program' | 'signal' | 'folder' | 'home_environment'>,
  path: string,
  read_picture: ReadPicture,
  from = 0,
): Promise<Document> {
  let count = 0;
  const is_shown = () => {
    const index = count++;
    return index >= from && index < from + PICTURES_AT_ONCE;
  };
  const ext = extname(path);
  if (pictures[ext]) {
    await read_picture({ mimeType: pictures[ext], data: await readFile(path, 'base64') });
    return { text: '', pictures: 1 };
  }
  if (ext === '.pdf') {
    const { shown, ...document } = await read_pdf(
      { children, signal, temporary: folder.temporary },
      path,
      { from, most: PICTURES_AT_ONCE },
    );
    for (const data of shown)
      await read_picture({ mimeType: 'image/png', data: data.toString('base64') });
    return document;
  }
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
    // The converter reads the words. Office keeps pictures separately inside the document.
    const zip = await yauzl.openPromise(path, { lazyEntries: true });
    try {
      for await (const entry of zip.eachEntry()) {
        if (!/^(?:word|ppt|xl)\/media\//.test(entry.fileName)) continue;
        const mimeType = pictures[extname(entry.fileName).toLowerCase()];
        if (mimeType && is_shown())
          await read_picture({
            mimeType,
            data: (await buffer(await zip.openReadStreamPromise(entry))).toString('base64'),
          });
      }
    } finally {
      zip.close();
    }
    return { text: converted.replace(/^---\n[\s\S]*?\n---\n/, ''), pictures: count };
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
