import { mkdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { Page, Route, WebSocketRoute } from 'playwright-core';
import type { CommandResult, Invocation } from '../../cli/contracts.ts';
import { emit, fail_validation, send } from '../../cli/http.ts';
import { CliFailure } from '../../cli/errors.ts';
import { indexHtml } from '../../core/http/static.ts';
import { executor_client_settings } from '../../core/config.ts';
import type { CurrentViewSnapshot } from '../../../web/src/lib/navigation/contracts.ts';
import { rescopeFromSnapshots } from '../../../web/src/lib/navigation/views/rescopeFrame.ts';

const ORIGIN = 'https://panels.preview';
const WIDTHS = [
  { name: 'desktop', width: 1440, height: 900, scale: 1, mobile: false },
  { name: 'phone', width: 390, height: 844, scale: 2, mobile: true },
] as const;
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.ico': 'image/vnd.microsoft.icon',
  '.webmanifest': 'application/manifest+json',
};
const SETTLE_MS = 30_000;
const QUIET_MS = 800;
const OWNER_SHELL_READS = new Set(['/api/updates', '/api/work-moves/operations']);
const MAX_HEIGHT = 12_000;

function target_hash(values: Invocation['values']): { hash: string; label: string } {
  if (Boolean(values.chief) === (values.manager_id != null)) return { hash: '', label: '' };
  if (values.chief) return { hash: '#/workspace/chief-of-staff', label: 'chief' };
  return {
    hash: `#/workspace/manager/${encodeURIComponent(values.manager_id)}`,
    label: `manager-${values.manager_id}`,
  };
}

function relayed_body(invocation: Invocation, value: unknown): { body: string; type: string } {
  if (executor_client_settings(invocation.environment).root && value && typeof value === 'object') {
    const keys = Object.keys(value);
    const only = keys.length === 1 ? keys[0] : null;
    const inner = only ? (value as Record<string, unknown>)[only] : undefined;
    if (only === 'text' && typeof inner === 'string') return { body: inner, type: 'text/plain' };
    if (only === 'data' && (inner === null || typeof inner !== 'object' || Array.isArray(inner)))
      return { body: JSON.stringify(inner), type: 'application/json' };
  }
  return { body: JSON.stringify(value), type: 'application/json' };
}

function failure_message(error: unknown): string {
  if (!(error instanceof CliFailure)) return error instanceof Error ? error.message : String(error);
  const text = (error.result.stderr || error.result.stdout).trim();
  try {
    return String(JSON.parse(text)?.error?.message ?? text);
  } catch {
    return text;
  }
}

class Reads {
  open = 0;
  last = Date.now();
  readonly failed = new Map<string, string>();
  readonly invocation: Invocation;
  constructor(invocation: Invocation) {
    this.invocation = invocation;
  }
  async get(path: string): Promise<{ value: unknown } | { failure: string }> {
    this.open++;
    try {
      const quiet = { ...this.invocation, values: { ...this.invocation.values, as_json: true } };
      return { value: await send(quiet, 'GET', path) };
    } catch (error) {
      const message = failure_message(error),
        route = path.split('?')[0]!;
      if (!OWNER_SHELL_READS.has(route)) this.failed.set(route, message);
      return { failure: message };
    } finally {
      this.open--;
      this.last = Date.now();
    }
  }
  async settled(page: Page): Promise<void> {
    const deadline = Date.now() + SETTLE_MS;
    while (Date.now() < deadline) {
      const ready = await page.evaluate(
        () => document.documentElement.dataset.panelsReady === 'true',
      );
      if (ready && this.open === 0 && Date.now() - this.last >= QUIET_MS) return;
      await page.waitForTimeout(100);
    }
  }
}

async function serve(
  invocation: Invocation,
  root: string,
  index: string,
  reads: Reads,
  route: Route,
): Promise<void> {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== ORIGIN) return route.abort();
  if (url.pathname.startsWith('/api/')) {
    if (request.method() !== 'GET')
      return route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'preview', message: 'a page preview is read-only' },
        }),
      });
    const answer = await reads.get(url.pathname + url.search);
    if ('failure' in answer)
      return route.fulfill({
        status: 502,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'preview', message: answer.failure } }),
      });
    const { body, type } = relayed_body(invocation, answer.value);
    return route.fulfill({ status: 200, contentType: type, body });
  }
  for (const [prefix, folder] of [
    ['/_app/', 'web/dist'],
    ['/assets/', 'assets'],
    ['/static/', 'static'],
  ] as const) {
    if (!url.pathname.startsWith(prefix)) continue;
    const file = resolve(
      root,
      folder,
      '.' + decodeURIComponent(url.pathname.slice(prefix.length - 1)),
    );
    if (!file.startsWith(resolve(root, folder) + '/') || !existsSync(file))
      return route.fulfill({ status: 404, body: '' });
    const extension = file.slice(file.lastIndexOf('.'));
    return route.fulfill({
      status: 200,
      contentType: MIME[extension] ?? 'application/octet-stream',
      body: await readFile(file),
    });
  }
  if (request.resourceType() === 'document')
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: index });
  return route.fulfill({ status: 404, body: '' });
}

