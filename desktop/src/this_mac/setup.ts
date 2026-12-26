// Set up Regular Staff on this Mac with no terminal.
//
// This does what scripts/panels_install.py does for `home` on a Mac: find the newest trusted
// release, download it, check its checksum and unpack it. Then the release's own Node runs its
// own installer, server/installation/home_main.ts, which does the real install and starts the
// home under launchd. The home keeps running when the app quits.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { access, constants, lstat, mkdtemp, open, realpath, rm, stat, statfs } from 'node:fs/promises';
import { homedir, release as kernelRelease, tmpdir, uptime } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { createGunzip } from 'node:zlib';
import type { ThisMacSetupView } from '../bridge';
import { findMacRelease, installationFile, macReleaseAtFixedAddress, PACKAGE_LIMITS, REPOSITORY_API, type MacPackage, type MacRelease } from './release';

const DEFAULT_ROOT = join(homedir(), 'Library/Application Support/PanelsHome');
const DEFAULT_SERVICE = 'com.panels.home';
/** Machine code that a join installed for another home. */
const JOINED_MACHINE_ROOT = join(homedir(), 'Library/Application Support/Panels/executor-typescript');
/** What the release's join refuses to replace: `mac_installation_paths` in server/executor/machine/platform.ts. */
const JOIN_PATHS = [
  JOINED_MACHINE_ROOT,
  join(homedir(), 'Deployments/PanelsExecutorTypeScript'),
  join(homedir(), 'Applications/Panels TypeScript.app'),
  join(homedir(), 'Library/LaunchAgents/com.panels.executor.typescript.plist'),
];
/** The mark that `server/installation/unfinished.ts` keeps in a folder until its home can start. */
const UNFINISHED_FILE = 'installation-unfinished.json';
const MAX_REDIRECTS = 5;
/** macOS 15 is Darwin 24, the oldest system the home release supports. */
const MINIMUM_DARWIN_MAJOR = 24;
const OFFLINE_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ENETDOWN']);
/** The first line of an installer after its last step. The lines from there on are for a terminal. */
const INSTALLED_LINE = /^(Installed Regular Staff at |Machine joined\.)/;
const LOGIN_SHELL_SECONDS = 10;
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
/** How long a quit waits for the installer to stop. */
export const SETUP_STOP_LIMIT_MS = 15_000;
/** macOS holds a Unix socket path in 104 bytes, its end byte included. */
const SOCKET_PATH_BYTES = 104;

/**
 * The install folder check: the machine code reaches the server through a socket inside the
 * folder, and a path that macOS cannot hold fails only at the end of the install, after the
 * whole download. Give it the folder as the installer will resolve it. A refusal in plain words, or null.
 */
export function installFolderPathTooLong(root: string): string | null {
  const socket = join(root, 'data/executor-link/server.sock');
  if (Buffer.byteLength(socket) < SOCKET_PATH_BYTES) return null;
  return `The install folder's path is too long for macOS: ${root}. Regular Staff needs a shorter path, such as a macOS account with a shorter name.`;
}

/** GitHub gave no answer or refused. It did not give wrong content. */
class NotGiven extends Error {}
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

interface UnpackedRelease {
  release: MacRelease;
  archive: string;
  payload: string;
  node: string;
  environment: NodeJS.ProcessEnv;
  work: string;
}

/** How the two installers of a release begin the line that says why they stopped. */
const REFUSAL = /^(Home setup|Join) refused: /;

/** A home elsewhere that takes this Mac as a machine. */
export interface HomeToJoin {
  /** The home's own release. The machine code must be the same one. */
  revision(): Promise<string>;
  /** Register this Mac. The credential goes only to the installer's input, and is never kept. */
  grant(): Promise<{ home_url: string; machine_id: string; credential: string }>;
}

const macIsTooOld = () =>
  process.platform === 'darwin' && Number(kernelRelease().split('.')[0]) < MINIMUM_DARWIN_MAJOR;

function refuseOldMac(): void {
  if (macIsTooOld())
    throw new Error('Regular Staff needs macOS 15 or newer on this Mac.');
}

