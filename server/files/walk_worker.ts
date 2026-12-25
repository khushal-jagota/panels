/** Walks an owner's whole folder with direct file reads, off the server's main thread. */
import { lstatSync, opendirSync } from 'node:fs';
import { join } from 'node:path';
import { answer_requests } from '../core/request_worker.ts';
import type { ArtifactEntry, DocumentCount, WalkRequest } from './contracts.ts';
import { attempt, foldDirectory } from './logic/listing.ts';
import { private_name, unsafe_root } from './catalog/folder.ts';

/** Bound both wide directories and deep trees. Stop reading as soon as the heading
 * has a lower bound. The separate paged listing remains complete. */
function count_documents(root: string, ticket: boolean): DocumentCount {
  const pending = unsafe_root(root) ? [] : [root];
  let files = 0,
    entries = 0,
    folders = 0;
  while (pending.length) {
    if (++folders > 2048) return { files, truncated: true };
    const folder = pending.pop()!;
    const index = join(folder, 'index.html');
    if (folder !== root && attempt(index, null, () => lstatSync(index))?.isFile()) {
      files++;
      continue;
    }
    const dir = attempt(folder, null, () => opendirSync(folder, { bufferSize: 256 }));
    if (!dir) continue;
    try {
      for (let child = dir.readSync(); child; child = dir.readSync()) {
        if (++entries > 32768) return { files, truncated: true };
        if (folder === root && private_name(root, ticket, child.name)) continue;
        if (child.isFile()) files++;
        else if (child.isDirectory()) pending.push(join(folder, child.name));
      }
    } finally {
      dir.closeSync();
    }
  }
  return { files };
}
answer_requests((request: WalkRequest): DocumentCount | ArtifactEntry[] =>
  request.walk === 'count'
    ? count_documents(request.root, request.ticket)
    : foldDirectory(request.root, request.prefix),
);
