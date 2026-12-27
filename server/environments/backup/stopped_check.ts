import { walHasUncheckpointedFrames } from '../../core/database/index.ts';
import fs from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { is_symlink, missing, file_version } from './evidence.ts';

export async function database_mark(source: string) {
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
  // Read the salt first so a reset between the two reads cannot pair an old version with a new log.
  const file = await fs.stat(source, { bigint: true });
  return {
    identity: String(file.dev) + ':' + file.ino,
    version: String(file.ctimeNs) + ':' + file.size,
    salt,
  };
}

export async function stage_matches(
  source: string,
  image: string,
  beforeCheckpoint?: Awaited<ReturnType<typeof database_mark>>,
): Promise<boolean> {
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
  if (beforeCheckpoint) {
    // Our FULL checkpoint can change the main file, but cannot change its identity or reset the log.
    if (identity !== beforeCheckpoint.identity || salt !== beforeCheckpoint.salt) return false;
    // Without a log, our checkpoint had nothing to write, so any change came from another process.
    if (salt === undefined && version !== beforeCheckpoint.version) return false;
  }
  if (mark.version === (beforeCheckpoint?.version ?? version)) {
    // The main file is as it was at the copy, so the current log holds every later change. Follow
    // that log, because a checkpoint during shutdown can change the main file.
    if (!beforeCheckpoint && salt !== undefined && salt !== mark.salt)
      await fs.writeFile(path, JSON.stringify({ ...mark, salt }));
    return true;
  }
  if (salt === undefined || mark.salt !== salt) return false;
  // A reader of a fully checkpointed database cannot pin this generation through shutdown.
  return beforeCheckpoint !== undefined || walHasUncheckpointedFrames(source);
}
