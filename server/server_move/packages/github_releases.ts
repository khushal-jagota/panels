import { createWriteStream } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import {
  fetch_release,
  release_api,
  release_request_headers,
  ReleaseHostBusy,
  says_later,
  UntrustedRelease,
} from '../../environments/release/source.ts';
import {
  APP_ARCHIVE_NAMES,
  ARCHIVE_MAX_COMPRESSED_BYTES,
} from '../../environments/release/configuration.ts';
import { find_trusted_publication } from '../../environments/release/published_releases.ts';
import type {
  ReleasePackage,
  TrustedPublication,
} from '../../environments/release/published_releases.ts';
import { RUNTIME_ARCHIVE_NAMES } from '../../environments/updates/machine/configuration.ts';
import { with_zip_member } from '../../environments/updates/zip.ts';
import type { AppManifest } from '../../environments/updates/contracts.ts';
import type { ServerMovePlatform } from '../contracts.ts';
import {
  SERVER_MOVE_PACKAGE_DOWNLOAD_SECONDS,
  SERVER_MOVE_RELEASE_REQUEST_SECONDS,
} from '../configuration.ts';
import type { ServerPackageSource } from './cache.ts';

const REFUSED = 'The release host refused the server package request.';
function cut_off(error: unknown): never {
  throw new ReleaseHostBusy('The answer of the release host was cut off.', { cause: error });
}
async function* whole(body: ReadableStream<Uint8Array>) {
  try {
    yield* Readable.fromWeb(body);
  } catch (error) {
    cut_off(error);
  }
}
export class GitHubReleaseServerPackages implements ServerPackageSource {
  private readonly repository: string;
  private readonly api: string;
  private readonly token_file: string | null;
  private readonly fetch: typeof fetch;
  constructor(
    repository: string,
    token_file: string | null,
    fetcher: typeof fetch = globalThis.fetch,
  ) {
    this.api = release_api(repository);
    this.repository = repository;
    this.token_file = token_file;
    this.fetch = fetcher;
  }
  private async get(path: string, signal: AbortSignal, binary = false): Promise<Response> {
    const headers = release_request_headers(
      this.token_file,
      binary ? 'application/octet-stream' : 'application/vnd.github+json',
    );
    let response: Response;
    try {
      response = await fetch_release(this.fetch, `${this.api}/${path}`, headers, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof UntrustedRelease) throw error;
      throw new ReleaseHostBusy('The release host is unavailable.', { cause: error });
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw says_later(response) ? new ReleaseHostBusy(REFUSED) : new Error(REFUSED);
    }
    return response;
  }
  private async json(path: string, signal: AbortSignal, binary = false): Promise<unknown> {
    const request = AbortSignal.any([
      signal,
      AbortSignal.timeout(SERVER_MOVE_RELEASE_REQUEST_SECONDS * 1000),
    ]);
    const response = await this.get(path, request, binary);
    const text = await response.text().catch(cut_off);
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new Error(REFUSED, { cause: error });
    }
  }
  async download(
    platform: ServerMovePlatform,
    revision: string,
    archive: string,
    signal: AbortSignal,
  ): Promise<{ manifest: AppManifest; archive_sha256: string }> {
    const published = await this.save(
      { system: platform, role: 'home' },
      APP_ARCHIVE_NAMES,
      revision,
      archive,
      signal,
    );
    return {
      manifest: published.selected.manifest as AppManifest,
      archive_sha256: published.archive_sha256,
    };
  }
  /** The machine code of one release for a Linux computer. The caller checks the fingerprint. */
  async download_linux_machine(
    revision: string,
    archive: string,
    signal: AbortSignal,
  ): Promise<{ archive_sha256: string }> {
    const linux = { system: 'linux', role: 'executor' } as const;
    return await this.save(linux, RUNTIME_ARCHIVE_NAMES.linux, revision, archive, signal);
  }
  private async save(
    wanted: ReleasePackage,
    member: readonly string[],
    revision: string,
    archive: string,
    signal: AbortSignal,
  ): Promise<TrustedPublication> {
    const deadline = AbortSignal.any([
      signal,
      AbortSignal.timeout(SERVER_MOVE_PACKAGE_DOWNLOAD_SECONDS * 1000),
    ]);
    const published = await find_trusted_publication({
      repository: this.repository,
      package: wanted,
      revision,
      read_page: (page) => this.json(`releases?per_page=100&page=${page}`, deadline),
      read_proof: (id) => this.json(`releases/assets/${id}`, deadline, true),
    });
    if (published === null)
      throw new Error(
        `No ${wanted.system} ${wanted.role === 'home' ? 'server' : 'machine'} package is published for ${revision}.`,
      );
    const work = await mkdtemp(join(dirname(archive), '.asset-'));
    try {
      const zip = join(work, 'asset.zip');
      const response = await this.get(`releases/assets/${published.artifact_id}`, deadline, true);
      if (response.body === null) throw new Error(REFUSED);
      const output = await open(zip, 'wx', 0o600);
      try {
        let received = 0;
        for await (const chunk of whole(response.body as ReadableStream<Uint8Array>)) {
          deadline.throwIfAborted();
          received += (chunk as Uint8Array).byteLength;
          if (received > ARCHIVE_MAX_COMPRESSED_BYTES)
            throw new UntrustedRelease(
              'The release download is larger than a server package can be.',
            );
          await output.write(chunk);
        }
      } finally {
        await output.close();
      }
      await with_zip_member(zip, member, (input) =>
        pipeline(input, createWriteStream(archive, { flags: 'wx', mode: 0o600 }), {
          signal: deadline,
        }),
      );
    } finally {
      await rm(work, { recursive: true, force: true });
    }
    return published;
  }
}
