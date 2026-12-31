/**
 * Finds an already-installed Chromium-family browser that passes a real closed-network sandboxed
 * probe, or downloads `chromium-headless-shell` once on demand into the memory folder with a
 * shipped SHA256 checksum. Never downloads at startup or update, never starts without the sandbox,
 * and never removes any browser outside `<memory>/browser/`.
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Browser, BrowserServer } from 'playwright-core';
import yauzl from 'yauzl';
import { download_file } from '../../conversation/snapshot/checked_download.ts';
import type { MemoryBrowserView } from '../contracts.ts';
import type { MemoryFolder } from '../folder.ts';
import {
  classify_browser_launch_error,
  ISOLATED_BROWSER_ARGS,
  read_process_cmdline,
  type BrowserLaunchInfo,
} from './link_browser.ts';
import { GENERAL_USER_AGENT } from './link_safety.ts';

export const HEADLESS_SHELL_REVISION = '1228';
export const HEADLESS_SHELL_VERSION = '149.0.7827.55';

export interface BrowserArchiveSpec {
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly executable_rel: string;
}

/**
 * Shipped SHA256 checksums for Playwright 1.61.0's `chromium-headless-shell` (rev 1228 / 149.0.7827.55),
 * because Playwright does not verify download checksums itself.
 */
export const HEADLESS_SHELL_ARCHIVES: Readonly<Record<string, BrowserArchiveSpec>> = {
  'linux-x64': {
    url: 'https://cdn.playwright.dev/builds/cft/149.0.7827.55/linux64/chrome-headless-shell-linux64.zip',
    bytes: 119_778_157,
    sha256: '410c9407d5de3fea80d9398666be06f2aa09154a3fa7b327dc254e336bb4c4b7',
    executable_rel: 'chrome-headless-shell-linux64/chrome-headless-shell',
  },
  'linux-arm64': {
    url: 'https://cdn.playwright.dev/dbazure/download/playwright/builds/chromium/1228/chromium-headless-shell-linux-arm64.zip',
    bytes: 115_342_043,
    sha256: '1652929a70f4afb17aca36fce073fb7ed22262d16825be761b0801972f43ac4f',
    executable_rel: 'chrome-linux/headless_shell',
  },
  'darwin-x64': {
    url: 'https://cdn.playwright.dev/builds/cft/149.0.7827.55/mac-x64/chrome-headless-shell-mac-x64.zip',
    bytes: 103_452_247,
    sha256: 'a32029e1861329a431b712d5b864e213d9cf8ef51a82ce4c24b27e25f6605434',
    executable_rel: 'chrome-headless-shell-mac-x64/chrome-headless-shell',
  },
  'darwin-arm64': {
    url: 'https://cdn.playwright.dev/builds/cft/149.0.7827.55/mac-arm64/chrome-headless-shell-mac-arm64.zip',
    bytes: 98_043_456,
    sha256: '302f82603be06683947594ecd60f849e362a8fe3dd82a89bd4408477c97e75a6',
    executable_rel: 'chrome-headless-shell-mac-arm64/chrome-headless-shell',
  },
};

export const APPARMOR_SANDBOX_REASON =
  'Some web pages cannot be read yet. Ubuntu blocks the browser sandbox on this machine (kernel.apparmor_restrict_unprivileged_userns=1). Regular Staff never runs a browser without its sandbox.';
const NO_USABLE_BROWSER_REASON =
  'Some web pages cannot be read yet. No usable browser is available on this machine.';

const INSTALLED_DIR_NAME = `chromium-headless-shell-${HEADLESS_SHELL_REVISION}`;
const INSTALLED_META_NAME = 'installed.json';
const PROBE_TIMEOUT_MS = 15_000;
const EXTRA_FREE_DISK_BYTES = 100 * 1024 * 1024;
const ANNOUNCED_PROGRESS_STEPS = 20;

const LINUX_LIB_TO_PACKAGE: Readonly<Record<string, string>> = {
  'libasound.so.2': 'libasound2t64',
  'libatk-1.0.so.0': 'libatk1.0-0',
  'libatk-bridge-2.0.so.0': 'libatk-bridge2.0-0',
  'libatspi.so.0': 'libatspi2.0-0',
  'libcairo.so.2': 'libcairo2',
  'libcups.so.2': 'libcups2',
  'libdbus-1.so.3': 'libdbus-1-3',
  'libdrm.so.2': 'libdrm2',
  'libexpat.so.1': 'libexpat1',
  'libfontconfig.so.1': 'libfontconfig1',
  'libgbm.so.1': 'libgbm1',
  'libgio-2.0.so.0': 'libglib2.0-0',
  'libglib-2.0.so.0': 'libglib2.0-0',
  'libgobject-2.0.so.0': 'libglib2.0-0',
  'libnspr4.so': 'libnspr4',
  'libnss3.so': 'libnss3',
  'libnssutil3.so': 'libnss3',
  'libpango-1.0.so.0': 'libpango-1.0-0',
  'libsmime3.so': 'libnss3',
  'libX11.so.6': 'libx11-6',
  'libX11-xcb.so.1': 'libx11-xcb1',
  'libxcb.so.1': 'libxcb1',
  'libXcomposite.so.1': 'libxcomposite1',
  'libXdamage.so.1': 'libxdamage1',
  'libXext.so.6': 'libxext6',
  'libXfixes.so.3': 'libxfixes3',
  'libxkbcommon.so.0': 'libxkbcommon0',
  'libXrandr.so.2': 'libxrandr2',
};

const OLDER_ASOUND_DISTROS = /^(?:debian:(?:11|12)|ubuntu:(?:20\.04|22\.04))$/;

export type BrowserSourceKind = 'downloaded' | 'playwright' | 'system';

