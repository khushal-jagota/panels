// Set up Regular Staff on this Mac with no terminal.
//
// This does what scripts/panels_install.py does for `home` on a Mac: find the newest trusted
// release, download it, check its checksum and unpack it. Then the release's own Node runs its
// own installer, server/installation/home_main.ts, which does the real install and starts the
// home under launchd. The home keeps running when the app quits.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { access, constants, lstat, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import type { ThisMacSetupView } from '../bridge';
import { findMacHomeRelease, REPOSITORY_API, type MacHomeRelease } from './release';

const DEFAULT_ROOT = join(homedir(), 'Library/Application Support/PanelsHome');
const DEFAULT_SERVICE = 'com.panels.home';
/** Machine code that a join installed for another home. */
const JOINED_MACHINE_ROOT = join(homedir(), 'Library/Application Support/Panels/executor-typescript');
const COMMAND_LINK = join(homedir(), '.local/bin/panels');
const MAX_REDIRECTS = 5;

export interface ThisMacSetupHost {
  /** The local server address, such as http://127.0.0.1:8767. Its port is the home's port. */
  localAddress(): string;
  /** True when a Regular Staff server answers at the address. */
  answers(address: string): Promise<boolean>;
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
  ({ phase: 'idle', step: null, downloaded: 0, size: null, detail: null, problem: null, address: null });

export class ThisMacSetup {
  private state: ThisMacSetupView = idle();
  private running: Promise<void> | null = null;
  private abort: AbortController | null = null;
  private installer: ChildProcess | null = null;

  constructor(private readonly host: ThisMacSetupHost) {}

  view(): ThisMacSetupView {
    return { ...this.state };
  }

  get busy(): boolean {
    return this.running !== null;
  }

  /** Start setup, or join the run in progress. Resolves when it ends. */
  async start(): Promise<ThisMacSetupView> {
    if (!this.running) {
      this.abort = new AbortController();
      this.running = this.run(this.abort.signal).finally(() => {
        this.running = null;
        this.abort = null;
      });
    }
    await this.running;
    return this.view();
  }

  /** Stop a run in progress. A running installer gets SIGTERM and removes what it made before it exits. */
  async stop(): Promise<void> {
    this.abort?.abort(new Error('Setup stopped.'));
    this.installer?.kill('SIGTERM');
    await this.running;
  }

  private set(change: Partial<ThisMacSetupView>): void {
    this.state = { ...this.state, ...change };
    this.host.changed(this.view());
  }