/** Whether this Mac can work for a home elsewhere: its macOS is new enough, and the account has no home and no machine code. */
export function canJoinHome(): boolean {
  return process.platform === 'darwin' && process.arch === 'arm64' && !macIsTooOld()
    && ![...JOIN_PATHS, DEFAULT_ROOT].some(present) && serverNumbers(DEFAULT_ROOT).length === 0;
}

export interface ThisMacSetupHost {
  /** The local server address, such as http://127.0.0.1:8767. Its port is the home's port. */
  localAddress(): string;
  /** True when a Regular Staff server answers at the address, also one that removed this Mac. */
  answers(address: string): Promise<boolean>;
  /** Where the server of the address went, or null if it did not move. */
  moved(address: string): Promise<{ problem: string; movedTo?: string } | null>;
  fetch(url: string, init: RequestInit): Promise<Response>;
  /** Each change of the view. */
  changed(view: ThisMacSetupView): void;
}

/** Tests install a disposable home: their own root and label, private provider folders and no command link. */
function installTarget(): { root: string; service: string; test: boolean } {
  const root = process.env.PANELS_THIS_MAC_TEST_ROOT;
  const service = process.env.PANELS_THIS_MAC_TEST_SERVICE;
  if (root && service) return { root, service, test: true };
  return { root: DEFAULT_ROOT, service: DEFAULT_SERVICE, test: false };
}

const idle = (): ThisMacSetupView =>
  ({ phase: 'idle', step: null, downloaded: 0, size: null, detail: null, problem: null, address: null, kept_command_note: null });

export class ThisMacSetup {
  private state: ThisMacSetupView = idle();
  private running: Promise<void> | null = null;
  private abort = new AbortController();
  private installer: ChildProcess | null = null;
  /** The last run told the person that the next try removes what an unfinished setup left. */
  private removalOffered = false;

  constructor(private readonly host: ThisMacSetupHost) {}

  view(): ThisMacSetupView {
    return { ...this.state, ...(macIsTooOld() && { mac_too_old: true as const }) };
  }

  get busy(): boolean {
    return this.running !== null;
  }

  /** Set up a home here, or follow the run in progress. Resolves when it ends. */
  start(): Promise<ThisMacSetupView> {
    return this.follow(() => this.setUpHome());
  }

  /** Make this Mac a machine of a home elsewhere, or follow the run in progress. */
  join(home: HomeToJoin): Promise<ThisMacSetupView> {
    return this.follow(() => this.joinHome(home));
  }

  private async follow(work: () => Promise<Partial<ThisMacSetupView>>): Promise<ThisMacSetupView> {
    this.running ??= this.run(work).finally(() => { this.running = null; });
    await this.running;
    return this.view();
  }

  /** Stop a run in progress. A running installer gets SIGTERM and removes what it made before it exits. */
  async stop(): Promise<void> {
    this.abort.abort(new Error('Setup stopped.'));
    this.installer?.kill('SIGTERM');
    await this.running;
  }

  private setNoConnection(none: boolean): void {
    if (none === (this.state.no_connection ?? false)) return;
    const { no_connection: _, ...rest } = this.state;
    this.state = rest;
    this.set(none ? { no_connection: true } : {});
  }

  private set(change: Partial<ThisMacSetupView>): void {
    this.state = { ...this.state, ...change };
    this.host.changed(this.view());
  }

  /** `work` gives the end of the view. An error ends it with a problem in plain words. */
  private async run(work: () => Promise<Partial<ThisMacSetupView>>): Promise<void> {
    this.abort = new AbortController();
    this.state = { ...idle(), phase: 'running' };
    this.set({});
    try {
      this.set(await work());
    } catch (error) {
      this.set({ phase: 'failed', problem: plainProblem(error, this.abort.signal) });
    }
  }