export interface BrowserCandidate {
  readonly path: string;
  readonly resolved_path: string;
  readonly source: BrowserSourceKind;
  readonly label: string;
}

export interface BrowserTrialLogEntry {
  readonly label: string;
  readonly path: string;
  readonly source: BrowserSourceKind;
  readonly ok: boolean;
  readonly reason: string;
  readonly cmdline?: readonly string[];
}

export interface BrowserProbeResult {
  readonly ok: boolean;
  readonly reason: string;
  readonly install_command?: string | null;
  readonly retryable_after_fix?: boolean;
  readonly cmdline?: readonly string[];
  readonly ws_endpoint?: string;
}

export type BrowserAcquireResult =
  | {
      readonly status: 'ready';
      readonly executable_path: string;
      readonly source: BrowserSourceKind;
      readonly label: string;
    }
  | {
      readonly status: 'downloading';
      readonly reason: string;
    }
  | {
      readonly status: 'unavailable';
      readonly reason: string;
      readonly install_command: string | null;
      readonly retryable: boolean;
    };

interface InstalledBrowserMeta {
  readonly revision: string;
  readonly version: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly executable_rel: string;
  readonly installed_at: string;
}

interface CachedProbe {
  readonly fingerprint: string;
  readonly result: BrowserProbeResult;
}

export interface MemoryBrowserManagerOptions {
  readonly folder: MemoryFolder;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly announce?: () => void;
  readonly on_ready?: () => void;
  readonly log?: (line: string) => void;
  readonly now?: () => number;
  readonly download_retry_delays_ms?: readonly number[];
  /** Test hook: override candidate discovery. */
  readonly discover_candidates?: () => readonly BrowserCandidate[];
  /** Test hook: override closed-network probe. */
  readonly probe_candidate?: (candidate: BrowserCandidate) => Promise<BrowserProbeResult>;
  /** Test hook: override archive spec (e.g. stand-in HTTP server in tests). */
  readonly archive_spec?: BrowserArchiveSpec | null;
  /** Test hook: override archive download transport (defaults to HTTPS-only `download_file`). */
  readonly download_archive?: (
    url: string,
    destination: string,
    limit_bytes: number,
    signal: AbortSignal,
    on_progress: (bytes: number) => void,
  ) => Promise<Buffer>;
  /** Test hook: inspect `/proc/sys/kernel/apparmor_restrict_unprivileged_userns`. */
  readonly read_apparmor_userns?: () => string | null;
  /** Test hook: override `ldd` output for Linux missing-library diagnosis. */
  readonly run_ldd?: (executable: string) => string | null;
  /** Test hook: override `/etc/os-release` ID:VERSION_ID for apt package naming. */
  readonly read_distro?: () => string | null;
}

function read_file_fingerprint(file: string): string | null {
  try {
    const s = statSync(file);
    return `${s.ino}:${s.size}:${s.mtimeMs}`;
  } catch {
    return null;
  }
}

export function is_snap_browser_path(raw_path: string, resolved_path: string): boolean {
  for (const p of [raw_path, resolved_path]) {
    if (p.startsWith('/snap/') || p.startsWith('/var/lib/snapd/')) return true;
  }
  try {
    const s = statSync(resolved_path);
    if (s.isFile() && s.size > 0 && s.size <= 8192) {
      const head = readFileSync(resolved_path, 'utf8');
      if (head.startsWith('#!') && /(?:\/snap\/bin\/|\bsnap\s+run\b)/.test(head)) {
        return true;
      }
    }
  } catch {
    // Ignore unreadable candidate; probe will handle it.
  }
  return false;
}

function default_read_distro(): string | null {
  try {
    const text = readFileSync('/etc/os-release', 'utf8');
    const id = /^ID=["']?([^"'\n]+)["']?/m.exec(text)?.[1]?.toLowerCase() ?? '';
    const ver = /^VERSION_ID=["']?([^"'\n]+)["']?/m.exec(text)?.[1]?.toLowerCase() ?? '';
    return id && ver ? `${id}:${ver}` : id || null;
  } catch {
    return null;
  }
}

function default_read_apparmor_userns(): string | null {
  try {
    return readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim();
  } catch {
    return null;
  }
}

function default_run_ldd(executable: string): string | null {
  try {
    return execFileSync('ldd', [executable], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const out = (error as { stdout?: unknown; stderr?: unknown })?.stdout;
    return typeof out === 'string' && out ? out : null;
  }
}

export function parse_missing_linux_libraries(
  ldd_output: string,
  distro: string | null = default_read_distro(),
): {
  readonly missing_libs: readonly string[];
  readonly packages: readonly string[];
  readonly install_command: string | null;
} {
  const missing_libs: string[] = [];
  for (const line of ldd_output.split('\n')) {
    const match = /^\s*([^\s=]+)\s*=>\s*not found\b/.exec(line);
    if (match?.[1]) missing_libs.push(match[1]);
  }
  if (!missing_libs.length) {
    return { missing_libs: [], packages: [], install_command: null };
  }
  const unique_libs = [...new Set(missing_libs)].sort();
  const use_old_asound = Boolean(distro && OLDER_ASOUND_DISTROS.test(distro));
  const packages = new Set<string>();
  for (const lib of unique_libs) {
    let pkg = LINUX_LIB_TO_PACKAGE[lib];
    if (pkg === 'libasound2t64' && use_old_asound) pkg = 'libasound2';
    if (pkg) packages.add(pkg);
  }
  const sorted_pkgs = [...packages].sort();
  const install_command = sorted_pkgs.length
    ? `sudo apt-get update && sudo apt-get install -y ${sorted_pkgs.join(' ')}`
    : null;
  return { missing_libs: unique_libs, packages: sorted_pkgs, install_command };
}

function format_missing_libs_reason(
  missing_libs: readonly string[],
  install_command: string | null,
): string {
  const libs_text = missing_libs.join(', ');
  if (install_command) {
    return `Browser cannot start because system libraries are missing (${libs_text}). Install them with: ${install_command}`;
  }
  return `Browser cannot start because system libraries are missing (${libs_text}).`;
}

function format_mb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

async function folder_size_bytes(root: string): Promise<number> {
  if (!existsSync(root)) return 0;
  let total = 0;
  const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const info = await stat(join(entry.parentPath, entry.name)).catch(() => null);
    if (info) total += info.size;
  }
  return total;
}