  private async run(signal: AbortSignal): Promise<void> {
    this.state = { ...idle(), phase: 'running' };
    this.set({});
    const address = new URL(this.host.localAddress()).origin;
    const target = installTarget();
    let work: string | null = null;
    try {
      if (await this.host.answers(address)) {
        this.set({ phase: 'found', address });
        return;
      }
      // Two machine codes in one account would both claim the agents' account skill links.
      if (!target.test && existsSync(JOINED_MACHINE_ROOT))
        throw new Error('This Mac already does work for another Regular Staff home. One macOS account can serve one home. Use another macOS account for this one.');
      this.set({ step: 'download' });
      const release = await findMacHomeRelease((path, accept) => this.readJson(path, signal, accept));
      // Node resolves its entry module. Keep the path in its resolved form, as the script does.
      work = await realpath(await mkdtemp(join(tmpdir(), 'panels-this-mac-')));
      const zip = join(work, 'mac-home.zip');
      await this.download(release, zip, signal);
      this.set({ step: 'unpack' });
      const archive = await this.unpackArchive(zip, join(work, 'zip'), signal);
      await checkDigest(archive, release.archiveSha256);
      const payload = join(work, 'payload');
      await run('/bin/mkdir', [payload], signal);
      await run('/usr/bin/tar', ['-xzf', archive, '-C', payload], signal);
      const node = join(payload, 'node/bin/node');
      if (!(await lstat(node)).isFile()) throw new Error('The release has no Node of its own.');
      await access(node, constants.X_OK);
      this.set({ step: 'install' });
      await this.install(node, join(payload, 'server/installation/home_main.ts'), {
        root: target.root,
        service: target.service,
        port: Number(new URL(address).port || 80),
        isolated_providers: target.test,
        skip_command_link: target.test || existsSync(COMMAND_LINK),
        archive,
        archive_sha256: release.archiveSha256,
        revision: release.revision,
      }, work);
      this.set({ phase: 'done', address });
    } catch (error) {
      this.set({ phase: 'failed', problem: plainProblem(error, signal) });
    } finally {
      if (work) await rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** GitHub's public API, with every redirect kept on HTTPS. */
  private async get(url: string, accept: string, signal: AbortSignal): Promise<Response> {
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      const response = await this.host.fetch(url, {
        headers: { Accept: accept, 'User-Agent': 'panels-install' },
        redirect: 'manual',
        signal,
      });
      const location = response.headers.get('location');
      if (response.status < 300 || response.status >= 400 || !location) {
        if (!response.ok) throw new Error(`GitHub refused the public release request (${response.status}).`);
        return response;
      }
      url = new URL(location, url).href;
      if (!url.startsWith('https://')) throw new Error('The release download redirect must use HTTPS.');
    }
    throw new Error('GitHub redirected the release request too many times.');
  }

  private async readJson(path: string, signal: AbortSignal, accept = 'application/vnd.github+json'): Promise<unknown> {
    return (await this.get(`${REPOSITORY_API}/${path}`, accept, signal)).json();
  }

  private async download(release: MacHomeRelease, destination: string, signal: AbortSignal): Promise<void> {
    const response = await this.get(`${REPOSITORY_API}/releases/assets/${release.assetId}`, 'application/octet-stream', signal);
    if (!response.body) throw new Error('GitHub sent no release download.');
    const length = Number(response.headers.get('content-length'));
    this.set({ size: release.size ?? (length > 0 ? length : null), downloaded: 0 });
    let downloaded = 0;
    let shown = 0;
    const body = Readable.fromWeb(response.body as ReadableStream);
    body.on('data', (chunk: Buffer) => {
      downloaded += chunk.length;
      // About a hundred updates for the whole download, and the last one.
      if (downloaded - shown >= (this.state.size ?? 8_000_000) / 100) {
        shown = downloaded;
        this.set({ downloaded });
      }
    });
    await pipeline(body, createWriteStream(destination, { flags: 'wx' }), { signal });
    this.set({ downloaded });
  }

  /** The release ZIP holds exactly one sealed archive. The ZIP goes once the archive is out. */
  private async unpackArchive(zip: string, destination: string, signal: AbortSignal): Promise<string> {
    await run('/usr/bin/ditto', ['-x', '-k', zip, destination], signal);
    await rm(zip);
    const found = (await readdir(destination, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith('.tar.gz'));
    if (found.length !== 1) throw new Error('The release must contain exactly one sealed archive.');
    return join(found[0]!.parentPath, found[0]!.name);
  }

  /** Run the release's installer with its request on stdin, and show each step it prints. */
  private install(node: string, entry: string, request: Record<string, unknown>, cwd: string): Promise<void> {
    const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      !name.startsWith('PLAN_') && !name.startsWith('ELECTRON_') && !name.startsWith('DYLD_')
      && name !== 'NODE_OPTIONS' && name !== 'NODE_PATH'));
    return new Promise((resolve, reject) => {
      const child = spawn(node, [entry], { cwd, env: environment, stdio: ['pipe', 'pipe', 'pipe'] });
      this.installer = child;
      let errors = '';
      let pending = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        const lines = (pending + chunk).split('\n');
        pending = lines.pop() ?? '';
        const last = lines.map((line) => line.trim()).filter(Boolean).at(-1);
        if (last) this.set({ detail: last });
      });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { errors = (errors + chunk).slice(-8192); });
      child.on('error', reject);
      child.on('close', (code, killed) => {
        this.installer = null;
        if (code === 0) return resolve();
        const refusal = errors.split('\n').map((line) => line.trim()).filter(Boolean).at(-1);
        reject(new Error(refusal ?? `The installer stopped (${killed ?? `exit ${code}`}).`));
      });
      child.stdin.end(JSON.stringify(request));
    });
  }
}

async function checkDigest(path: string, expected: string): Promise<void> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  if (hash.digest('hex') !== expected)
    throw new Error('The release checksum differs from its publication. Try again to download it again.');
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
  const message = error instanceof Error ? error.message : String(error);
  if ((error as NodeJS.ErrnoException)?.code === 'ENOSPC' || message === 'ENOSPC' || /no space left/i.test(message))
    return 'This Mac does not have enough free disk space. Free some space, then try again.';
  return message.replace(/^Home setup refused: /, '');
}
