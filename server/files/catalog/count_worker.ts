/** Counts an owner's documents in one walk, off the server's main thread. */
import { lstatSync, opendirSync, type Dir } from 'node:fs';
import { join } from 'node:path';
import { answer_requests } from '../../core/request_worker.ts';
import type { DocumentCount, DocumentCountRequest } from '../contracts.ts';
import { absent } from '../logic/listing.ts';
import { private_name, unsafe_root } from './folder.ts';

function attempt<T>(path: string, read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    return absent(path, null)(error);
  }
}
/** Bound both wide directories and deep trees. Stop reading as soon as the heading
 * has a lower bound. The separate paged listing remains complete. */
function count_documents({ root, ticket }: DocumentCountRequest): DocumentCount {
  const pending = unsafe_root(root) ? [] : [root];
  let files = 0,
    entries = 0,
    folders = 0;
  while (pending.length) {
    if (++folders > 2048) return { files, truncated: true };
    const folder = pending.pop()!;
    const index = join(folder, 'index.html');
    if (folder !== root && attempt(index, () => lstatSync(index))?.isFile()) {
      files++;
      continue;
    }
    const dir = attempt<Dir>(folder, () => opendirSync(folder, { bufferSize: 256 }));
    if (!dir) continue;
    try {
      for (let child = dir.readSync(); child; child = dir.readSync()) {
        if (++entries > 32768) return { files, truncated: true };
        if (folder === root && private_name(ticket, child.name)) continue;
        if (child.isFile()) files++;
        else if (child.isDirectory()) pending.push(join(folder, child.name));
      }
    } finally {
      dir.closeSync();
    }
  }
  return { files };
}
answer_requests(count_documents);
