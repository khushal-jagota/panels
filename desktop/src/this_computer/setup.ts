// Set up Regular Staff on this computer with no terminal.
//
// This does what scripts/regular_staff_install.py does for `home`: find the newest trusted
// release, download it, check its checksum and unpack it. Then the release's own Node runs its
// own installer, server/installation/home_main.ts, which does the real install and starts the
// home under the system service manager. The home keeps running when the app quits.
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { connect } from 'node:net';
import { homedir, uptime } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { ThisMacSetupView } from '../bridge';
import { every_form, INSTALLED_NAMES } from '../installation_names';
import { laterStep } from './install_steps';
import { macIsTooOld, present } from './mac';
import { NotGiven, processRuns, ReleasePackage, removeLeftovers } from './package';
import { installerEnvironment, REFUSAL, ReleaseRun } from './release_run';
import { system, words } from './system';

/** The mark that `server/installation/unfinished.ts` keeps in a folder until its home can start. */
const UNFINISHED_FILE = 'installation-unfinished.json';
const OFFLINE_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ENETDOWN']);
/** How long a quit waits for the installer to stop. */
export const SETUP_STOP_LIMIT_MS = 15_000;
const LISTENS_TIMEOUT_MS = 2_000;

/** A home elsewhere that takes this Mac as a machine. */
export interface HomeToJoin {
  /** The home's own release. The machine code must be the same one. */
  revision(): Promise<string>;
  /** Register this Mac. The credential goes only to the installer's input, and is never kept. */
  grant(): Promise<{ home_url: string; machine_id: string; credential: string }>;
}

function homeTargets() {
  const folders = system.homePackage === 'mac_home' ? INSTALLED_NAMES.mac_home_folder : INSTALLED_NAMES.linux_home_folder;
  const services = every_form(INSTALLED_NAMES.home_service);
  return every_form(folders).map((folder, i) => ({ root: join(homedir(), folder), service: services[i]! }));
}

/** The earlier name of a home that moved to its new folder is a link to it. */
function realFolder(path: string): string {
  try { return realpathSync(path); } catch { return path; }
}

/** Whether this Mac can work for a home elsewhere: its macOS is new enough, and the account has no home and no machine code. */
export function canJoinHome(): boolean {
  return system.supported()
    && !system.joinPaths().some(present) && homeTargets().every(({ root }) => !present(root) && serverNumbers(root).length === 0);
}

/** True only when the system says that nothing listens there. No answer in time is not that. */
function nothingListens(address: string): Promise<boolean> {
  const { hostname, port } = new URL(address);
  return new Promise((resolve) => {
    const socket = connect({ host: hostname, port: Number(port || 80), timeout: LISTENS_TIMEOUT_MS });
    const say = (nothing: boolean) => { socket.destroy(); resolve(nothing); };
    socket.on('connect', () => say(false)).on('timeout', () => say(false));
    socket.on('error', (error: NodeJS.ErrnoException) => say(error.code === 'ECONNREFUSED'));
  });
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
  const root = process.env.REGULAR_STAFF_THIS_MAC_TEST_ROOT;
  const service = process.env.REGULAR_STAFF_THIS_MAC_TEST_SERVICE;
  if (root && service) return { root, service, test: true };
  return { root: system.root, service: system.service, test: false };
}

/** Remove what a stopped install left. A folder that a running install still uses stays. */
export function removeSetupLeftovers(): Promise<void> {
  const { root, test } = installTarget();
  return removeLeftovers(test ? root : system.root);
}

const idle = (): ThisMacSetupView =>
  ({ phase: 'idle', step: null, downloaded: 0, size: null, detail: null, problem: null, address: null, kept_command_note: null });

export class ThisMacSetup {
  private state: ThisMacSetupView = idle();
  private running: Promise<void> | null = null;
  private abort = new AbortController();
  private readonly releaseRun = new ReleaseRun();
  private readonly releasePackage: ReleasePackage;
  /** The last run told the person that the next try removes what an unfinished setup left. */
  private removalOffered = false;
  /** The person chose, or an early download started. Neither starts another one. */
  private tooLateForEarly = false;

