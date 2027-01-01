/** Repository-scoped external reads. Credentials stay outside records and errors. */
import { createHash } from 'node:crypto';
import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { is_record } from '../../core/records.ts';
import { UpdateProviderUnavailable } from './contracts.ts';
import type { PublishedUpdate, UpdateProvider } from './contracts.ts';
import { UPDATE_AVAILABILITY_REFRESH_SECONDS } from './configuration.ts';
import { parse_release } from './codec.ts';
import { LINUX_HOME } from '../release/contracts.ts';
import type { RuntimeTarget } from '../release/contracts.ts';
import { ARCHIVE_MAX_COMPRESSED_BYTES } from '../release/configuration.ts';
import { find_trusted_publication } from '../release/published_releases.ts';
import type { ReleasePackage } from '../release/published_releases.ts';
import {
  fetch_release,
  release_api,
  release_request_headers,
  says_later,
  UntrustedRelease,
} from '../release/source.ts';

function cancel_failed(error: unknown): void {
  if (error instanceof Error && error.name === 'AbortError') return;
  console.warn('repository update response cancel failed', error);
}
/** Only an answer that can pass by itself counts as unavailable. */
function refused(response: Response, message: string): Error {
  return says_later(response) ? new UpdateProviderUnavailable(message) : new Error(message);
}
export interface GitHubUpdateProviderOptions {
  fetch?: typeof fetch;
  target?: RuntimeTarget;
}
export class GitHubUpdateProvider implements UpdateProvider {
  readonly repository: string;
  private readonly api: string;
  readonly refresh_interval_seconds: number;
  private readonly token_file: string | null;
  private readonly fetch: typeof fetch;
  private readonly target: RuntimeTarget;
  constructor(
    repository: string,
    token_file: string | null,
    options: GitHubUpdateProviderOptions = {},
  ) {
    this.api = release_api(repository);
    this.repository = repository;
    this.token_file = token_file;
    this.refresh_interval_seconds =
      token_file === null ? 15 * 60 : UPDATE_AVAILABILITY_REFRESH_SECONDS;
    this.fetch = options.fetch ?? globalThis.fetch;
    this.target = options.target ?? LINUX_HOME;
  }
  private async request(path: string, accept?: string): Promise<Response> {
    const headers = release_request_headers(this.token_file, accept);
    let response: Response;
    const controller = new AbortController();
    const network_read = async <T>(read: () => Promise<T>): Promise<T> => {
      const timer = setTimeout(() => controller.abort(), 30_000);
      try {
        return await read();
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      response = await network_read(() =>
        fetch_release(this.fetch, `${this.api}/${path}`, headers, controller.signal),
      );
    } catch (error) {
      controller.abort();
      if (error instanceof UntrustedRelease) throw error;
      throw new UpdateProviderUnavailable(
        'The repository update service is unavailable or its result is uncertain.',
        {
          cause: error,
        },
      );
    }
    if (!response.ok) {
      controller.abort();
      await response.body?.cancel().catch(cancel_failed);
      throw refused(response, 'The repository update service refused the operation.');
    }
    if (response.body === null) {
      controller.abort();
      return response;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    try {
      for (;;) {
        const { value, done } = await network_read(() => reader.read());
        if (done) break;
        chunks.push(value);
      }
    } catch (error) {
      throw new UpdateProviderUnavailable(
        'The repository update service is unavailable or its result is uncertain.',
        {
          cause: error,
        },
      );
    } finally {
      controller.abort();
      await reader.cancel().catch(cancel_failed);
      reader.releaseLock();
    }
    return new Response(Buffer.concat(chunks), {
      status: response.status,
      headers: response.headers,
    });
  }
  private async json(path: string, accept?: string): Promise<unknown> {
    const response = await this.request(path, accept);
    try {
      return JSON.parse(await response.text());
    } catch (error) {
      throw new UpdateProviderUnavailable('The repository update service refused the operation.', {
        cause: error,
      });
    }
  }
  private published(
    chosen: ReleasePackage,
    only: { readonly proof_artifact_id?: number; readonly revision?: string },
  ) {
    return find_trusted_publication({
      repository: this.repository,
      package: chosen,
      ...only,
      read_page: (page) => this.json(`releases?per_page=100&page=${page}`),
      read_proof: (id) => this.json(`releases/assets/${id}`, 'application/octet-stream'),
    });
  }
  async messages_helper(app_sha: string, signal: AbortSignal): Promise<Buffer> {
    const publication = await this.published(
      { system: 'darwin', role: 'executor' },
      { revision: app_sha },
    );
    signal.throwIfAborted();
    const helper = publication?.payload.messages_helper;
    if (!is_record(helper) || !Number.isSafeInteger(helper.artifact_id))
      throw new UntrustedRelease('This release has no Messages helper.');
    const folder = await mkdtemp(join(tmpdir(), 'messages-helper-'));
    try {
      const file = join(folder, 'helper');
      await this.download_artifact(helper.artifact_id as number, file, signal);
      const bytes = await readFile(file);
      if (createHash('sha256').update(bytes).digest('hex') !== helper.archive_sha256)
        throw new UntrustedRelease('The Messages helper differs from its release.');
      return bytes;
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
  async available(proof_artifact_id?: number): Promise<PublishedUpdate | null> {
    const { system, role } = this.target;
    const publication = await this.published({ system, role }, { proof_artifact_id });
    if (publication === null) return null;
    const release = parse_release({
      ...publication.payload,
      ...publication.selected,
      proof_artifact_id: publication.proof_artifact_id,
    });
    if (release.parts === undefined)
      throw new Error('Publication identity differs from trusted repository evidence.');
    return release;
  }
  async download_artifact(
    artifact_id: number,
    destination: string,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted();
    const headers = release_request_headers(this.token_file, 'application/octet-stream');
    const controller = new AbortController();
    const request_signal = signal
      ? AbortSignal.any([controller.signal, signal])
      : controller.signal;
    // The timeout bounds each network read, not the whole archive; do not time a disk write or
    // request another chunk during it.
    const network_read = async <T>(read: () => Promise<T>): Promise<T> => {
      const timer = setTimeout(() => controller.abort(), 60_000);
      try {
        const result = await read();
        signal?.throwIfAborted();
        return result;
      } catch (error) {
        controller.abort();
        signal?.throwIfAborted();
        if (error instanceof UntrustedRelease) throw error;
        throw new UpdateProviderUnavailable('The repository update download did not complete.', {
          cause: error,
        });
      } finally {
        clearTimeout(timer);
      }
    };
    const response = await network_read(() =>
      fetch_release(
        this.fetch,
        `${this.api}/releases/assets/${artifact_id}`,
        headers,
        request_signal,
      ),
    );
    if (!response.ok) {
      controller.abort();
      await response.body?.cancel().catch(cancel_failed);
      throw refused(response, 'The repository update service refused the download.');
    }
    if (response.body === null) {
      controller.abort();
      throw new UpdateProviderUnavailable('The repository update download did not complete.');
    }
    const reader = response.body.getReader();
    let output: Awaited<ReturnType<typeof open>> | undefined;
    try {
      output = await open(destination, 'wx');
      let received = 0;
      for (;;) {
        const { value, done } = await network_read(() => reader.read());
        if (done) break;
        received += value.byteLength;
        if (received > ARCHIVE_MAX_COMPRESSED_BYTES)
          throw new UntrustedRelease(
            'The release download is larger than a server package can be.',
          );
        let offset = 0;
        while (offset < value.byteLength) {
          signal?.throwIfAborted();
          const { bytesWritten } = await output.write(value, offset, value.byteLength - offset);
          offset += bytesWritten;
        }
      }
    } finally {
      controller.abort();
      await reader.cancel().catch(cancel_failed);
      reader.releaseLock();
      await output?.close();
    }
    signal?.throwIfAborted();
  }
}