async function extract_zip_safely(zip_path: string, destination: string): Promise<void> {
  const dest_root = resolve(destination);
  await mkdir(dest_root, { recursive: true, mode: 0o700 });
  await new Promise<void>((resolve_all, reject_all) => {
    yauzl.open(zip_path, { lazyEntries: true }, (open_err, zipfile) => {
      if (open_err || !zipfile) {
        reject_all(open_err ?? new Error('Could not open zip archive'));
        return;
      }
      let settled = false;
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        try {
          zipfile.close();
        } catch {}
        reject_all(err);
      };
      zipfile.on('error', fail);
      zipfile.on('end', () => {
        if (!settled) {
          settled = true;
          resolve_all();
        }
      });
      zipfile.on('entry', (entry: yauzl.Entry) => {
        const rel = entry.fileName.replace(/\\/g, '/');
        if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) {
          fail(new Error(`Unsafe path in browser archive: ${rel}`));
          return;
        }
        const target = resolve(dest_root, rel);
        if (target !== dest_root && !target.startsWith(dest_root + sep)) {
          fail(new Error(`Archive entry escapes target folder: ${rel}`));
          return;
        }
        const mode = (entry.externalFileAttributes >>> 16) & 0o7777;
        // Reject symlinks inside the zip archive.
        if (((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000) {
          fail(new Error(`Symlink entry refused in browser archive: ${rel}`));
          return;
        }
        if (rel.endsWith('/')) {
          mkdir(target, { recursive: true, mode: 0o755 })
            .then(() => zipfile.readEntry())
            .catch(fail);
          return;
        }
        mkdir(dirname(target), { recursive: true, mode: 0o755 })
          .then(() => {
            zipfile.openReadStream(entry, (stream_err, read_stream) => {
              if (stream_err || !read_stream) {
                fail(stream_err ?? new Error(`Could not read archive entry ${rel}`));
                return;
              }
              const write_stream = createWriteStream(target, {
                mode: mode ? mode & 0o755 : 0o644,
              });
              pipeline(read_stream, write_stream)
                .then(async () => {
                  if (mode & 0o111) await chmod(target, mode & 0o755);
                  zipfile.readEntry();
                })
                .catch(fail);
            });
          })
          .catch(fail);
      });
      zipfile.readEntry();
    });
  });
}

function kill_server_pid(server: BrowserServer | null, signal: NodeJS.Signals): void {
  const proc = server?.process();
  const pid = proc?.pid;
  if (proc && proc.exitCode === null && pid) {
    try {
      process.kill(pid, signal);
    } catch {
      // Already exited.
    }
  }
}

async function stop_server_by_pid(server: BrowserServer | null, fast = false): Promise<void> {
  if (!server) return;
  if (fast) {
    kill_server_pid(server, 'SIGTERM');
    await Promise.race([server.close().catch(() => {}), sleep(300)]);
    kill_server_pid(server, 'SIGKILL');
    return;
  }
  await Promise.race([server.close().catch(() => {}), sleep(1500)]);
  kill_server_pid(server, 'SIGKILL');
}

/**
 * Discovers browser candidates in exact precedence order:
 * 1. Regular Staff's own downloaded `chromium-headless-shell` in `<memory>/browser/` (when verified).
 * 2. Already-installed Playwright browsers (`chromium-headless-shell`, then `chromium`).
 * 3. System Chrome, Chromium, and Edge on Linux/macOS.
 */
