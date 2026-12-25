/** The machine code for a box: the Linux package of the release that this home runs. */
import { mkdir, mkdtemp, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ReleaseHostBusy } from '../../environments/release/source.ts';
import { sha256_file } from '../../environments/server_state/checksums.ts';
import { BoxRefusal } from '../host/contracts.ts';

export interface MachinePackage {
  readonly path: string;
  readonly revision: string;
  readonly sha256: string;
  readonly size: number;
}
export interface MachinePackageSource {
  download_linux_machine(
    revision: string,
    archive: string,
    signal: AbortSignal,
  ): Promise<{ readonly archive_sha256: string }>;
}
const ENDING = '.tar.gz';

export class MachinePackages {
  private readonly root: string;
  private readonly revision: string;
  private readonly source: MachinePackageSource;
  private fetching: Promise<MachinePackage> | null = null;
  constructor(root: string, revision: string, source: MachinePackageSource) {
    this.root = root;
    this.revision = revision;
    this.source = source;
  }
  /** Boxes that start together share one download. */
  get(signal: AbortSignal): Promise<MachinePackage> {
    return (this.fetching ??= this.find(signal).finally(() => (this.fetching = null)));
  }
  private async find(signal: AbortSignal): Promise<MachinePackage> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    for (const name of await readdir(this.root)) {
      const [revision, sha256] = name.replace(ENDING, '').split('-');
      const path = join(this.root, name);
      if (revision === this.revision && sha256 && (await sha256_file(path)) === sha256)
        return await this.described(path, sha256);
      // A package of an earlier release, a damaged one, or a download that the home did not end.
      await rm(path, { recursive: true, force: true });
    }
    const work = await mkdtemp(join(this.root, 'download-'));
    try {
      const archive = join(work, `machine${ENDING}`);
      const { archive_sha256 } = await this.source
        .download_linux_machine(this.revision, archive, signal)
        .catch((error: unknown) => {
          const timed_out = error instanceof Error && error.name === 'TimeoutError';
          if (!timed_out && !(error instanceof ReleaseHostBusy)) throw error;
          throw new BoxRefusal('busy', 'The machine code did not arrive from GitHub.', null, {
            cause: error,
          });
        });
      if ((await sha256_file(archive)) !== archive_sha256)
        throw new Error('The machine package differs from its release.');
      const path = join(this.root, `${this.revision}-${archive_sha256}${ENDING}`);
      await rename(archive, path);
      return await this.described(path, archive_sha256);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }
  private async described(path: string, sha256: string): Promise<MachinePackage> {
    return { path, revision: this.revision, sha256, size: (await stat(path)).size };
  }
}
