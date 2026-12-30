import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, open, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { INSTALLED_NAMES } from '../installation_names';
import { UpdateFault } from './failures';

const ARCHIVE_LIMIT = 256 * 1024 * 1024;
const LISTING_LIMIT = 16 * 1024 * 1024;

function checkDigest(actual: string, expected: string): void {
  if (actual !== expected) throw new UpdateFault('checksum', 'The Linux app download does not match the signed list.');
}

export async function saveLinuxArchive(response: Response, file: string, sha512: string): Promise<void> {
  if (!response.ok || !response.body) throw new UpdateFault('download', 'The Linux app download failed.');
  const hash = createHash('sha512');
  const input = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream);
  const handle = await open(file, 'wx', 0o400);
  try {
    let size = 0;
    await pipeline(input, async function* (chunks) {
      for await (const chunk of chunks) {
        size += chunk.length;
        if (size > ARCHIVE_LIMIT) throw new UpdateFault('download', 'The Linux app download is too large.');
        hash.update(chunk);
        yield chunk;
      }
    }, handle.createWriteStream());
    checkDigest(hash.digest('base64'), sha512);
  } catch (error) {
    await rm(file, { force: true });
    throw error;
  } finally {
    await handle.close();
  }
}

function tar(bytes: Buffer, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const fail = (error: Error | null) => reject(new UpdateFault('verify', 'Cannot unpack the Linux app.', error));
    const child = execFile('/usr/bin/tar', args, { maxBuffer: LISTING_LIMIT, env: { LC_ALL: 'C' } }, (error, output, warnings) => {
      if (error || warnings) fail(error);
      else resolve(output);
    });
    child.stdin!.on('error', fail).end(bytes);
  });
}

async function checkedBytes(file: string, sha512: string) {
  const handle = await open(file, 'r');
  let bytes: Buffer;
  try {
    const { size } = await handle.stat();
    if (size > ARCHIVE_LIMIT) throw new UpdateFault('verify', 'The saved Linux app is too large.');
    bytes = Buffer.alloc(size);
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await handle.read(bytes, offset, size - offset);
      if (!bytesRead) throw new UpdateFault('verify', 'The saved Linux app is incomplete.');
      offset += bytesRead;
    }
  } finally {
    await handle.close();
  }
  checkDigest(createHash('sha512').update(bytes).digest('base64'), sha512);
  return bytes;
}

export async function archiveBridge(file: string, sha512: string, version: string): Promise<number> {
  const bytes = await checkedBytes(file, sha512);
  const release = JSON.parse(await tar(bytes, ['-xOzf', '-', './' + INSTALLED_NAMES.linux_app_release.newest]));
  if (release.version !== version || !Number.isSafeInteger(release.bridge) || release.bridge < 1)
    throw new UpdateFault('verify', 'Unexpected Linux app version.');
  return release.bridge;
}

export async function unpackLinuxArchive(file: string, sha512: string, destination: string): Promise<void> {
  // Both tar calls read the same checked bytes, even if the file is replaced.
  const bytes = await checkedBytes(file, sha512);
  // Only list with -P. Otherwise tar strips leading slashes before we see them.
  const entries = await tar(bytes, ['-Ptvzf', '-', '--numeric-owner', '--quoting-style=escape']);
  for (const entry of entries.trimEnd().split('\n')) {
    const path = /^[-d]\S+\s+\d+\/\d+\s+\d+\s+\S+\s+\S+ (\.\/[^\\]*)$/.exec(entry)?.[1];
    if (!path || path.split('/').includes('..'))
      throw new UpdateFault('verify', 'Unexpected path or link in the Linux app.');
  }
  await mkdir(destination, { mode: 0o700 });
  await tar(bytes, ['-xzf', '-', '--no-same-owner', '--no-same-permissions', '-C', destination]);
}