  private async setUpHome(): Promise<Partial<ThisMacSetupView>> {
    // An offer holds for the next press only: after that, the folder can be another one.
    const offered = this.removalOffered;
    this.removalOffered = false;
    const address = new URL(this.host.localAddress()).origin;
    const target = installTarget();
    const places = [address, ...installedAddresses(target).filter((installed) => installed !== address)];
    for (const place of places)
      if (await this.host.answers(place)) return { phase: 'found', address: place };
    // After a move back and forth, an older one can name an address that is off by now.
    let problem: string | null = null;
    for (const place of places) {
      const moved = await this.host.moved(place);
      if (moved?.movedTo) return { phase: 'found', address: moved.movedTo, moved: true };
      problem ??= moved?.problem ?? null;
    }
    if (problem) throw new Error(problem);
    refuseOldMac();
    // Two machine codes in one account would both claim the agents' account skill links.
    if (!target.test && present(JOINED_MACHINE_ROOT))
      throw new Error('This Mac already does work for another Regular Staff home. Use another macOS account for this one.');
    if (serverNumbers(target.root).length > 0)
      throw new Error('This Mac already has a Regular Staff server in another folder, but it does not answer. Setup does not install a second one next to it.');
    const unfinished = holdsUnfinishedSetup(target.root);
    if (unfinished && installerRuns(target.root))
      throw new Error('The last setup is still running. Wait for it to finish, then try again.');
    if (unfinished && !offered) {
      this.removalOffered = true;
      throw new Error('The last setup did not finish. Try again to remove what it left and start again.');
    }
    if (present(target.root) && !unfinished)
      throw new Error('Regular Staff is already installed on this Mac, but it does not answer.');
    // The installer resolves the folder's parent, so measure the path it will use.
    const folder = await realpath(dirname(target.root)).then((parent) => join(parent, basename(target.root)), () => target.root);
    const tooLong = installFolderPathTooLong(folder);
    if (tooLong) throw new Error(tooLong);
    const command = join(homedir(), '.local/bin/panels');
    const kept = present(command);
    this.set({
      step: 'download',
      kept_command_note: kept
        ? `This Mac already has a panels command, and it stays. This home's own command is ${join(target.root, 'app/bin/panels')}.`
        : null,
    });
    return this.withRelease('mac_home', undefined, async (unpacked) => {
      this.set({ step: 'install' });
      await this.install('server/installation/home_main.ts', {
        root: target.root,
        service: target.service,
        port: Number(new URL(address).port || 80),
        isolated_providers: target.test,
        skip_command_link: target.test || kept,
        archive: unpacked.archive,
        archive_sha256: unpacked.release.archiveSha256,
        revision: unpacked.release.revision,
        // The installer checks the folder again, and keeps one that holds work.
        ...(unfinished && { remove_unfinished: true }),
      }, unpacked);
      return { phase: 'done', address };
    });
  }

  /** What scripts/panels_install.py does for `join` on a Mac. The release's own code does the join. */
  private async joinHome(home: HomeToJoin): Promise<Partial<ThisMacSetupView>> {
    refuseOldMac();
    if (!canJoinHome()) throw new Error('This Mac already has Regular Staff. One macOS account can serve one home.');
    this.set({ step: 'download' });
    return this.withRelease('mac', await home.revision(), async (unpacked) => {
      const { archive, release } = unpacked;
      // The home makes a machine with this answer, so ask only when nothing but the join is left.
      const grant = await home.grant();
      this.abort.signal.throwIfAborted();
      this.set({ step: 'install' });
      await this.install('server/environments/mac_executor/join_main.ts', {
        ...grant,
        archive,
        archive_sha256: release.archiveSha256,
        archive_size: (await stat(archive)).size,
        revision: release.revision,
        home: homedir(),
      }, unpacked);
      return { phase: 'done', address: grant.home_url };
    });
  }