  constructor(private readonly host: ThisMacSetupHost) {
    this.releasePackage = new ReleasePackage({
      fetch: (url, init) => host.fetch(url, init),
      changed: (change) => this.set(change),
      noConnection: (none) => this.setNoConnection(none),
    });
  }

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
    return this.follow(async () => {
      await this.dropEarlyDownload();
      return this.joinHome(home);
    });
  }

  private async follow(work: () => Promise<Partial<ThisMacSetupView>>): Promise<ThisMacSetupView> {
    this.tooLateForEarly = true;
    this.running ??= this.run(work).finally(() => { this.running = null; });
    await this.running;
    return this.view();
  }

  /** Download the home while the person still reads setup, if this Mac holds nothing of Regular Staff. */
  async startEarlyDownload(): Promise<void> {
    if (this.tooLateForEarly) return;
    const { root } = installTarget();
    if (!system.supported() || system.pathProblem(root)
      || system.canHold(root) || homeTargets().some(home => home.root !== root && system.canHold(home.root)) || !await nothingListens(this.host.localAddress())) return;
    // The person can choose during the check.
    if (this.tooLateForEarly) return;
    this.tooLateForEarly = true;
    try { system.check(); } catch { return; }
    this.releasePackage.startEarly();
  }

  /** The person chose another home. */
  dropEarlyDownload(): Promise<void> {
    this.tooLateForEarly = true;
    return this.releasePackage.dropEarly();
  }

  /** The app closes. */
  leaveEarlyDownload(): void {
    this.tooLateForEarly = true;
    this.releasePackage.leaveEarly();
  }

  /** Stop a run in progress. */
  async stop(): Promise<void> {
    this.abort.abort(new Error('Setup stopped.'));
    this.releaseRun.stop();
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
    const targets = target.test ? [target] : homeTargets();
    const places = [...new Set([address, ...targets.flatMap(installedAddresses)])];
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
    const found = [...new Set(targets.flatMap(({ root }) => {
      const [number] = serverNumbers(root);
      if (number) return [realFolder(root + '-' + number)];
      return present(join(root, 'data/planner.db')) ? [realFolder(root)] : [];
    }))];
    if (found.length > 1)
      throw new Error('Regular Staff found homes in ' + found.join(' and ') + '. Neither answered. Start the home you want, then try again.');
    const otherHomes = serverNumbers(target.root);
    if (targets.some(home => [...serverNumbers(home.root).map(n => '-' + n), ''].some(suffix => system.off(home.service + suffix))))
      return {
        phase: 'failed', homeOff: true,
        problem: 'Regular Staff is off on this computer. Open the install command below. Copy it into Terminal and press Enter. It starts your existing home. Then choose Try again.',
      };
    for (const home of targets) {
      if (home.root === target.root || realFolder(home.root) === realFolder(target.root)) continue;
      if (present(home.root) || serverNumbers(home.root).length)
        throw new Error('Setup found ' + home.root + '. Check that folder for an existing home before trying again.');
    }
    system.check();
    // Two machine codes in one account would both claim the agents' account skill links.
    if (!target.test && system.hasMachine())
      throw new Error(`This ${words.computer} already does work for another Regular Staff home. Use another ${words.account} account for this one.`);
    if (otherHomes.length > 0)
      throw new Error(`This ${words.computer} already has a Regular Staff server in another folder, but it does not answer. Setup does not install a second one next to it.`);
    const unfinished = holdsUnfinishedSetup(target.root);
    if (unfinished && installerRuns(target.root))
      throw new Error('The last setup is still running. Wait for it to finish, then try again.');
    if (unfinished && !offered) {
      this.removalOffered = true;
      throw new Error('The last setup did not finish. Try again to remove what it left and start again.');
    }
    if (present(target.root) && !unfinished)
      throw new Error(`Regular Staff is already installed on this ${words.computer}, but it does not answer.`);
    // The installer resolves the folder's parent, so measure the path it will use.
    const folder = await realpath(dirname(target.root)).then((parent) => join(parent, basename(target.root)), () => target.root);
    const tooLong = system.pathProblem(folder);
    if (tooLong) throw new Error(tooLong);
    const command = join(homedir(), INSTALLED_NAMES.command.newest);
    const kept = present(command);
    this.set({
      step: 'download',
      kept_command_note: kept
        ? `This ${words.computer} already has a panels command, and it stays. This home's own command is ${join(target.root, 'app/bin/panels')}.`
        : null,
    });
    return this.releasePackage.use(system.homePackage, undefined, this.abort.signal, async (unpacked) => {
      const environment = await installerEnvironment(this.abort.signal);
      this.abort.signal.throwIfAborted();
      this.set({ step: 'install' });
      await this.releaseRun.install('server/installation/home_main.ts', {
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
      }, unpacked, environment, (line) => {
        if (line.startsWith('Regular Staff cannot add staff at ')) this.set({ kept_command_note: line });
        const detail = laterStep(this.state.detail, line);
        if (detail !== this.state.detail) this.set({ detail });
      });
      return { phase: 'done', address };
    });
  }

  /** What scripts/regular_staff_install.py does for `join` on a Mac. The release's own code does the join. */
  private async joinHome(home: HomeToJoin): Promise<Partial<ThisMacSetupView>> {
    system.check();
    if (!canJoinHome()) throw new Error(`This ${words.computer} already has Regular Staff. One ${words.account} account can serve one home.`);
    this.set({ step: 'download' });
    return this.releasePackage.use(system.machinePackage, await home.revision(), this.abort.signal, async (unpacked) => {
      const environment = await installerEnvironment(this.abort.signal);
      this.abort.signal.throwIfAborted();
      const { archive, release } = unpacked;
      // The home makes a machine with this answer, so ask only when nothing but the join is left.
      const grant = await home.grant();
      this.abort.signal.throwIfAborted();
      this.set({ step: 'install' });
      await this.releaseRun.install(system.joinEntry, {
        ...system.joinOptions(unpacked),
        ...grant,
        archive,
        archive_sha256: release.archiveSha256,
        archive_size: (await stat(archive)).size,
        revision: release.revision,
        home: homedir(),
      }, unpacked, environment, () => { /* A join reports no steps. */ });
      return { phase: 'done', address: grant.home_url };
    });
  }
}