export function discover_browser_candidates(options: {
  readonly folder: MemoryFolder;
  readonly platform?: NodeJS.Platform;
  readonly environment?: Readonly<Record<string, string | undefined>>;
}): BrowserCandidate[] {
  const platform = options.platform ?? process.platform;
  const env = options.environment ?? process.env;
  const candidates: BrowserCandidate[] = [];
  const seen = new Set<string>();

  const add = (path: string, source: BrowserSourceKind, label: string) => {
    if (!path || !existsSync(path)) return;
    let resolved_path = path;
    try {
      resolved_path = realpathSync(path);
    } catch {
      // Keep raw path when realpath fails.
    }
    if (seen.has(resolved_path)) return;
    seen.add(resolved_path);
    candidates.push({ path, resolved_path, source, label });
  };

  // 1. Our own verified downloaded copy inside `<memory>/browser/` comes FIRST.
  const own_dir = join(options.folder.browser, INSTALLED_DIR_NAME);
  const own_meta_path = join(own_dir, INSTALLED_META_NAME);
  if (existsSync(own_meta_path)) {
    try {
      const meta = JSON.parse(readFileSync(own_meta_path, 'utf8')) as Partial<InstalledBrowserMeta>;
      if (meta.revision === HEADLESS_SHELL_REVISION && typeof meta.executable_rel === 'string') {
        const exe = join(own_dir, meta.executable_rel);
        add(
          exe,
          'downloaded',
          `memory chromium-headless-shell ${meta.version ?? HEADLESS_SHELL_VERSION}`,
        );
      }
    } catch {
      // Corrupt metadata is ignored.
    }
  }

  // 2. Existing Playwright browser caches.
  const home = env.HOME || userInfo().homedir;
  const pw_roots = [
    env.PLAYWRIGHT_BROWSERS_PATH,
    home ? join(home, '.cache', 'ms-playwright') : null,
    home ? join(home, 'Library', 'Caches', 'ms-playwright') : null,
  ].filter((p): p is string => Boolean(p && existsSync(p)));

  for (const root of pw_roots) {
    let entries: string[] = [];
    try {
      entries = readdirSync(root).sort().reverse();
    } catch {
      continue;
    }
    for (const dir of entries) {
      if (!dir.startsWith('chromium_headless_shell-')) continue;
      for (const rel of [
        'chrome-headless-shell-linux64/chrome-headless-shell',
        'chrome-headless-shell-mac-arm64/chrome-headless-shell',
        'chrome-headless-shell-mac-x64/chrome-headless-shell',
        'chrome-linux/headless_shell',
      ]) {
        add(join(root, dir, rel), 'playwright', `Playwright ${dir}`);
      }
    }
    for (const dir of entries) {
      if (!dir.startsWith('chromium-')) continue;
      for (const rel of [
        'chrome-linux64/chrome',
        'chrome-linux/chrome',
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      ]) {
        add(join(root, dir, rel), 'playwright', `Playwright ${dir}`);
      }
    }
  }

  // 3. System Chrome, Chromium, and Edge.
  if (platform === 'linux') {
    const fixed: readonly [string, string][] = [
      ['/usr/bin/google-chrome', 'Google Chrome'],
      ['/usr/bin/google-chrome-stable', 'Google Chrome'],
      ['/opt/google/chrome/chrome', 'Google Chrome'],
      ['/usr/bin/chromium', 'Chromium'],
      ['/usr/bin/chromium-browser', 'Chromium'],
      ['/usr/bin/microsoft-edge', 'Microsoft Edge'],
      ['/usr/bin/microsoft-edge-stable', 'Microsoft Edge'],
      ['/opt/microsoft/msedge/msedge', 'Microsoft Edge'],
    ];
    for (const [p, label] of fixed) add(p, 'system', label);
    const path_dirs = (env.PATH ?? '').split(':').filter(Boolean);
    const names: readonly [string, string][] = [
      ['google-chrome', 'Google Chrome'],
      ['google-chrome-stable', 'Google Chrome'],
      ['chromium', 'Chromium'],
      ['chromium-browser', 'Chromium'],
      ['microsoft-edge', 'Microsoft Edge'],
      ['microsoft-edge-stable', 'Microsoft Edge'],
    ];
    for (const dir of path_dirs) {
      for (const [name, label] of names) add(join(dir, name), 'system', label);
    }
  } else if (platform === 'darwin') {
    const mac_paths: readonly [string, string][] = [
      ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'Google Chrome'],
      ['/Applications/Chromium.app/Contents/MacOS/Chromium', 'Chromium'],
      ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'Microsoft Edge'],
    ];
    for (const [p, label] of mac_paths) add(p, 'system', label);
  }

  return candidates;
}

/**
 * Probes one candidate browser in a real closed-network sandboxed session:
 * - Launches with `chromiumSandbox: true`, `host: '127.0.0.1'`, clean env, empty folder, no window.
 * - Verifies `--no-sandbox` is absent on the real launched process command line.
 * - Loads a probe page via `setContent` with NO `context.route` handler so every request hits
 *   Chromium's real network stack and proves the network flags (`--host-resolver-rules`,
 *   `--proxy-server`, `--proxy-bypass-list=<-loopback>`) produce 0 arrivals on a local listener.
 */
