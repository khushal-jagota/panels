import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { UpdateFault } from './failures';

function checkDigest(actual: string, expected: string): void {
  if (actual !== expected) throw new UpdateFault('checksum', 'The Linux app download does not match the signed list.');
}

export async function saveLinuxArchive(response: Response, file: string, sha512: string): Promise<void> {
  if (!response.ok || !response.body) throw new UpdateFault('download', 'The Linux app download failed.');
  const hash = createHash('sha512');
  const input = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream);
  await pipeline(input, async function* (chunks) {
    for await (const chunk of chunks) {
      hash.update(chunk);
      yield chunk;
    }
  }, createWriteStream(file, { flags: 'wx', mode: 0o400 }));
  checkDigest(hash.digest('base64'), sha512);
}

function tar(bytes: Buffer, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('/usr/bin/tar', args, { env: { LC_ALL: 'C' } }, (error, output, warnings) => {
      if (error || warnings) reject(new UpdateFault('verify', 'Cannot unpack the Linux app.', error));
      else resolve(output);
    });
    child.stdin!.on('error', reject).end(bytes);
  });
}

export async function unpackLinuxArchive(file: string, sha512: string, destination: string): Promise<void> {
  // Both tar calls read the same checked bytes, even if the file is replaced.
  const bytes = await readFile(file);
  checkDigest(createHash('sha512').update(bytes).digest('base64'), sha512);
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