/**
 * The numbers of the folders that a server got when it moved back to this Mac, such as PanelsHome-2,
 * the newest first. The real server can be there while PanelsHome is gone.
 * `scripts/regular_staff_install.py` has the same rule.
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
    // A home can move to the new folder with its service, and a long Mac account name can pair the
    // earlier folder with the new service. The start file says which folder it belongs to.
    const folder = basename(target.root) + suffix;
    const port = [target.service, ...every_form(INSTALLED_NAMES.home_service)]
      .map(service => system.port(service + suffix, folder)).find(Boolean);
    if (port) addresses.push(`http://127.0.0.1:${port}`);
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
  return Number.isSafeInteger(installer) && installer > 0 && processRuns(installer);
}

function plainProblem(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return 'Setup stopped before it finished.';
  if (error instanceof NotGiven && error.cause !== undefined) return plainProblem(error.cause, signal);
  const message = error instanceof Error ? error.message : String(error);
  if ((error as NodeJS.ErrnoException)?.code === 'ENOSPC' || message === 'ENOSPC' || /no space left/i.test(message))
    return `This ${words.computer} does not have enough free disk space. Free some space, then try again.`;
  if (error instanceof TypeError && /^(fetch failed|terminated)$/.test(message))
    return OFFLINE_CODES.has((error.cause as NodeJS.ErrnoException | undefined)?.code ?? '')
      ? `The download stopped, because this ${words.computer} is offline.`
      : 'The download stopped before its end. Check the internet connection, then try again.';
  if (message.startsWith('The installer stopped unexpectedly') || message.includes(INSTALLED_NAMES.app_temporary_folder_prefix.newest)
    || /^\/usr\/bin\/(tar|unzip) failed:/.test(message) || (error as NodeJS.ErrnoException)?.code) {
    console.error('Setup failed', error);
    return 'Regular Staff could not start the installer. Check that the download can run on this computer and try again.';
  }
  return message.replace(REFUSAL, '');
}