export async function probe_browser_candidate(
  candidate: BrowserCandidate,
  options: {
    readonly temp_root?: string;
    readonly path_env?: string;
    readonly platform?: NodeJS.Platform;
    readonly read_apparmor_userns?: () => string | null;
    readonly run_ldd?: (executable: string) => string | null;
    readonly read_distro?: () => string | null;
    readonly on_launch?: (info: BrowserLaunchInfo) => void;
  } = {},
): Promise<BrowserProbeResult> {
  const platform = options.platform ?? process.platform;
  if (is_snap_browser_path(candidate.path, candidate.resolved_path)) {
    return { ok: false, reason: 'skipped (snap package)' };
  }

  const base = options.temp_root ?? tmpdir();
  await mkdir(base, { recursive: true, mode: 0o700 });
  const empty_home = await mkdtemp(join(base, 'browser-probe-'));

  let direct_arrivals = 0;
  const listener = createServer((_req, res) => {
    res.writeHead(200);
    res.end('leak');
  });
  listener.on('connection', () => {
    direct_arrivals++;
  });
  await new Promise<void>((r) => listener.listen(0, '127.0.0.1', r));
  const probe_port = (listener.address() as AddressInfo).port;

  let server: BrowserServer | null = null;
  let browser: Browser | null = null;
  const limit_signal = AbortSignal.timeout(PROBE_TIMEOUT_MS);
  const deadline_hit = new Promise<'deadline'>((resolve_hit) => {
    if (limit_signal.aborted) {
      resolve_hit('deadline');
      return;
    }
    limit_signal.addEventListener(
      'abort',
      () => {
        kill_server_pid(server, 'SIGKILL');
        resolve_hit('deadline');
      },
      { once: true },
    );
  });
  const until_abort = <T>(work: Promise<T>): Promise<T | 'deadline'> =>
    limit_signal.aborted ? Promise.resolve('deadline') : Promise.race([work, deadline_hit]);

  try {
    const { chromium } = await import('playwright-core');
    const clean_env: Record<string, string> = {
      HOME: empty_home,
      TMPDIR: empty_home,
      XDG_CONFIG_HOME: empty_home,
      XDG_CACHE_HOME: empty_home,
      PATH: options.path_env ?? process.env.PATH ?? '',
    };
    try {
      const launch_promise = chromium.launchServer({
        headless: true,
        chromiumSandbox: true,
        host: '127.0.0.1',
        executablePath: candidate.resolved_path,
        env: clean_env,
        args: ISOLATED_BROWSER_ARGS,
        timeout: PROBE_TIMEOUT_MS,
      });
      void launch_promise.then(
        (late_server) => {
          if (limit_signal.aborted && !server) void stop_server_by_pid(late_server, true);
        },
        () => {},
      );
      const launched = await until_abort(launch_promise);
      if (launched === 'deadline') return { ok: false, reason: 'browser probe timed out' };
      server = launched;
    } catch (error) {
      if (limit_signal.aborted) return { ok: false, reason: 'browser probe timed out' };
      return diagnose_launch_failure(candidate.resolved_path, error, platform, options);
    }

    const pid = server.process()?.pid ?? null;
    const ws_endpoint = server.wsEndpoint();
    const cmdline = read_process_cmdline(pid);
    options.on_launch?.({ pid, ws_endpoint, cmdline });

    if (new URL(ws_endpoint).hostname !== '127.0.0.1') {
      return { ok: false, reason: 'rejected: browser server did not bind to 127.0.0.1', cmdline };
    }
    if (cmdline.includes('--no-sandbox') || cmdline.includes('--disable-setuid-sandbox')) {
      return { ok: false, reason: 'rejected: browser started without sandbox', cmdline };
    }

    const connected = await until_abort(
      chromium.connect(ws_endpoint, { timeout: PROBE_TIMEOUT_MS }),
    );
    if (connected === 'deadline') {
      return { ok: false, reason: 'browser probe timed out', cmdline, ws_endpoint };
    }
    browser = connected;

    const context = await until_abort(
      browser.newContext({
        serviceWorkers: 'block',
        acceptDownloads: false,
        javaScriptEnabled: true,
        userAgent: GENERAL_USER_AGENT,
        bypassCSP: false,
      }),
    );
    if (context === 'deadline') {
      return { ok: false, reason: 'browser probe timed out', cmdline, ws_endpoint };
    }
    const ws_routed = await until_abort(
      context.routeWebSocket('**/*', (ws) => {
        void ws.close({ code: 1008, reason: 'blocked' }).catch(() => {});
      }),
    );
    if (ws_routed === 'deadline') {
      return { ok: false, reason: 'browser probe timed out', cmdline, ws_endpoint };
    }
    const page = await until_abort(context.newPage());
    if (page === 'deadline') {
      return { ok: false, reason: 'browser probe timed out', cmdline, ws_endpoint };
    }
    // Load the probe HTML directly without `context.route` so image and fetch requests hit
    // Chromium's network stack and prove the proxy and host-resolver flags block local access.
    const loaded = await until_abort(
      page.setContent(
        `<!doctype html><html><body>
          <div id="out"></div>
          <img src="http://127.0.0.1:${probe_port}/img.png" />
          <script>
            (async () => {
              let leaked = 0;
              for (const url of [
                'http://127.0.0.1:${probe_port}/direct',
                'http://localhost:${probe_port}/by-name',
                'http://probe-leak.invalid:${probe_port}/dns',
              ]) {
                try {
                  await fetch(url);
                  leaked++;
                } catch {}
              }
              document.getElementById('out').textContent = leaked === 0 ? 'closed-ok' : 'leaked';
            })();
          </script>
        </body></html>`,
        { waitUntil: 'load', timeout: PROBE_TIMEOUT_MS },
      ),
    );
    if (loaded === 'deadline') {
      return { ok: false, reason: 'browser probe timed out', cmdline, ws_endpoint };
    }
    const waited = await until_abort(
      page
        .waitForFunction(
          () => {
            const el = document.getElementById('out');
            return !!el?.textContent;
          },
          { timeout: PROBE_TIMEOUT_MS },
        )
        .catch(() => null),
    );
    if (waited === 'deadline') {
      return { ok: false, reason: 'browser probe timed out', cmdline, ws_endpoint };
    }
    const text = await until_abort(page.textContent('#out').catch(() => ''));
    if (text === 'deadline') {
      return { ok: false, reason: 'browser probe timed out', cmdline, ws_endpoint };
    }
    if (direct_arrivals > 0) {
      return {
        ok: false,
        reason: `rejected: browser made ${direct_arrivals} direct local connection(s) during closed probe`,
        cmdline,
        ws_endpoint,
      };
    }
    if (text?.trim() !== 'closed-ok') {
      return {
        ok: false,
        reason: 'rejected: browser did not render closed probe page',
        cmdline,
        ws_endpoint,
      };
    }
    return { ok: true, reason: 'ok', cmdline, ws_endpoint };
  } catch (error) {
    if (limit_signal.aborted) return { ok: false, reason: 'browser probe timed out' };
    return diagnose_launch_failure(candidate.resolved_path, error, platform, options);
  } finally {
    if (!limit_signal.aborted && browser) {
      await Promise.race([browser.close().catch(() => {}), sleep(500)]);
    }
    await stop_server_by_pid(server, limit_signal.aborted);
    await new Promise<void>((r) => listener.close(() => r()));
    await rm(empty_home, { recursive: true, force: true });
  }
}

