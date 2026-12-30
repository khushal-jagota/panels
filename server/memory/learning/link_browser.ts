/**
 * Sandboxed, network-isolated headless Chromium fallback for pages that require JavaScript.
 * Chromium runs with its sandbox on, no network of its own (DNS mapped to NOTFOUND + dead proxy
 * with loopback bypass disabled), clean environment, empty temp folder, one page at a time,
 * GET-only routing through `fetch_public`, and PID-only process cleanup.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Browser, BrowserServer, Route } from 'playwright-core';
import type { BrowserAcquireResult } from './link_browser_manager.ts';
import {
  fetch_public,
  GENERAL_USER_AGENT,
  is_action_url,
  is_internal_url,
  type PublicFetchOptions,
} from './link_safety.ts';

export const BROWSER_TIMEOUT_MS = 15_000;
export const MAX_BROWSER_REQUESTS = 40;
export const MAX_BROWSER_TOTAL_BYTES = 25 * 1024 * 1024;
export const NO_BROWSER_REASON = 'needs a browser (Chromium is not installed on this home)';

const BLOCKED_RESOURCE_TYPES = new Set(['image', 'media', 'font', 'websocket', 'manifest']);
const STRIPPED_RESPONSE_HEADERS = new Set([
  'set-cookie',
  'set-cookie2',
  'content-encoding',
  'content-length',
  'transfer-encoding',
  'connection',
]);

/** Keep Chromium's own sandbox on; cut off all direct DNS, proxy bypass, WebRTC UDP, extensions, and background traffic. */
export const ISOLATED_BROWSER_ARGS = [
  '--mute-audio',
  '--use-mock-keychain',
  '--password-store=basic',
  '--disable-extensions',
  '--no-default-browser-check',
  '--host-resolver-rules=MAP * ~NOTFOUND',
  '--proxy-server=http://127.0.0.1:1',
  '--proxy-bypass-list=<-loopback>',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-sync',
  '--metrics-recording-only',
  '--no-first-run',
  '--dns-prefetch-disable',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--disable-features=WebRtcHideLocalIpsWithMdns,PreconnectToSearch,MediaRouter',
];

export type JsRenderResult =
  | {
      readonly ok: true;
      readonly html: string;
      readonly final_url: string;
      readonly status: number;
      readonly requests_made: number;
      readonly total_bytes: number;
    }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly retry_after_browser?: boolean;
    };

export interface BrowserLaunchInfo {
  readonly pid: number | null;
  readonly ws_endpoint: string;
  readonly cmdline: readonly string[];
}

export interface BrowserAcquirer {
  acquire_browser(): Promise<BrowserAcquireResult>;
  view?(): { readonly state: string };
}

export interface JsRenderOptions extends PublicFetchOptions {
  readonly temp_root?: string;
  readonly path_env?: string;
  readonly max_requests?: number;
  readonly max_total_bytes?: number;
  /** On-demand browser discovery, probing, and download manager for memory link reading. */
  readonly browser_manager?: BrowserAcquirer;
  /** Test hook: force missing or alternate Chromium without touching the machine's browser cache. */
  readonly chromium_executable?: string | null;
  /** Test hook: inspect the real launched browser process and server endpoint. */
  readonly on_launch?: (info: BrowserLaunchInfo) => void;
}

export type JsRenderer = (url: string, options: JsRenderOptions) => Promise<JsRenderResult>;

/** Serialize headless Chromium renders to strictly one page at a time. */
let render_queue: Promise<unknown> = Promise.resolve();

function serialized<T>(work: () => Promise<T>): Promise<T> {
  const next = render_queue.then(work, work);
  render_queue = next.then(
    () => {},
    () => {},
  );
  return next;
}

async function resolve_chromium_binary(override?: string | null): Promise<{
  readonly browsers_path: string | null;
  readonly use_shell: boolean;
  readonly executable_path?: string;
} | null> {
  if (override === null) return null;
  if (typeof override === 'string') {
    return existsSync(override)
      ? { browsers_path: null, use_shell: false, executable_path: override }
      : null;
  }
  try {
    const { chromium } = await import('playwright-core');
    const default_exe = chromium.executablePath();
    const chromium_dir = dirname(dirname(default_exe));
    const browsers_path = dirname(chromium_dir);
    const rev = basename(chromium_dir).replace(/^chromium-/, '');
    if (rev && existsSync(join(browsers_path, `chromium_headless_shell-${rev}`))) {
      return { browsers_path, use_shell: true };
    }
    if (existsSync(default_exe)) {
      return { browsers_path, use_shell: false, executable_path: default_exe };
    }
    return null;
  } catch {
    return null;
  }
}

