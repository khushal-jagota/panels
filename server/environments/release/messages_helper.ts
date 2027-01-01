/** The signed Messages helper as a small file of its own. A new Mac gets it from the release of its home. */
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { create, extract } from 'tar';
import { MAC_RUNTIME_MESSAGES_HELPER } from '../../installation/service_definition.ts';
import { sha256_file } from '../backup/evidence.ts';
import { ARCHIVE_GZIP_LEVEL } from './configuration.ts';

export const MESSAGES_HELPER_FILE = 'messages-helper.tar.gz';

/** Takes the helper out of the signed package for Macs, and writes it into this folder. */
export async function write_messages_helper(mac_runtime_archive: string, folder: string) {
  const work = await mkdtemp(join(folder, '.messages-helper-'));
  const file = join(folder, MESSAGES_HELPER_FILE);
  try {
    await extract({
      file: mac_runtime_archive,
      cwd: work,
      filter: (path) =>
        path.replace(/^\.\//, '').startsWith(MAC_RUNTIME_MESSAGES_HELPER + '/Contents/'),
    });
    await stat(join(work, MAC_RUNTIME_MESSAGES_HELPER, 'Contents/_CodeSignature/CodeResources'));
    await create(
      {
        cwd: join(work, dirname(MAC_RUNTIME_MESSAGES_HELPER)),
        file,
        gzip: { level: ARCHIVE_GZIP_LEVEL },
        portable: true,
      },
      [basename(MAC_RUNTIME_MESSAGES_HELPER)],
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  return { archive_sha256: await sha256_file(file), archive_size: (await stat(file)).size };
}
