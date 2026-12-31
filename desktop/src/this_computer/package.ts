// One checked and unpacked release: find it, download it, check its checksum, unpack it, and throw
// it away. The download can start before the person chooses. It also removes the folders that a
// stopped install left.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync } from 'node:fs';
import { access, constants, lstat, open, readdir, rm, statfs } from 'node:fs/promises';
import { uptime } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { createGunzip } from 'node:zlib';
import type { ThisMacSetupView } from '../bridge';
import { INSTALLED_NAMES, type InstalledName } from '../installation_names';
import { releaseAssetNumber, findRelease, installationFile, releaseAtFixedAddress, PACKAGE_LIMITS, REPOSITORY_API, type SetupPackage, type SetupRelease } from './release';
import { system, words } from './system';

/** The installer runs from the app's folder and can outlive the app, so an entry there names it too. */
export const INSTALLER_ENTRY = 'installer-';
const MAX_REDIRECTS = 5;
/** After this long without data, the page says that there is no connection. */
const SAY_NO_CONNECTION_MS = 8_000;
/** After this long without data, a new request replaces the one that waits. */
const ASK_AGAIN_MS = 15_000;
const BETWEEN_REQUESTS_MS = 3_000;
const GIVE_UP_MS = 5 * 60_000;
const SILENCE_STEP_MS = 500;
/** What the release's installer keeps free: ARCHIVE_SPACE_RESERVE_BYTES in server/environments/release/configuration.ts. */
const KEPT_FREE_BYTES = 1024 ** 3;
/** An install holds the archive and three unpacked copies at its highest point, each about 3.3 times the download. */
const INSTALL_SPACE_PER_DOWNLOADED_BYTE = 11;
/** After some days macOS deletes temporary files that nothing reads, and a newer release can be out. */
const EARLY_PACKAGE_LASTS_MS = 24 * 60 * 60_000;

/** GitHub gave no answer or refused. It did not give wrong content. */
export class NotGiven extends Error {}
class MissingAssetProof extends NotGiven {}
/** GitHub refused, but the same request can work a moment later. */
class RefusedForNow extends NotGiven {}
/** The line went away in the middle of the download. The cause is for the person. */
class LineLost extends Error {}

async function orNull<T>(answer: Promise<T>): Promise<T | null> {
  try { return await answer; } catch (error) {
    if (error instanceof NotGiven) return null;
    throw error;
  }
}

export interface UnpackedRelease {
  release: SetupRelease;
  archive: string;
  payload: string;
  node: string;
  work: string;
  /** What the download had to fetch, in bytes. */
  size: number;
}

type Progress = Pick<Partial<ThisMacSetupView>, 'step' | 'size' | 'downloaded'>;

/** A download of the home that started before the person chose. */
interface EarlyDownload {
  abort: AbortController;
  startedAt: number;
  ended: Promise<{ unpacked: UnpackedRelease; files: Files } | { error: unknown }>;
  /** A choice then starts again, and shows a problem. */
  failed: boolean;
}

export interface ReleasePackageHost {
  fetch(url: string, init: RequestInit): Promise<Response>;
  changed(change: Progress): void;
  noConnection(none: boolean): void;
}

export class ReleasePackage {
  private early: EarlyDownload | null = null;
  /** The folder of the running download, for a quit that cannot wait. */
  private work: string | null = null;
  private child: ChildProcess | null = null;
  /** Nobody chose yet, so nothing shows. */
  private quiet = false;
  private progress: Progress = {};
  private offline = false;

  constructor(private readonly host: ReleasePackageHost) {}

  /** Download the newest home before the person chooses. A problem shows nowhere. */
  startEarly(): void {
    const abort = new AbortController();
    this.quiet = true;
    const early: EarlyDownload = {
      abort, startedAt: Date.now(), failed: false,
      ended: this.prepare(system.homePackage, undefined, abort.signal)
        .then(async (unpacked) => ({ unpacked, files: await filesIn(unpacked.payload) }))
        .catch((error: unknown) => { early.failed = true; return { error }; }),
    };
    this.early = early;
  }

  /** Stop the early download and delete its folder. */
  async dropEarly(): Promise<void> {
    const early = this.early;
    this.early = null;
    if (!early) return;
    early.abort.abort(new Error('The person chose something else.'));
    const ended = await early.ended;
    if ('unpacked' in ended) await remove(ended.unpacked.work);
  }