export function classify_browser_launch_error(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error);
  if (/executable doesn't exist|enoent|browser.*not found/i.test(msg)) {
    return NO_BROWSER_REASON;
  }
  if (/no usable sandbox|sandbox/i.test(msg)) {
    return 'browser failed to start (sandbox unavailable)';
  }
  return 'browser failed to start';
}

export function read_process_cmdline(pid: number | null): readonly string[] {
  if (!pid || !Number.isSafeInteger(pid) || pid <= 1) return [];
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
  } catch {
    try {
      const out = execFileSync('ps', ['-o', 'args=', '-p', String(pid)], {
        encoding: 'utf8',
      }).trim();
      return out ? out.split(/\s+/) : [];
    } catch {
      return [];
    }
  }
}

function kill_server_pid(server: BrowserServer | null, signal: 'SIGTERM' | 'SIGKILL'): void {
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
 * Renders one JavaScript-dependent public page in an isolated headless Chromium instance.
 * Every allowed GET request is fulfilled exclusively by `fetch_public`.
 */
export function render_js_page(
  raw_url: string,
  options: JsRenderOptions = {},
): Promise<JsRenderResult> {
  return serialized(() => render_js_page_once(raw_url, options));
}

async function render_js_page_once(
  raw_url: string,
  options: JsRenderOptions,
): Promise<JsRenderResult> {
  let target: URL;
  try {
    target = new URL(raw_url);
  } catch {
    return { ok: false, reason: 'invalid url' };
  }
  if (is_internal_url(target, options.own_origin)) {
    return { ok: false, reason: 'internal address' };
  }
  if (is_action_url(target)) {
    return { ok: false, reason: 'not opened (action link)' };
  }

  let resolved: {
    readonly browsers_path: string | null;
    readonly use_shell: boolean;
    readonly executable_path?: string;
  } | null = null;

  if (options.chromium_executable === undefined && options.browser_manager) {
    const acquired = await options.browser_manager.acquire_browser();
    if (acquired.status === 'downloading') {
      return { ok: false, reason: acquired.reason, retry_after_browser: true };
    }
    if (acquired.status === 'unavailable') {
      return {
        ok: false,
        reason: acquired.reason,
        ...(acquired.retryable ? { retry_after_browser: true } : {}),
      };
    }
    resolved = { browsers_path: null, use_shell: false, executable_path: acquired.executable_path };
  } else {
    resolved = await resolve_chromium_binary(options.chromium_executable);
  }
  if (!resolved) return { ok: false, reason: NO_BROWSER_REASON };

  const timeout_ms = options.timeout_ms ?? BROWSER_TIMEOUT_MS;
  const max_requests = options.max_requests ?? MAX_BROWSER_REQUESTS;
  const max_total_bytes = options.max_total_bytes ?? MAX_BROWSER_TOTAL_BYTES;
  const deadline_ms = Date.now() + timeout_ms;

  const base = options.temp_root ?? tmpdir();
  await mkdir(base, { recursive: true, mode: 0o700 });
  const empty_home = await mkdtemp(join(base, 'link-browser-'));

  let server: BrowserServer | null = null;
  let browser: Browser | null = null;
  const limit_signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(timeout_ms)])
    : AbortSignal.timeout(timeout_ms);
  const deadline_hit = new Promise<'deadline'>((resolve) => {
    if (limit_signal.aborted) {
      resolve('deadline');
      return;
    }
    limit_signal.addEventListener(
      'abort',
      () => {
        kill_server_pid(server, 'SIGKILL');
        resolve('deadline');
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
      ...(resolved.browsers_path ? { PLAYWRIGHT_BROWSERS_PATH: resolved.browsers_path } : {}),
    };

    try {
      const launched = await until_abort(
        chromium.launchServer({
          headless: true,
          chromiumSandbox: true,
          host: '127.0.0.1',
          ...(resolved.use_shell
            ? { channel: 'chromium-headless-shell' }
            : { executablePath: resolved.executable_path }),
          env: clean_env,
          args: ISOLATED_BROWSER_ARGS,
          timeout: Math.min(timeout_ms, 10_000),
        }),
      );
      if (launched === 'deadline') return { ok: false, reason: 'timeout' };
      server = launched;
    } catch (error) {
      if (limit_signal.aborted) return { ok: false, reason: 'timeout' };
      return { ok: false, reason: classify_browser_launch_error(error) };
    }

    if (options.on_launch) {
      const pid = server.process()?.pid ?? null;
      options.on_launch({
        pid,
        ws_endpoint: server.wsEndpoint(),
        cmdline: read_process_cmdline(pid),
      });
    }

    const remaining = () => Math.max(1, deadline_ms - Date.now());
    const connected = await until_abort(
      chromium.connect(server.wsEndpoint(), { timeout: remaining() }),
    );
    if (connected === 'deadline') return { ok: false, reason: 'timeout' };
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
    if (context === 'deadline') return { ok: false, reason: 'timeout' };

    let requests_made = 0;
    let total_bytes = 0;
    let final_url = raw_url;
    let final_status = 200;
    let main_failure_reason: string | null = null;

    const ws_routed = await until_abort(
      context.routeWebSocket('**/*', (ws) => {
        void ws.close({ code: 1008, reason: 'blocked' }).catch(() => {});
      }),
    );
    if (ws_routed === 'deadline') return { ok: false, reason: 'timeout' };

    const page = await until_abort(context.newPage());
    if (page === 'deadline') return { ok: false, reason: 'timeout' };

    const handle_route = async (route: Route): Promise<void> => {
      if (limit_signal.aborted) {
        await route.abort('blockedbyclient');
        return;
      }
      const request = route.request();
      const is_main = request.isNavigationRequest() && request.frame() === page.mainFrame();
      if (request.method() !== 'GET') {
        await route.abort('blockedbyclient');
        return;
      }
      if (!is_main && BLOCKED_RESOURCE_TYPES.has(request.resourceType())) {
        await route.abort('blockedbyclient');
        return;
      }
      let req_url: URL;
      try {
        req_url = new URL(request.url());
      } catch {
        await route.abort('blockedbyclient');
        return;
      }
      if (
        (req_url.protocol !== 'http:' && req_url.protocol !== 'https:') ||
        is_internal_url(req_url, options.own_origin) ||
        is_action_url(req_url)
      ) {
        await route.abort('blockedbyclient');
        return;
      }
      if (
        requests_made >= max_requests ||
        total_bytes >= max_total_bytes ||
        Date.now() >= deadline_ms
      ) {
        await route.abort('blockedbyclient');
        return;
      }
      requests_made++;
      const left_bytes = Math.max(0, max_total_bytes - total_bytes);
      const res = await fetch_public(req_url.href, {
        own_origin: options.own_origin,
        timeout_ms: remaining(),
        max_bytes: left_bytes,
        max_redirects: options.max_redirects,
        signal: limit_signal,
        lookup: options.lookup,
        connect_override: options.connect_override,
        accept: is_main ? 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1' : '*/*',
      });
      if (!res.ok) {
        if (is_main) main_failure_reason = res.reason;
        await route.abort('blockedbyclient');
        return;
      }
      total_bytes += res.body.length;
      if (total_bytes > max_total_bytes) {
        if (is_main)
          main_failure_reason = `file over size limit (${Math.round(max_total_bytes / (1024 * 1024))} MB)`;
        await route.abort('blockedbyclient');
        return;
      }
      if (is_main) {
        final_url = res.final_url;
        final_status = res.status;
      }
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.headers)) {
        if (!STRIPPED_RESPONSE_HEADERS.has(k.toLowerCase())) headers[k] = v;
      }
      await route.fulfill({ status: res.status, headers, body: res.body });
    };

    const routed = await until_abort(
      context.route('**/*', (route) => {
        void handle_route(route).catch(() => route.abort('blockedbyclient').catch(() => {}));
      }),
    );
    if (routed === 'deadline') return { ok: false, reason: 'timeout' };

    try {
      const goto_res = await until_abort(
        page.goto(raw_url, { waitUntil: 'networkidle', timeout: remaining() }),
      );
      if (goto_res === 'deadline') return { ok: false, reason: 'timeout' };
    } catch (error) {
      if (limit_signal.aborted) return { ok: false, reason: 'timeout' };
      if (main_failure_reason) return { ok: false, reason: main_failure_reason };
      const msg = error instanceof Error ? error.message : String(error);
      if (!/timeout/i.test(msg)) {
        return { ok: false, reason: 'no text' };
      }
      const partial = await until_abort(page.content().catch(() => ''));
      if (partial === 'deadline' || !partial) return { ok: false, reason: 'timeout' };
      return {
        ok: true,
        html: partial,
        final_url,
        status: final_status,
        requests_made,
        total_bytes,
      };
    }

    const html = await until_abort(page.content().catch(() => ''));
    if (html === 'deadline') return { ok: false, reason: 'timeout' };
    return {
      ok: true,
      html,
      final_url,
      status: final_status,
      requests_made,
      total_bytes,
    };
  } catch {
    return { ok: false, reason: limit_signal.aborted ? 'timeout' : 'no text' };
  } finally {
    if (!limit_signal.aborted && browser) {
      await Promise.race([browser.close().catch(() => {}), sleep(500)]);
    }
    await stop_server_by_pid(server, limit_signal.aborted);
    await rm(empty_home, { recursive: true, force: true });
  }
}