  /** Download a checked release and unpack it in a folder that goes afterwards. */
  private async withRelease<T>(wanted: MacPackage, revision: string | undefined, use: (unpacked: UnpackedRelease) => Promise<T>): Promise<T> {
    const { signal } = this.abort;
    const limits = PACKAGE_LIMITS[wanted];
    // The fixed address first. The list, with all its checks, when GitHub gives nothing there.
    let release = macReleaseAtFixedAddress(await orNull(this.readText(installationFile(revision), signal)), wanted, revision);
    let response = release && await orNull(this.get(release.address, 'application/octet-stream', signal));
    if (!release || !response) {
      release = await findMacRelease((path, accept) => this.readJson(path, signal, accept), wanted, revision);
      response = await this.get(release.address, 'application/octet-stream', signal);
    }
    // Node resolves its entry module. Keep the path in its resolved form, as the script does.
    const work = await realpath(await mkdtemp(join(tmpdir(), 'panels-this-mac-')));
    try {
      const zip = join(work, 'release.zip');
      await this.download(release, response, zip, limits.packed, signal);
      this.set({ step: 'unpack' });
      const archive = await this.unpackArchive(zip, join(work, 'runtime.tar.gz'), limits.packed, signal);
      await checkDigest(archive, release.archiveSha256, signal);
      const payload = join(work, 'payload');
      await run('/bin/mkdir', [payload], signal);
      await unpackPayload(archive, payload, limits.unpacked, signal);
      const node = join(payload, 'node/bin/node');
      if (!(await lstat(node)).isFile()) throw new Error('The download is damaged. Try again.');
      await access(node, constants.X_OK);
      const environment = await installerEnvironment(signal);
      signal.throwIfAborted();
      return await use({ release, archive, payload, node, environment, work });
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** One public GitHub address, with every redirect kept on HTTPS. `from` asks only for the bytes from there on. */
  private async get(url: string, accept: string, signal: AbortSignal, from = 0): Promise<Response> {
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      const response = await this.host.fetch(url, {
        headers: { Accept: accept, 'User-Agent': 'panels-install', ...(from > 0 && { Range: `bytes=${from}-` }) },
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
        return response;
      }
      url = new URL(location, url).href;
      if (!url.startsWith('https://')) throw new Error('GitHub sent the download to an address that is not safe, so it stopped.');
    }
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
  private async download(release: MacRelease, first: Response, destination: string, limit: number, signal: AbortSignal): Promise<void> {
    const length = Number(first.headers.get('content-length'));
    const size = release.size ?? (length > 0 ? length : null);
    if (size !== null) {
      const problem = await tooLittleSpace(dirname(destination), size);
      if (problem) {
        await first.body?.cancel().catch(() => undefined);
        throw new Error(problem);
      }
    }
    this.set({ size, downloaded: 0 });
    let downloaded = 0;
    let shown = 0;
    // Timers stand still while the Mac sleeps, and a clock does not. So this counts the time awake.
    let silence = 0;
    const quiet = setInterval(() => {
      silence += SILENCE_STEP_MS;
      this.setNoConnection(silence >= SAY_NO_CONNECTION_MS);
    }, SILENCE_STEP_MS);
    const file = await open(destination, 'wx');
    try {
      for (let response: Response | null = first; ; response = null) {
        try {
          response ??= await this.continueAt(release.address, downloaded, signal);
          if (!response.body) throw new Error('GitHub sent no download. Try again.');
          // A server that does not continue sends the whole file again.
          if (downloaded > 0 && response.status !== 206) {
            await file.truncate(0);
            downloaded = shown = 0;
            this.set({ downloaded });
          }
          for await (const chunk of chunks(response.body, signal)) {
            silence = 0;
            if (downloaded + chunk.length > limit) throw new Error('The download is larger than Regular Staff can be, so it stopped.');
            await file.write(chunk, 0, chunk.length, downloaded);
            downloaded += chunk.length;
            // About a hundred updates for the whole download, and the last one.
            if (downloaded - shown >= (size ?? 8_000_000) / 100) {
              shown = downloaded;
              this.set({ downloaded });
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
    this.setNoConnection(false);
    this.set({ downloaded });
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
    const exited = new Promise<number | null>((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
    await pipeline(child.stdout, atMost(limit), createWriteStream(destination, { flags: 'wx' }), { signal });
    if (await exited !== 0) throw new Error('The download is damaged. Try again.');
    await rm(zip);
    return destination;
  }

  /** Run the release's installer with its request on stdin, and show each step it prints. */
  private install(entry: string, request: Record<string, unknown>, { node, payload, environment, work }: UnpackedRelease): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(node, [join(payload, entry)], { cwd: work, env: environment, stdio: ['pipe', 'pipe', 'pipe'] });
      this.installer = child;
      let errors = '';
      let pending = '';
      let installed = false;
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        const lines = (pending + chunk).split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines.map((text) => text.trim()).filter(Boolean)) {
          installed ||= INSTALLED_LINE.test(line);
          if (!installed) this.set({ detail: line });
        }
      });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { errors = (errors + chunk).slice(-8192); });
      child.on('error', reject);
      child.on('close', (code, killed) => {
        this.installer = null;
        if (code === 0) return resolve();
        const lines = errors.split('\n').map((line) => line.trim()).filter(Boolean);
        const refusal = lines.filter((line) => REFUSAL.test(line)).at(-1);
        reject(new Error(refusal
          ?? `The installer stopped unexpectedly (${killed ?? `exit ${code}`})${lines[0] ? `: ${lines[0]}` : '.'}`));
      });
      child.stdin.end(JSON.stringify(request));
    });
  }
}

/**
 * The numbers of the folders that a server got when it moved back to this Mac, such as PanelsHome-2,
 * the newest first. The real server can be there while PanelsHome is gone.
 * `scripts/panels_install.py` has the same rule.
 */
function serverNumbers(root: string): number[] {
  let names: string[];
  try { names = readdirSync(dirname(root)); } catch { return []; }
  const prefix = `${basename(root)}-`;
  return names
    .filter((name) => name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length)))
    .filter((name) => present(join(dirname(root), name, 'data/planner.db')))
    .map((name) => Number(name.slice(prefix.length)))
    .sort((one, other) => other - one);
}

/**
 * The address of each server that is installed here, the newest first. A server that moved back has
 * its own port, which only its start file names. A server move gives a folder and its service the
 * same number.
 */
function installedAddresses(target: { root: string; service: string }): string[] {
  const addresses: string[] = [];
  for (const suffix of [...serverNumbers(target.root).map((number) => `-${number}`), '']) {
    let file: string;
    try { file = readFileSync(join(homedir(), 'Library/LaunchAgents', `${target.service}${suffix}.plist`), 'utf8'); } catch { continue; }
    const value = (name: string) => new RegExp(`<key>${name}</key>\\s*<string>([^<]*)</string>`).exec(file)?.[1];
    const port = value('PLAN_PORT');
    // The file can belong to a server in another folder.
    if (port && /^\d+$/.test(port) && value('PLAN_DB_PATH')?.endsWith(`/${basename(target.root)}${suffix}/data/planner.db`))
      addresses.push(`http://127.0.0.1:${port}`);
  }
  return addresses;
}

/**
 * True for a real folder with the installer's own mark in it, or with nothing yet: a power loss can
 * come before the mark. No link counts as either. `server/installation/unfinished.ts` checks again.
 */
function holdsUnfinishedSetup(root: string): boolean {
  try {
    if (!lstatSync(root).isDirectory()) return false;
    if (readdirSync(root).every((name) => name === `${UNFINISHED_FILE}.new` || name === '.DS_Store')) return true;
    return lstatSync(join(root, UNFINISHED_FILE)).isFile();
  } catch { return false; }
}

/**
 * True while the installer that wrote the mark still works. The app can go while it goes on. A mark
 * from before this start of the Mac has none. The same rule as `installer_runs` in
 * server/installation/unfinished.ts, which checks again.
 */
function installerRuns(root: string): boolean {
  const mark = join(root, UNFINISHED_FILE);
  let installer: number;
  try {
    if (lstatSync(mark).mtimeMs < Date.now() - uptime() * 1000) return false;
    installer = Number((JSON.parse(readFileSync(mark, 'utf8')) as { installer_pid?: unknown } | null)?.installer_pid);
  } catch {
    return false;
  }
  if (!Number.isSafeInteger(installer) || installer <= 0) return false;
  try {
    process.kill(installer, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** True for any entry at the path, a broken link included. */
function present(path: string): boolean {
  try { lstatSync(path); return true; } catch { return false; }
}

/**
 * The environment the person's terminal has. An app opened from the Dock has launchd's short
 * PATH, so the installer would miss agent programs that a terminal install finds, such as an
 * npm global folder or CODEX_HOME set in the shell profile. The login shell supplies them.
 */
async function installerEnvironment(signal: AbortSignal): Promise<NodeJS.ProcessEnv> {
  let base: NodeJS.ProcessEnv = process.env;
  const shell = process.env.SHELL;
  if (shell?.startsWith('/')) {
    try {
      const listed = await output(shell, ['-l', '-i', '-c', '/usr/bin/env -0'], AbortSignal.any([signal, AbortSignal.timeout(LOGIN_SHELL_SECONDS * 1000)]));
      const entries = listed.split('\0').map((entry) => [entry.slice(0, entry.indexOf('=')), entry.slice(entry.indexOf('=') + 1)]);
      const found = Object.fromEntries(entries.filter(([name]) => name && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)));
      if (found.PATH) base = found;
    } catch {
      signal.throwIfAborted();
    }
  }
  return Object.fromEntries(Object.entries(base).filter(([name]) =>
    !name.startsWith('PLAN_') && !name.startsWith('ELECTRON_') && !name.startsWith('DYLD_') && !name.startsWith('LD_')
    && name !== 'NODE_OPTIONS' && name !== 'NODE_PATH'));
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

async function tooLittleSpace(folder: string, download: number): Promise<string | null> {
  const needed = KEPT_FREE_BYTES + download * INSTALL_SPACE_PER_DOWNLOADED_BYTE;
  const disk = await statfs(folder);
  const free = disk.bavail * disk.bsize;
  if (free >= needed) return null;
  // Needed rounds up and free rounds down, so the two never look the same.
  return `Regular Staff needs ${(Math.ceil(needed / 1e8) / 10).toFixed(1)} GB of free disk space. This Mac has ${(Math.floor(free / 1e8) / 10).toFixed(1)} GB.`;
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

async function unpackPayload(archive: string, payload: string, limit: number, signal: AbortSignal): Promise<void> {
  const child = spawn('/usr/bin/tar', ['-xf', '-', '-C', payload], { stdio: ['pipe', 'ignore', 'pipe'], signal });
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { errors = (errors + chunk).slice(-4096); });
  const exited = new Promise<number | null>((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  const [fed, code] = await Promise.allSettled([
    pipeline(createReadStream(archive), createGunzip(), atMost(limit), child.stdin, { signal }),
    exited,
  ]);
  if (code.status === 'rejected') throw code.reason;
  // tar can stop reading at the end mark, before the last bytes, and it stops when it fails. Its
  // exit then says more than the broken pipe.
  if (fed.status === 'rejected' && !['EPIPE', 'ECONNRESET', 'ERR_STREAM_PREMATURE_CLOSE'].includes(fed.reason?.code))
    throw fed.reason;
  if (code.value !== 0)
    throw new Error(/No space left/i.test(errors) ? 'ENOSPC' : `/usr/bin/tar failed: ${errors.trim() || `exit ${code.value}`}`);
}

async function checkDigest(path: string, expected: string, signal: AbortSignal): Promise<void> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash, { signal });
  if (hash.digest('hex') !== expected)
    throw new Error('The download is damaged. Try again.');
}

function output(command: string, args: string[], signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'], signal });
    let text = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { text += chunk; });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve(text) : reject(new Error(`${command} failed: exit ${code}`)));
  });
}

function run(command: string, args: string[], signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'], signal });
    let errors = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { errors = (errors + chunk).slice(-4096); });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve()
      : reject(new Error(/No space left/i.test(errors) ? 'ENOSPC' : `${command} failed: ${errors.trim() || `exit ${code}`}`)));
  });
}

function plainProblem(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return 'Setup stopped before it finished.';
  if (error instanceof NotGiven && error.cause !== undefined) return plainProblem(error.cause, signal);
  const message = error instanceof Error ? error.message : String(error);
  if ((error as NodeJS.ErrnoException)?.code === 'ENOSPC' || message === 'ENOSPC' || /no space left/i.test(message))
    return 'This Mac does not have enough free disk space. Free some space, then try again.';
  if (error instanceof TypeError && /^(fetch failed|terminated)$/.test(message))
    return OFFLINE_CODES.has((error.cause as NodeJS.ErrnoException | undefined)?.code ?? '')
      ? 'The download stopped, because this Mac is offline.'
      : 'The download stopped before its end. Check the internet connection, then try again.';
  return message.replace(REFUSAL, '');
}