  /** The app closes now. A program of the system deletes the folder, so the quit does not wait. */
  leaveEarly(): void {
    if (!this.early) return;
    this.early.abort.abort(new Error('The app closed.'));
    this.child?.kill('SIGKILL');
    if (this.work) spawn('/bin/rm', ['-rf', this.work], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
    this.early = null;
  }

  /** Use a checked release in a folder that goes afterwards: the early download, or a new one. */
  async use<T>(wanted: SetupPackage, revision: string | undefined, signal: AbortSignal, use: (unpacked: UnpackedRelease) => Promise<T>): Promise<T> {
    const early = wanted === system.homePackage ? await this.takeEarly(signal) : null;
    this.quiet = false;
    const unpacked = early ?? await this.prepare(wanted, revision, signal);
    try {
      return await use(unpacked);
    } finally {
      await remove(unpacked.work);
    }
  }

  /** The early download, or null when it failed or its files are not whole. It goes on if it still runs. */
  private async takeEarly(signal: AbortSignal): Promise<UnpackedRelease | null> {
    const early = this.early;
    if (!early || early.failed || Date.now() - early.startedAt > EARLY_PACKAGE_LASTS_MS) {
      await this.dropEarly();
      return null;
    }
    this.early = null;
    const stop = () => early.abort.abort(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    this.quiet = false;
    this.host.changed(this.progress);
    this.host.noConnection(this.offline);
    const ended = await early.ended;
    signal.removeEventListener('abort', stop);
    if ('error' in ended) throw ended.error;
    const { unpacked, files } = ended;
    try {
      signal.throwIfAborted();
      if (!await isWhole(unpacked, files, signal)) {
        await remove(unpacked.work);
        return null;
      }
      const written = (await lstat(unpacked.archive)).size + [...files.values()].reduce((sum, { size }) => sum + size, 0);
      const problem = await tooLittleSpace(unpacked.work, unpacked.size, written);
      if (problem) throw new Error(problem);
      return unpacked;
    } catch (error) {
      await remove(unpacked.work);
      throw error;
    }
  }

  private changed(change: Progress): void {
    this.progress = { ...this.progress, ...change };
    if (!this.quiet) this.host.changed(change);
  }

  private noConnection(none: boolean): void {
    this.offline = none;
    if (!this.quiet) this.host.noConnection(none);
  }

  /** Download a checked release and unpack it. The caller deletes the folder. */
  private async prepare(wanted: SetupPackage, revision: string | undefined, signal: AbortSignal): Promise<UnpackedRelease> {
    this.progress = {};
    this.offline = false;
    this.work = null;
    const limits = PACKAGE_LIMITS[wanted];
    // The fixed address first. The list, with all its checks, when GitHub gives nothing there.
    let release = releaseAtFixedAddress(await orNull(this.readText(installationFile(revision), signal)), wanted, revision);
    let response = release && await orNull(this.get(release.address, 'application/octet-stream', signal));
    if (!release || !response) {
      release = await findRelease((path, accept) => this.readJson(path, signal, accept), wanted, revision);
      response = await this.get(release.address, 'application/octet-stream', signal);
    }
    mkdirSync(system.temporaryFolder(), { recursive: true });
    // Node resolves its entry module. Keep the path in its resolved form, as the script does.
    const work = realpathSync(mkdtempSync(join(system.temporaryFolder(), `${INSTALLED_NAMES.app_temporary_folder_prefix.newest}${process.pid}-`)));
    this.work = work;
    try {
      const zip = join(work, 'release.zip');
      try {
        await this.download(release, response, zip, limits.packed, signal);
      } catch (error) {
        // A resumed request can lose the fixed address proof after a partial download.
        if (!(error instanceof MissingAssetProof)) throw error;
        await rm(zip, { force: true });
        release = await findRelease((path, accept) => this.readJson(path, signal, accept), wanted, revision);
        response = await this.get(release.address, 'application/octet-stream', signal);
        await this.download(release, response, zip, limits.packed, signal);
      }
      const { size } = await lstat(zip);
      this.changed({ step: 'unpack' });
      const archive = await this.unpackArchive(zip, join(work, 'runtime.tar.gz'), limits.packed, signal);
      await checkDigest(archive, release.archiveSha256, signal);
      const payload = join(work, 'payload');
      mkdirSync(payload);
      await this.unpackPayload(archive, payload, limits.unpacked, signal);
      let node: string;
      try { node = system.runtime(payload, release.revision, wanted === system.machinePackage); }
      catch (error) {
        if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code)
          throw new Error('The download is damaged. Try again.', { cause: error });
        throw error;
      }
      if (!(await lstat(node)).isFile()) throw new Error('The download is damaged. Try again.');
      await access(node, constants.X_OK);
      signal.throwIfAborted();
      return { release, archive, payload, node, work, size };
    } catch (error) {
      await remove(work);
      throw error;
    }
  }

  /** One public GitHub address, with every redirect kept on HTTPS. `from` asks only for the bytes from there on. */
  private async get(url: string, accept: string, signal: AbortSignal, from = 0): Promise<Response> {
    const fixed = url.startsWith('https://github.com/');
    const suffix = fixed && url.slice(url.indexOf('/releases/download/'));
    let verified = false;
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      const response = await this.host.fetch(url, {
        headers: { Accept: accept, 'User-Agent': 'regular-staff-install', ...(from > 0 && { Range: `bytes=${from}-` }) },
        redirect: 'manual',
        signal,
      }).catch((error: unknown) => {
        signal.throwIfAborted();
        throw new NotGiven(error instanceof Error ? error.message : String(error), { cause: error });
      });
      const location = response.headers.get('location');
      if (response.status < 300 || response.status >= 400 || !location) {
        // GitHub answers 403 or 429 when one internet address asks too often in an hour.
        if (response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0'))
          throw new RefusedForNow('GitHub stopped the download, because this network asked too often. Try again in an hour.');
        if (!response.ok) {
          const Refusal = response.status >= 500 ? RefusedForNow : NotGiven;
          throw new Refusal(`GitHub refused the download (${response.status}). Try again later.`);
        }
        if (fixed && !verified) {
          await response.body?.cancel().catch(() => undefined);
          throw new MissingAssetProof('Missing asset address');
        }
        return response;
      }
      await response.body?.cancel().catch(() => undefined);
      if (url.startsWith(REPOSITORY_API + '/releases?')) throw new Error('The numbered release list cannot redirect.');
      const next = new URL(location, url);
      url = next.href;
      if (next.protocol !== 'https:') throw new Error('GitHub sent the download to an address that is not safe, so it stopped.');
      const numbered = releaseAssetNumber(next);
      if (!fixed) continue;
      if (verified) throw new MissingAssetProof('Unknown asset redirect');
      if (numbered) verified = true;
      else if (next.origin !== 'https://github.com') throw new MissingAssetProof('Unknown asset address');
      else if (url.replace(/^https:\/\/github\.com\/[a-zA-Z0-9-]+\/[\w.-]+\//, '/') !== suffix)
        throw new Error('GitHub redirected to a different release file.');
    }
    if (fixed) throw new MissingAssetProof('Too many redirects for the fixed address.');
    throw new Error('GitHub gave no working address for the download. Try again later.');
  }

  private async readJson(path: string, signal: AbortSignal, accept = 'application/vnd.github+json'): Promise<unknown> {
    return (await this.get(`${REPOSITORY_API}/${path}`, accept, signal)).json();
  }

  private async readText(address: string, signal: AbortSignal): Promise<string> {
    const response = await this.get(address, 'application/octet-stream', signal);
    return response.text().catch((error: unknown) => {
      signal.throwIfAborted();
      throw new NotGiven('GitHub did not send the whole file.', { cause: error });
    });
  }

  /**
   * Write the package to the file. When the line goes away, a new request to the release's own
   * address continues from the last byte. The address that GitHub forwards to can expire.
   */
  private async download(release: SetupRelease, first: Response, destination: string, limit: number, signal: AbortSignal): Promise<void> {
    const length = Number(first.headers.get('content-length'));
    const size = release.size ?? (length > 0 ? length : null);
    if (size !== null) {
      const problem = await tooLittleSpace(dirname(destination), size, 0);
      if (problem) {
        await first.body?.cancel().catch(() => undefined);
        throw new Error(problem);
      }
    }
    this.changed({ size, downloaded: 0 });
    let downloaded = 0;
    let shown = 0;
    const file = await open(destination, 'wx').catch(async (error: NodeJS.ErrnoException) => {
      await first.body?.cancel().catch(() => undefined);
      signal.throwIfAborted();
      if (error.code === 'ENOSPC') throw error;
      throw new Error(`Regular Staff could not save the download on this ${words.computer}. Try again.`, { cause: error });
    });
    // Only an open file starts the timer, because the `finally` below stops it.
    // Timers stand still while the computer sleeps, and a clock does not. So this counts the time awake.
    let silence = 0;
    const quiet = setInterval(() => {
      silence += SILENCE_STEP_MS;
      this.noConnection(silence >= SAY_NO_CONNECTION_MS);
    }, SILENCE_STEP_MS);
    try {
      for (let response: Response | null = first; ; response = null) {
        try {
          response ??= await this.continueAt(release.address, downloaded, signal);
          if (!response.body) throw new Error('GitHub sent no download. Try again.');
          // A server that does not continue sends the whole file again.
          if (downloaded > 0 && response.status !== 206) {
            await file.truncate(0);
            downloaded = shown = 0;
            this.changed({ downloaded });
          }
          for await (const chunk of chunks(response.body, signal)) {
            silence = 0;
            if (downloaded + chunk.length > limit) throw new Error('The download is larger than Regular Staff can be, so it stopped.');
            await file.write(chunk, 0, chunk.length, downloaded);
            downloaded += chunk.length;
            // About a hundred updates for the whole download, and the last one.
            if (downloaded - shown >= (size ?? 8_000_000) / 100) {
              shown = downloaded;
              this.changed({ downloaded });
            }
          }
          break;
        } catch (error) {
          signal.throwIfAborted();
          if (!(error instanceof LineLost)) throw error;
          if (downloaded === size) break;
          if (silence >= GIVE_UP_MS) throw error.cause;
          await wait(BETWEEN_REQUESTS_MS, undefined, { signal });
        }
      }
    } finally {
      clearInterval(quiet);
      await file.close();
    }
    this.noConnection(false);
    this.changed({ downloaded });
  }

  private async continueAt(address: string, from: number, signal: AbortSignal): Promise<Response> {
    const request = new AbortController();
    const timer = setTimeout(() => request.abort(new LineLost('no answer', { cause: new TypeError('terminated') })), ASK_AGAIN_MS);
    try {
      const response = await this.get(address, 'application/octet-stream', AbortSignal.any([signal, request.signal]), from);
      if (response.status !== 206 || response.headers.get('content-range')?.startsWith(`bytes ${from}-`)) return response;
      await response.body?.cancel().catch(() => undefined);
      throw new Error('GitHub sent another part of the download. Try again.');
    } catch (error) {
      if (error instanceof RefusedForNow) throw new LineLost('refused for now', { cause: error });
      if (error instanceof NotGiven && error.cause !== undefined) throw new LineLost('no answer', { cause: error.cause });
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The release ZIP holds exactly one sealed archive. Only that member is written, to a fixed name. */
  private async unpackArchive(zip: string, destination: string, limit: number, signal: AbortSignal): Promise<string> {
    const members = (await output('/usr/bin/unzip', ['-Z1', zip], signal)).split('\n').filter((name) => name.endsWith('.tar.gz'));
    if (members.length !== 1) throw new Error('The download is damaged. Try again.');
    const child = spawn('/usr/bin/unzip', ['-p', zip, members[0]!], { stdio: ['ignore', 'pipe', 'ignore'], signal });
    const exited = this.exit(child);
    try {
      await pipeline(child.stdout, atMost(limit), createWriteStream(destination, { flags: 'wx' }), { signal });
    } finally {
      child.stdout.destroy();
      await exited;
    }
    if (await exited !== 0) throw new Error('The download is damaged. Try again.');
    await rm(zip);
    return destination;
  }

  /** The exit of a program, or the reason that it did not start. A stopped one can write until then. */
  private exit(child: ChildProcess): Promise<number | null> {
    this.child = child;
    return new Promise((resolve, reject) => {
      child.on('error', (error) => { if (child.pid === undefined) reject(error); });
      child.on('close', (code) => { this.child = null; resolve(code); });
    });
  }

  private async unpackPayload(archive: string, payload: string, limit: number, signal: AbortSignal): Promise<void> {
    const child = spawn('/usr/bin/tar', ['-xf', '-', '-C', payload], { stdio: ['pipe', 'ignore', 'pipe'], signal });
    let errors = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { errors = (errors + chunk).slice(-4096); });
    const [fed, code] = await Promise.allSettled([
      pipeline(createReadStream(archive), createGunzip(), atMost(limit), child.stdin, { signal }),
      this.exit(child),
    ]);
    signal.throwIfAborted();
    if (code.status === 'rejected') throw code.reason;
    // tar can stop reading at the end mark, before the last bytes, and it stops when it fails. Its
    // exit then says more than the broken pipe.
    if (fed.status === 'rejected' && !['EPIPE', 'ECONNRESET', 'ERR_STREAM_PREMATURE_CLOSE'].includes(fed.reason?.code))
      throw fed.reason;
    if (code.value !== 0)
      throw new Error(/No space left/i.test(errors) ? 'ENOSPC' : `/usr/bin/tar failed: ${errors.trim() || `exit ${code.value}`}`);
  }
}

/** Whether a process runs. One of another account counts too. */
export function processRuns(id: number): boolean {
  try {
    process.kill(id, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Whether a stopped install left the folder. The same rule as `is_leftover` in
 * server/installation/leftovers.ts, but for the installer that the app's folder also names.
 */
function isLeftover(path: string, prefix: string): boolean {
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== process.getuid?.()) return false;
  const maker = /^([1-9]\d*)-[A-Za-z0-9]{6}$/.exec(basename(path).slice(prefix.length))?.[1];
  // Only an older version made a folder that names no process.
  if (!maker) return info.mtimeMs < Date.now() - uptime() * 1000;
  const installers = readdirSync(path).map((name) => new RegExp(`^${INSTALLER_ENTRY}([1-9]\\d*)$`).exec(name)?.[1] ?? []).flat();
  return ![maker, ...installers].some((id) => processRuns(Number(id)));
}

/** Remove what a stopped install left: the app's own folders, and the installer's next to the home. */
export async function removeLeftovers(root: string): Promise<void> {
  // The installer uses the nearest folder that exists.
  let besideHome = dirname(root);
  while (!existsSync(besideHome)) besideHome = dirname(besideHome);
  const { app_temporary_folder_prefix, installer_hidden_folder_prefix } = INSTALLED_NAMES;
  const places: [string, InstalledName][] = [[system.temporaryFolder(), app_temporary_folder_prefix], [besideHome, installer_hidden_folder_prefix]];
  for (const [folder, { newest, earlier }] of places) {
    let names: string[] = [];
    try { names = readdirSync(folder); } catch { /* Nothing was downloaded yet. */ }
    for (const name of names) {
      const prefix = [newest, ...earlier].find((start) => name.startsWith(start));
      if (!prefix) continue;
      const path = join(folder, name);
      // An installer can remove the same folder now. What stays goes at a later start.
      try { if (isLeftover(path, prefix)) await rm(path, { recursive: true, force: true }); } catch { /* A later start tries again. */ }
    }
  }
}

const remove = (work: string) => rm(work, { recursive: true, force: true }).catch(() => undefined);

/** Each file below a folder, with what a change of it also changes. */
type Files = Map<string, { size: number; changed: number }>;
async function filesIn(folder: string): Promise<Files> {
  const files: Files = new Map();
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name);
    const { size, mtimeMs } = await lstat(path);
    files.set(path, { size, changed: mtimeMs });
  }
  return files;
}

/** Whether an early package is as it was unpacked. Other programs clean temporary folders. */
async function isWhole({ archive, payload, release }: UnpackedRelease, before: Files, signal: AbortSignal): Promise<boolean> {
  try {
    await checkDigest(archive, release.archiveSha256, signal);
    const now = await filesIn(payload);
    return now.size === before.size && [...before].every(([path, { size, changed }]) =>
      now.get(path)?.size === size && now.get(path)?.changed === changed);
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

/** The bytes of an answer. Ends with LineLost when they stop before the end. */
async function* chunks(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (;;) {
      let timer: NodeJS.Timeout | undefined;
      const silence = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TypeError('terminated')), ASK_AGAIN_MS);
      });
      let part;
      try {
        part = await Promise.race([reader.read(), silence]);
      } catch (error) {
        signal.throwIfAborted();
        throw new LineLost('the download stopped', { cause: error });
      } finally {
        clearTimeout(timer);
      }
      if (part.done) return;
      yield part.value;
    }
  } finally {
    // A dead line can hold this answer back.
    void reader.cancel().catch(() => undefined);
  }
}

/** `written`: the part of that space that the unpacked release already holds. */
async function tooLittleSpace(folder: string, download: number, written: number): Promise<string | null> {
  const needed = KEPT_FREE_BYTES + Math.max(0, download * INSTALL_SPACE_PER_DOWNLOADED_BYTE - written);
  const disk = await statfs(folder);
  const free = disk.bavail * disk.bsize;
  if (free >= needed) return null;
  // Needed rounds up and free rounds down, so the two never look the same.
  return `Regular Staff needs ${(Math.ceil(needed / 1e8) / 10).toFixed(1)} GB of free disk space. This ${words.computer} has ${(Math.floor(free / 1e8) / 10).toFixed(1)} GB.`;
}

/** Pass bytes on until the limit of the server's own release checks. */
function atMost(limit: number): Transform {
  let passed = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      passed += chunk.length;
      if (passed > limit) done(new Error('The download is larger than Regular Staff can be, so it stopped.'));
      else done(null, chunk);
    },
  });
}

async function checkDigest(path: string, expected: string, signal: AbortSignal): Promise<void> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash, { signal });
  if (hash.digest('hex') !== expected)
    throw new Error('The download is damaged. Try again.');
}

export function output(command: string, args: string[], signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'], signal });
    let text = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { text += chunk; });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve(text) : reject(new Error(`${command} failed: exit ${code}`)));
  });
}
