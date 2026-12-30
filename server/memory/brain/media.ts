import yauzl from 'yauzl';
import { buffer } from 'node:stream/consumers';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, extname, basename } from 'node:path';
import type { GBrainAccess } from './gbrain.ts';
import { run_command } from '../command.ts';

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

/**
 * Whether a page that Poppler wrote as SVG holds more than words. Many PDFs paint a white sheet
 * and lines under words or around a table, and these are no drawing.
 */
function has_drawing(svg: string): boolean {
  const shapes = svg
    .replace(/<defs>[\s\S]*?<\/defs>/g, '')
    .match(/<(?:image|path|rect|use)\b[^>]*>/g);
  return (shapes ?? []).some((shape) => {
    if (/^<(?:image|use)/.test(shape)) return !shape.includes('"#glyph');
    const paints = [...shape.matchAll(/ (?:fill|stroke)="([^"]+)"/g)].map(([, paint]) => paint);
    if (paints.every((paint) => paint === 'none' || paint === 'rgb(100%, 100%, 100%)'))
      return false;
    const sides = [
      { from: Infinity, to: -Infinity },
      { from: Infinity, to: -Infinity },
    ];
    const line = / d="([^"]+)"/.exec(shape)?.[1];
    if (!line) return true;
    let index = 0;
    for (const [number] of line.matchAll(/-?[\d.]+/g)) {
      const side = sides[index++ % 2]!;
      side.from = Math.min(side.from, Number(number));
      side.to = Math.max(side.to, Number(number));
    }
    const [short, long] = sides.map(({ from, to }) => to - from).sort((a, b) => a - b);
    return short! > long! / 100;
  });
}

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

      const pages = text.split('\f');
      if (pages.at(-1) === '') pages.pop();
      const photos = new Set(
        [...(await run(['pdfimages', '-list', path])).matchAll(/^ *(\d+) /gm)].map(([, n]) => n),
      );
      const drawing = join(home, 'page.svg');
      for (const index of pages.keys()) {
        const n = String(index + 1);
        // A page with so few words can hold them in a form that Poppler cannot read.
        if (pages[index]!.replace(/\s/g, '').length >= 40 && !photos.has(n)) {
          await run(['pdftocairo', '-svg', '-f', n, '-l', n, path, drawing]);
          if (!has_drawing(await readFile(drawing, 'utf8'))) continue;
        }
        if (!is_shown()) continue;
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
        await read_picture({
          mimeType: 'image/png',
          data: await readFile(join(home, 'scan.png'), 'base64'),
        });
      }
      return { text, pictures: count };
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
