import fs from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { is_symlink, missing, file_version } from './evidence.ts';

export async function database_mark(source: string) {
  const file = await fs.stat(source, { bigint: true });
  const wal = await fs.open(source + '-wal', 'r').catch((error: unknown) => {
    if (!missing(error)) throw error;
  });
  let salt: string | undefined;
  if (wal) {
    try {
      // The WAL header has two four-byte salts at offset 16.
      const header = Buffer.alloc(32);
      if ((await wal.read(header)).bytesRead === header.length)
        salt = header.toString('hex', 16, 24);
    } finally {
      await wal.close();
    }
  }
  return {
    identity: String(file.dev) + ':' + file.ino,
    version: String(file.ctimeNs) + ':' + file.size,
    salt,
  };
}

export async function stage_matches(source: string, image: string): Promise<boolean> {
  const path = join(dirname(image), 'stage.json');
  if (await is_symlink(path)) return false;
  const info = await fs.lstat(image).catch((error: unknown) => {
    if (!missing(error)) throw error;
  });
  if (!info?.isFile() || info.nlink !== 1) return false;
  if ((await fs.readdir(dirname(image))).some((name) => name.startsWith('database.sqlite-')))
    return false;
  let mark;
  try {
    mark = JSON.parse(await fs.readFile(path, 'utf8'));
  } catch (error) {
    if (missing(error) || error instanceof SyntaxError) return false;
    throw error;
  }
  if (typeof mark?.version !== 'string' || mark.image !== (await file_version(image))) return false;
  const { identity, version, salt } = await database_mark(source);
  if (mark.identity !== identity) return false;
  // SQLite can restart a fully checkpointed WAL under a reader of the unchanged main file.
  return mark.version === version || (salt !== undefined && mark.salt === salt);
}