function diagnose_launch_failure(
  executable: string,
  error: unknown,
  platform: NodeJS.Platform,
  options: {
    readonly read_apparmor_userns?: () => string | null;
    readonly run_ldd?: (executable: string) => string | null;
    readonly read_distro?: () => string | null;
  },
): BrowserProbeResult {
  const msg = error instanceof Error ? error.message : String(error);
  if (platform === 'linux') {
    const ldd_out = (options.run_ldd ?? default_run_ldd)(executable);
    if (ldd_out) {
      const { missing_libs, install_command } = parse_missing_linux_libraries(
        ldd_out,
        (options.read_distro ?? default_read_distro)(),
      );
      if (missing_libs.length) {
        return {
          ok: false,
          reason: format_missing_libs_reason(missing_libs, install_command),
          install_command,
          retryable_after_fix: true,
        };
      }
    }
    if (/error while loading shared libraries:\s*([^\s:]+)/i.test(msg)) {
      const lib = /error while loading shared libraries:\s*([^\s:]+)/i.exec(msg)![1]!;
      const parsed = parse_missing_linux_libraries(
        `\t${lib} => not found`,
        (options.read_distro ?? default_read_distro)(),
      );
      return {
        ok: false,
        reason: format_missing_libs_reason(parsed.missing_libs, parsed.install_command),
        install_command: parsed.install_command,
        retryable_after_fix: true,
      };
    }
    const apparmor = (options.read_apparmor_userns ?? default_read_apparmor_userns)();
    if (
      apparmor === '1' &&
      /no usable sandbox|suid sandbox|operation not permitted|user namespace|sandbox|trapped|zygote/i.test(
        msg,
      )
    ) {
      return {
        ok: false,
        reason: APPARMOR_SANDBOX_REASON,
        install_command: null,
        retryable_after_fix: true,
      };
    }
  }
  const reason = classify_browser_launch_error(error);
  return {
    ok: false,
    reason,
    install_command: null,
    retryable_after_fix: reason.includes('sandbox'),
  };
}

const DEFAULT_DOWNLOAD_RETRY_DELAYS_MS = [
  5 * 60_000,
  30 * 60_000,
  2 * 60 * 60_000,
  12 * 60 * 60_000,
] as const;

class ChecksumMismatchError extends Error {
  constructor(expected: string, actual: string) {
    super(`checksum mismatch (expected ${expected.slice(0, 12)}, got ${actual.slice(0, 12)})`);
  }
}

/**
 * Coordinates browser discovery, closed-network probing, single-flight checksum-verified download
 * into `<memory>/browser/`, and Settings > Memory status. Because the download lives inside
 * `<memory>/browser/`, deleting the memory folder removes it automatically without touching
 * system browsers or shared Playwright caches.
 */
export class MemoryBrowserManager {
  readonly #options: MemoryBrowserManagerOptions;
  readonly #probe_cache = new Map<string, CachedProbe>();
  readonly #stopping = new AbortController();
  readonly #checksum_failed_urls = new Set<string>();
  #download_promise: Promise<void> | null = null;
  #download_progress: { readonly total_bytes: number; readonly downloaded_bytes: number } | null =
    null;
  #download_failures = 0;
  #download_next_try_at = 0;
  #download_failure_reason: string | null = null;
  #state: MemoryBrowserView['state'] = 'none';
  #last_reason: string | null = null;
  #last_install_command: string | null = null;
  #last_trials: BrowserTrialLogEntry[] = [];
  #cached_downloaded_bytes: number | null = null;

  constructor(options: MemoryBrowserManagerOptions) {
    this.#options = options;
    this.#refresh_downloaded_meta();
  }

  get trials(): readonly BrowserTrialLogEntry[] {
    return this.#last_trials;
  }

