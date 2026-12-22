/** Hashes one borrowed file descriptor per request, off the server's main thread. */
import { createHash } from 'node:crypto';
import { readSync } from 'node:fs';
import { answer_requests } from '../core/request_worker.ts';
import { FILE_CHUNK_BYTES } from './configuration.ts';

answer_requests((fd: number): readonly [string, number] => {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(FILE_CHUNK_BYTES);
  let byte_count = 0;
  for (;;) {
    const read = readSync(fd, buffer, 0, buffer.length, byte_count);
    if (read === 0) break;
    hash.update(buffer.subarray(0, read));
    byte_count += read;
  }
  return [hash.digest('hex'), byte_count];
});