function answer_live(reads: Reads, socket: WebSocketRoute): void {
  let seq = 0;
  const send_frame = (sub: string | null, kind: string, data?: unknown) =>
    socket.send(JSON.stringify({ seq: ++seq, sub, kind, data }));
  const held = new Map<string, CurrentViewSnapshot>();
  const snapshot = async (id: string, params: Record<string, string> | undefined) => {
    const query = new URLSearchParams(params ?? {}).toString();
    const answer = await reads.get(`/api/navigation/view/snapshot?${query}`);
    if (!('value' in answer))
      return send_frame(id, 'ended', { status: 502, detail: answer.failure });
    const next = answer.value as CurrentViewSnapshot,
      previous = held.get(id);
    held.set(id, next);
    if (!previous) return send_frame(id, 'snapshot', next);
    send_frame(id, 'rescope', rescopeFromSnapshots(previous, next));
  };
  socket.onMessage((raw) => {
    let frame: { op?: string; id?: string; kind?: string; params?: Record<string, string> };
    try {
      frame = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (frame.op === 'hello') send_frame(null, 'ready', { heartbeat_ms: 15_000 });
    else if (frame.op === 'subscribe' && frame.kind === 'navigation' && frame.id)
      void snapshot(frame.id, frame.params);
    else if (frame.op === 'rescope' && frame.id) void snapshot(frame.id, frame.params);
  });
}

async function fit_height(page: Page, width: number, height: number): Promise<void> {
  const needed = await page.evaluate(() => {
    let extra = 0;
    for (const element of document.querySelectorAll<HTMLElement>('*')) {
      const style = getComputedStyle(element);
      if (!/(auto|scroll)/.test(style.overflowY)) continue;
      extra = Math.max(extra, element.scrollHeight - element.clientHeight);
    }
    return extra;
  });
  if (needed > 0)
    await page.setViewportSize({ width, height: Math.min(MAX_HEIGHT, height + needed) });
}

export async function run_page_preview(invocation: Invocation): Promise<CommandResult> {
  const values = invocation.values;
  const { hash, label } = target_hash(values);
  if (!hash)
    fail_validation(invocation, 'Use exactly one of --manager ID or --chief.', {
      recovery: 'panels page preview --help',
    });
  const root =
    invocation.environment.PLAN_APP_ROOT?.trim() || resolve(import.meta.dirname, '../../..');
  if (!existsSync(join(root, 'web/dist/index.html')))
    fail_validation(
      invocation,
      `This installation has no built web app at ${join(root, 'web/dist')}.`,
    );
  const out = resolve(values.out ?? (invocation.environment.TMPDIR?.trim() || tmpdir()));
  await mkdir(out, { recursive: true });
  const { chromium } = await import('playwright-core');
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (error) {
    fail_validation(
      invocation,
      'No Chromium for page previews on this machine. Install it once with: ' +
        `npx --prefix ${join(root, 'server')} playwright-core install chromium-headless-shell`,
      { cause: error },
    );
  }
  const index = await indexHtml(root, invocation.environment.PLAN_APP_SHA ?? null);
  const files: string[] = [];
  const failed = new Map<string, string>();
  try {
    for (const size of WIDTHS) {
      const context = await browser!.newContext({
        viewport: { width: size.width, height: size.height },
        deviceScaleFactor: size.scale,
        isMobile: size.mobile,
        hasTouch: size.mobile,
        serviceWorkers: 'block',
        colorScheme: 'light',
      });
      const reads = new Reads(invocation);
      await context.route('**/*', (route) => serve(invocation, root, index, reads, route));
      await context.routeWebSocket(/\/api\/live/, (socket) => answer_live(reads, socket));
      const page = await context.newPage();
      await page.goto(`${ORIGIN}/${hash}`);
      await reads.settled(page);
      await fit_height(page, size.width, size.height);
      await reads.settled(page);
      const file = join(out, `page-${label.replace(/[^A-Za-z0-9_-]/g, '_')}-${size.name}.png`);
      await page.screenshot({ path: file });
      files.push(file);
      for (const [path, failure] of reads.failed) failed.set(path, failure);
      await context.close();
    }
  } finally {
    await browser!.close();
  }
  const failed_reads = [...failed].map(([path, failure]) => ({ path, failure }));
  const note = failed_reads.length
    ? '\n\nThese reads failed, so parts of the page can be empty in the images:\n' +
      failed_reads.map(({ path, failure }) => `  ${path}: ${failure}`).join('\n')
    : '';
  return emit({ files, failed_reads }, values.as_json, files.join('\n') + note);
}