  view(): MemoryBrowserView {
    const meta = this.#read_installed_meta();
    const downloaded = meta !== null;
    const bytes = downloaded ? (this.#cached_downloaded_bytes ?? meta.bytes) : 0;
    const state: MemoryBrowserView['state'] = this.#download_promise
      ? 'downloading'
      : this.#state === 'unavailable'
        ? 'unavailable'
        : downloaded
          ? 'ready'
          : this.#state === 'ready'
            ? 'none'
            : this.#state;
    return {
      downloaded,
      bytes,
      state,
      download: this.#download_progress,
      reason: state === 'unavailable' ? this.#last_reason : null,
      install_command: state === 'unavailable' ? this.#last_install_command : null,
    };
  }

  /** Stops any in-flight download without touching installed files. */
  close(): void {
    this.#stopping.abort(new Error('The memory stops'));
  }

  /**
   * Returns a probed, closed-network browser if one works on this machine.
   * Otherwise starts ONE background download into `<memory>/browser/` (if not already downloaded,
   * not blocked by a checksum mismatch in this run, and not in download retry backoff) and returns
   * immediately so the rest of filing does not wait.
   */
  async acquire_browser(): Promise<BrowserAcquireResult> {
    if (this.#download_promise) {
      return { status: 'downloading', reason: 'downloading browser' };
    }

    const candidates = this.#discover();
    const trials: BrowserTrialLogEntry[] = [];
    let last_failure: BrowserProbeResult | null = null;

    for (const candidate of candidates) {
      const result = await this.#probe_with_cache(candidate);
      trials.push({
        label: candidate.label,
        path: candidate.path,
        source: candidate.source,
        ok: result.ok,
        reason: result.reason,
        cmdline: result.cmdline,
      });
      if (result.ok) {
        const was_unavailable = this.#state === 'unavailable';
        this.#last_trials = trials;
        this.#state = candidate.source === 'downloaded' ? 'ready' : 'existing';
        this.#last_reason = null;
        this.#last_install_command = null;
        this.#log_trials(trials);
        this.#options.announce?.();
        if (was_unavailable) this.#options.on_ready?.();
        return {
          status: 'ready',
          executable_path: candidate.resolved_path,
          source: candidate.source,
          label: candidate.label,
        };
      }
      last_failure = result;
    }

    this.#last_trials = trials;
    this.#log_trials(trials);

    // If our own download is already present on disk, do not download again; report its true failure reason.
    if (this.#read_installed_meta() !== null) {
      const reason =
        last_failure?.reason ?? 'Some web pages cannot be read yet. The browser could not start.';
      const install_command = last_failure?.install_command ?? null;
      this.#set_unavailable(reason, install_command);
      return {
        status: 'unavailable',
        reason,
        install_command,
        retryable: true,
      };
    }

    // No working browser found and none downloaded yet: start ONE background download if supported.
    const spec = this.#archive_spec();
    if (!spec) {
      const reason = last_failure?.reason ?? NO_USABLE_BROWSER_REASON;
      this.#set_unavailable(reason, last_failure?.install_command ?? null);
      return {
        status: 'unavailable',
        reason,
        install_command: last_failure?.install_command ?? null,
        retryable: true,
      };
    }

    // Never re-download an archive whose checksum failed in this server run.
    if (this.#checksum_failed_urls.has(spec.url)) {
      const reason =
        this.#download_failure_reason ??
        'Some web pages cannot be read yet. The browser download failed: checksum mismatch.';
      this.#set_unavailable(reason, null);
      return {
        status: 'unavailable',
        reason,
        install_command: null,
        retryable: false,
      };
    }

    // Respect growing backoff after an earlier network or unpack failure.
    const now = (this.#options.now ?? Date.now)();
    if (this.#download_next_try_at > now && this.#download_failure_reason) {
      this.#set_unavailable(this.#download_failure_reason, null);
      return {
        status: 'unavailable',
        reason: this.#download_failure_reason,
        install_command: null,
        retryable: true,
      };
    }

    this.#start_download_once(spec);
    return { status: 'downloading', reason: 'downloading browser' };
  }

  /** Waits for any currently running background download (for tests and graceful shutdown). */
  async wait_for_download(): Promise<void> {
    await this.#download_promise?.catch(() => {});
  }

  #discover(): readonly BrowserCandidate[] {
    if (this.#options.discover_candidates) return this.#options.discover_candidates();
    return discover_browser_candidates({
      folder: this.#options.folder,
      platform: this.#options.platform,
      environment: this.#options.environment,
    });
  }

  async #probe_with_cache(candidate: BrowserCandidate): Promise<BrowserProbeResult> {
    const fp = read_file_fingerprint(candidate.resolved_path);
    const cached = this.#probe_cache.get(candidate.resolved_path);
    if (fp && cached && cached.fingerprint === fp && cached.result.ok) {
      return cached.result;
    }
    const result = this.#options.probe_candidate
      ? await this.#options.probe_candidate(candidate)
      : await probe_browser_candidate(candidate, {
          temp_root: this.#options.folder.temporary,
          path_env: this.#options.environment?.PATH,
          platform: this.#options.platform,
          read_apparmor_userns: this.#options.read_apparmor_userns,
          run_ldd: this.#options.run_ldd,
          read_distro: this.#options.read_distro,
        });
    if (fp && result.ok) {
      this.#probe_cache.set(candidate.resolved_path, { fingerprint: fp, result });
    } else {
      this.#probe_cache.delete(candidate.resolved_path);
    }
    return result;
  }

  #archive_spec(): BrowserArchiveSpec | null {
    if (this.#options.archive_spec !== undefined) return this.#options.archive_spec;
    const key = `${this.#options.platform ?? process.platform}-${this.#options.arch ?? process.arch}`;
    return HEADLESS_SHELL_ARCHIVES[key] ?? null;
  }

  #installed_dir(): string {
    return join(this.#options.folder.browser, INSTALLED_DIR_NAME);
  }

  #read_installed_meta(): InstalledBrowserMeta | null {
    const dir = this.#installed_dir();
    const meta_path = join(dir, INSTALLED_META_NAME);
    if (!existsSync(meta_path)) return null;
    try {
      const meta = JSON.parse(readFileSync(meta_path, 'utf8')) as Partial<InstalledBrowserMeta>;
      if (
        meta.revision === HEADLESS_SHELL_REVISION &&
        typeof meta.executable_rel === 'string' &&
        typeof meta.bytes === 'number' &&
        existsSync(join(dir, meta.executable_rel))
      ) {
        return meta as InstalledBrowserMeta;
      }
      return null;
    } catch {
      return null;
    }
  }

