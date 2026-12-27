/** Vendor downloads: HTTPS on every hop, whole or not at all, and checked before anything runs. */
import { createHash } from 'node:crypto';
import { chmod, mkdir, open as open_file, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { extract } from 'tar';
import type {
  AccountInstallPlatform,
  ArchiveAccountInstall,
} from '../../drivers/core/account_install.ts';

/** An install that stopped for a reason the person can act on. The message is shown as it is. */
export class AccountInstallStopped extends Error {}

/** The answer is larger than the caller allows. */
export class DownloadIsTooLarge extends AccountInstallStopped {}
/** The line went away or the host has a problem, so a later request can work. */
class StoppedForNow extends AccountInstallStopped {}

const REDIRECT_LIMIT = 5;
const TEXT_LIMIT_BYTES = 1024 * 1024;
const MIB = 1024 * 1024;
/** Far above what each download is today, and far below a disk. */
export const SCRIPT_LIMIT_BYTES = 5 * MIB;
export const ARCHIVE_LIMIT_BYTES = 512 * MIB;
/** After this long without data, a new request takes the place of the one that waits. */
const ASK_AGAIN_MS = 15_000;
const BETWEEN_REQUESTS_MS = 3_000;

/** Whether an error, or what caused it, is a disk or a quota that is used up. */
export function disk_is_full(error: unknown): boolean {
  for (let at = error; at instanceof Error; at = at.cause)
    if (['ENOSPC', 'EDQUOT'].includes((at as NodeJS.ErrnoException).code ?? '')) return true;
  return false;
}
export const DISK_FULL = 'The disk of this machine is full. Free some space, then try again.';

/** Follows redirects itself, because `fetch` would also follow one to plain HTTP. */
async function open(
  address: string,
  signal?: AbortSignal,
  from = 0,
): Promise<{ response: Response; url: URL }> {
  let url = new URL(address);
  for (let hop = 0; hop <= REDIRECT_LIMIT; hop++) {
    if (url.protocol !== 'https:')
      throw new AccountInstallStopped(`${url.host} sent the download away from HTTPS.`);
    let response: Response;
    try {
      response = await fetch(url, {
        redirect: 'manual',
        signal,
        ...(from > 0 && { headers: { Range: `bytes=${from}-` } }),
      });
    } catch (cause) {
      signal?.throwIfAborted();
      throw new StoppedForNow(
        `This machine could not reach ${url.host}. Check its internet connection, then try again.`,
        { cause },
      );
    }
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location !== null) {
      await response.body?.cancel();
      url = new URL(location, url);
      continue;
    }
    if (!response.ok || response.body === null) {
      const Stopped =
        response.status === 429 || response.status >= 500 ? StoppedForNow : AccountInstallStopped;
      throw new Stopped(
        `${url.host} answered ${response.status} for the download. Try again later.`,
      );
    }
    return { response, url };
  }
  throw new AccountInstallStopped(`${url.host} redirected the download too often.`);
}
/** Where an address leads after its redirects. The page itself is not read. */
async function final_address(address: string, signal?: AbortSignal): Promise<string> {
  const { response, url } = await open(address, signal);
  await response.body!.cancel();
  return url.href;
}
export async function download_text(address: string, signal?: AbortSignal): Promise<string> {
  const { response } = await open(address, signal);
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of Readable.fromWeb(response.body as never)) {
    chunks.push(chunk as Buffer);
    length += (chunk as Buffer).length;
    if (length > TEXT_LIMIT_BYTES)
      throw new AccountInstallStopped(`${new URL(address).host} sent more than expected.`);
  }
  return Buffer.concat(chunks).toString('utf8');
}
export interface DownloadOptions {
  /** All bytes that are here. Fewer than before when a host sends the whole file again. */
  progress?(bytes: number): void;
  /**
   * When the line goes away in the middle, new requests go on from the last byte for this long
   * without data. Without it, the download stops at once.
   */
  readonly continue_ms?: number;
}
/** Writes the whole answer beside `path` first, so a cut download never has its name. */
export async function download_file(
  address: string,
  path: string,
  algorithm: 'sha256' | 'sha512',
  limit_bytes: number,
  signal?: AbortSignal,
  { progress, continue_ms = 0 }: DownloadOptions = {},
): Promise<Buffer> {
  const stopped = (cause?: unknown) =>
    new StoppedForNow('The download stopped before its end. Try again.', { cause });
  const too_large = () =>
    new DownloadIsTooLarge(`${new URL(address).host} sent more than expected.`);
  let hash = createHash(algorithm);
  let length = 0;
  let total: number | null = null;
  let last_data = performance.now();
  /** Returns at the end of the answer. */
  const read_on = async (): Promise<void> => {
    const silence = new AbortController();
    const timer =
      continue_ms > 0 ? setTimeout(() => silence.abort(stopped()), ASK_AGAIN_MS) : undefined;
    const signals = AbortSignal.any([silence.signal, ...(signal ? [signal] : [])]);
    try {
      const { response } = await open(address, signals, length);
      const declared = response.headers.has('content-encoding')
        ? null
        : response.headers.get('content-length');
      if (response.status === 206) {
        if (!response.headers.get('content-range')?.startsWith(`bytes ${length}-`)) {
          await response.body?.cancel();
          throw new AccountInstallStopped(`${new URL(address).host} sent another part.`);
        }
      } else {
        // Also when a host does not continue and sends the whole file again.
        await file.truncate(0);
        hash = createHash(algorithm);
        length = 0;
        total = declared === null ? null : Number(declared);
        if (total !== null && total > limit_bytes) {
          await response.body?.cancel();
          throw too_large();
        }
      }
      for await (const chunk of Readable.fromWeb(response.body as never, { signal: signals })) {
        timer?.refresh();
        last_data = performance.now();
        if (length + (chunk as Buffer).length > limit_bytes) throw too_large();
        await file.appendFile(chunk as Buffer);
        hash.update(chunk as Buffer);
        length += (chunk as Buffer).length;
        progress?.(length);
      }
      if (total !== null && length < total) throw stopped();
    } catch (error) {
      if (disk_is_full(error)) throw new AccountInstallStopped(DISK_FULL, { cause: error });
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
  await mkdir(dirname(path), { recursive: true });
  const file = await open_file(path + '.part', 'ax', 0o600);
  try {
    for (;;) {
      try {
        await read_on();
        break;
      } catch (cause) {
        signal?.throwIfAborted();
        const is_final =
          cause instanceof AccountInstallStopped && !(cause instanceof StoppedForNow);
        const may_go_on = length > 0 && performance.now() - last_data < continue_ms;
        if (is_final || !may_go_on)
          throw cause instanceof AccountInstallStopped ? cause : stopped(cause);
        await wait(BETWEEN_REQUESTS_MS, undefined, { signal });
      }
    }
  } finally {
    await file.close();
  }
  if (total !== null && total !== length) throw stopped();
  await rename(path + '.part', path);
  return hash.digest();
}
/** The SHA-256 that a vendor's list gives for one file name, or null. */
export function listed_sha256(list: string, file: string): string | null {
  for (const line of list.split('\n')) {
    const match = /^([0-9a-f]{64})\s+\*?(\S+)\s*$/i.exec(line);
    if (match !== null && match[2] === file) return match[1]!.toLowerCase();
  }
  return null;
}
export function account_install_platform(): AccountInstallPlatform {
  const platform = `${process.platform}-${process.arch}`;
  if (platform !== 'linux-x64' && platform !== 'darwin-arm64')
    throw new AccountInstallStopped('This kind of machine has no download for this agent.');
  return platform;
}
/** Returns the place of the checked program below `prefix`. */
export async function install_archive(
  source: ArchiveAccountInstall,
  prefix: string,
  unzip: (path: string, program: string) => Promise<void>,
  signal?: AbortSignal,
): Promise<string> {
  const read = source.version.from === 'final_address' ? final_address : download_text;
  const version = source.version.pattern.exec(await read(source.version.address, signal))?.[1];
  if (version === undefined || !/^[\w.+-]+$/.test(version))
    throw new AccountInstallStopped('The vendor did not name a current version. Try again later.');
  const platform = source.platforms[account_install_platform()];
  const address = (text: string) =>
    text.replaceAll('{version}', version).replaceAll('{platform}', platform);
  const archive = address(source.archive);
  const file = basename(new URL(archive).pathname);
  const expected = listed_sha256(await download_text(address(source.checksum), signal), file);
  if (expected === null)
    throw new AccountInstallStopped(
      `The vendor published no checksum for ${file}, so it was not installed. Try again later.`,
    );
  const path = join(prefix, file);
  const digest = await download_file(archive, path, 'sha256', ARCHIVE_LIMIT_BYTES, signal);
  if (digest.toString('hex') !== expected)
    throw new AccountInstallStopped(
      `${file} does not match the vendor's checksum, so it was not installed. Try again later.`,
    );
  // Only the program leaves the archive. Everything else in it stays packed.
  const program = source.program.replaceAll('{name}', file.replace(/\.(?:tar\.gz|tgz|zip)$/, ''));
  if (file.endsWith('.zip')) await unzip(path, program);
  else await extract({ file: path, cwd: prefix, strict: true }, [program]);
  await rm(path);
  await chmod(join(prefix, program), 0o755);
  return program;
}
