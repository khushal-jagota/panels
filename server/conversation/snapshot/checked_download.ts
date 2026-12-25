/** Vendor downloads: HTTPS on every hop, whole or not at all, and checked before anything runs. */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, mkdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { extract } from 'tar';
import type {
  AccountInstallPlatform,
  ArchiveAccountInstall,
} from '../../drivers/core/account_install.ts';

/** An install that stopped for a reason the person can act on. The message is shown as it is. */
export class AccountInstallStopped extends Error {}

const REDIRECT_LIMIT = 5;
const TEXT_LIMIT_BYTES = 1024 * 1024;
const MIB = 1024 * 1024;
/** Far above what each download is today, and far below a disk. */
export const SCRIPT_LIMIT_BYTES = 5 * MIB;
export const ARCHIVE_LIMIT_BYTES = 512 * MIB;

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
): Promise<{ response: Response; url: URL }> {
  let url = new URL(address);
  for (let hop = 0; hop <= REDIRECT_LIMIT; hop++) {
    if (url.protocol !== 'https:')
      throw new AccountInstallStopped(`${url.host} sent the download away from HTTPS.`);
    let response: Response;
    try {
      response = await fetch(url, { redirect: 'manual', signal });
    } catch (cause) {
      signal?.throwIfAborted();
      throw new AccountInstallStopped(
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
    if (!response.ok || response.body === null)
      throw new AccountInstallStopped(
        `${url.host} answered ${response.status} for the download. Try again later.`,
      );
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
/** Writes the whole answer beside `path` first, so a cut download never has its name. */
export async function download_file(
  address: string,
  path: string,
  algorithm: 'sha256' | 'sha512',
  limit_bytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  const { response } = await open(address, signal);
  const too_large = () =>
    new AccountInstallStopped(`${new URL(address).host} sent more than expected.`);
  if (Number(response.headers.get('content-length') ?? 0) > limit_bytes) {
    await response.body?.cancel();
    throw too_large();
  }
  const hash = createHash(algorithm);
  let length = 0;
  await mkdir(dirname(path), { recursive: true });
  try {
    await pipeline(
      Readable.fromWeb(response.body as never),
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          hash.update(chunk);
          length += chunk.length;
          if (length > limit_bytes) throw too_large();
          yield chunk;
        }
      },
      createWriteStream(path + '.part', { flags: 'wx', mode: 0o600 }),
      { signal },
    );
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof AccountInstallStopped) throw cause;
    if (disk_is_full(cause)) throw new AccountInstallStopped(DISK_FULL, { cause });
    throw new AccountInstallStopped('The download stopped before its end. Try again.', { cause });
  }
  const expected = response.headers.get('content-length');
  if (expected !== null && !response.headers.has('content-encoding') && Number(expected) !== length)
    throw new AccountInstallStopped('The download stopped before its end. Try again.');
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