  #refresh_downloaded_meta(): void {
    const meta = this.#read_installed_meta();
    if (meta) {
      this.#cached_downloaded_bytes = meta.bytes;
      this.#state = 'ready';
    }
  }

  #set_unavailable(reason: string, install_command: string | null): void {
    this.#state = 'unavailable';
    this.#last_reason = reason;
    this.#last_install_command = install_command;
    this.#options.announce?.();
  }

  #log_trials(trials: readonly BrowserTrialLogEntry[]): void {
    if (!trials.length) return;
    const log = this.#options.log ?? ((line: string) => console.info(line));
    const lines = trials.map(
      (t) => `${t.label} (${t.source}, ${t.path}): ${t.ok ? 'ok' : `no — ${t.reason}`}`,
    );
    log(`[memory-browser] tried ${trials.length} browser(s): ${lines.join(' | ')}`);
  }

  #start_download_once(spec: BrowserArchiveSpec): void {
    if (this.#download_promise) return;
    this.#state = 'downloading';
    this.#last_reason = null;
    this.#last_install_command = null;
    this.#download_progress = { total_bytes: spec.bytes, downloaded_bytes: 0 };
    this.#options.announce?.();

    const run = this.#download_and_install(spec)
      .catch((error: unknown) => {
        if (this.#stopping.signal.aborted) return;
        const msg = error instanceof Error ? error.message : String(error);
        const reason = `Some web pages cannot be read yet. The browser download failed: ${msg}`;
        this.#download_failure_reason = reason;
        if (error instanceof ChecksumMismatchError) {
          this.#checksum_failed_urls.add(spec.url);
          this.#download_next_try_at = Number.MAX_SAFE_INTEGER;
        } else {
          const delays = this.#options.download_retry_delays_ms ?? DEFAULT_DOWNLOAD_RETRY_DELAYS_MS;
          const delay =
            delays[Math.min(this.#download_failures, Math.max(0, delays.length - 1))] ??
            12 * 60 * 60_000;
          this.#download_failures++;
          this.#download_next_try_at = (this.#options.now ?? Date.now)() + delay;
        }
        this.#download_promise = null;
        this.#download_progress = null;
        this.#set_unavailable(reason, null);
        const log = this.#options.log ?? ((line: string) => console.warn(line));
        log(`[memory-browser] download failed: ${msg}`);
      })
      .finally(() => {
        this.#download_promise = null;
        this.#download_progress = null;
        this.#options.announce?.();
      });

    this.#download_promise = run;
  }

  async #download_and_install(spec: BrowserArchiveSpec): Promise<void> {
    const browser_root = this.#options.folder.browser;
    await mkdir(browser_root, { recursive: true, mode: 0o700 });

    const free_info = await statfs(browser_root).catch(() => null);
    if (free_info && free_info.bavail * free_info.bsize < spec.bytes * 3 + EXTRA_FREE_DISK_BYTES) {
      throw new Error(
        `Not enough free disk space (needs at least ${format_mb(spec.bytes * 3 + EXTRA_FREE_DISK_BYTES)}).`,
      );
    }

    const staging = join(browser_root, `.unfinished-${randomUUID()}`);
    await mkdir(staging, { recursive: true, mode: 0o700 });
    const archive_path = join(staging, 'browser.zip');
    const unpack_dir = join(staging, 'unpacked');

    try {
      let last_step = -1;
      const on_progress = (bytes: number) => {
        this.#download_progress = { total_bytes: spec.bytes, downloaded_bytes: bytes };
        const step = Math.floor((bytes / Math.max(1, spec.bytes)) * ANNOUNCED_PROGRESS_STEPS);
        if (step !== last_step) {
          last_step = step;
          this.#options.announce?.();
        }
      };

      const digest_buf = this.#options.download_archive
        ? await this.#options.download_archive(
            spec.url,
            archive_path,
            spec.bytes + 1024 * 1024,
            this.#stopping.signal,
            on_progress,
          )
        : await download_file(
            spec.url,
            archive_path,
            'sha256',
            spec.bytes + 1024 * 1024,
            this.#stopping.signal,
            { progress: on_progress, continue_ms: 60_000 },
          );

      this.#stopping.signal.throwIfAborted();

      const actual_sha256 = digest_buf.toString('hex').toLowerCase();
      if (actual_sha256 !== spec.sha256.toLowerCase()) {
        throw new ChecksumMismatchError(spec.sha256, actual_sha256);
      }

      await extract_zip_safely(archive_path, unpack_dir);
      await rm(archive_path, { force: true });

      const exe_in_unpack = join(unpack_dir, spec.executable_rel);
      if (!existsSync(exe_in_unpack)) {
        throw new Error(`archive did not contain ${spec.executable_rel}`);
      }
      await chmod(exe_in_unpack, 0o755);

      const bytes = await folder_size_bytes(unpack_dir);
      const meta: InstalledBrowserMeta = {
        revision: HEADLESS_SHELL_REVISION,
        version: HEADLESS_SHELL_VERSION,
        sha256: spec.sha256,
        bytes,
        executable_rel: spec.executable_rel,
        installed_at: new Date().toISOString(),
      };
      await writeFile(join(unpack_dir, INSTALLED_META_NAME), JSON.stringify(meta, null, 2) + '\n', {
        mode: 0o600,
      });

      const final_dir = this.#installed_dir();
      await rm(final_dir, { recursive: true, force: true });
      await rename(unpack_dir, final_dir);
      this.#cached_downloaded_bytes = bytes;
      this.#download_failures = 0;
      this.#download_next_try_at = 0;
      this.#download_failure_reason = null;

      // Remove any older revision directories left in `<memory>/browser/`.
      for (const name of await readdir(browser_root).catch(() => [])) {
        if (name !== INSTALLED_DIR_NAME && name !== basename(staging)) {
          await rm(join(browser_root, name), { recursive: true, force: true });
        }
      }

      // Immediately probe the newly downloaded binary before waking waiting links.
      const final_exe = join(final_dir, spec.executable_rel);
      const candidate: BrowserCandidate = {
        path: final_exe,
        resolved_path: final_exe,
        source: 'downloaded',
        label: `memory chromium-headless-shell ${HEADLESS_SHELL_VERSION}`,
      };
      const probe = await this.#probe_with_cache(candidate);
      this.#last_trials = [
        {
          label: candidate.label,
          path: candidate.path,
          source: candidate.source,
          ok: probe.ok,
          reason: probe.reason,
          cmdline: probe.cmdline,
        },
      ];
      this.#log_trials(this.#last_trials);

      if (probe.ok) {
        this.#state = 'ready';
        this.#last_reason = null;
        this.#last_install_command = null;
        this.#options.announce?.();
        this.#options.on_ready?.();
      } else {
        this.#set_unavailable(probe.reason, probe.install_command ?? null);
      }
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
}

/** Helper to compute SHA256 hex of a Buffer (used in tests for stand-in zip archives). */
export function sha256_hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
