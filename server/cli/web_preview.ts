/** What every preview shares: a headless Chromium that shows the web app of this installation. */
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import type { Browser, Route } from 'playwright-core';
import { indexHtml } from '../core/http/static.ts';
import type { Invocation } from './contracts.ts';
import { fail_validation } from './http.ts';

export const PREVIEW_ORIGIN = 'https://panels.preview';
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
/** No sound, and no question about a keychain, on the computer where the agent works. */
const BROWSER_FLAGS = ['--mute-audio', '--use-mock-keychain', '--password-store=basic'];

export interface WebPreview {
  readonly browser: Browser;
  /** The folder for the images. */
  readonly out: string;
  /** Answers a request for the page or a file of the app. Every other request gets a 404. */
  serve_app(route: Route): Promise<void>;
}
export async function open_web_preview(invocation: Invocation): Promise<WebPreview> {
  const { environment, values } = invocation;
  const root = environment.REGULAR_STAFF_APP_ROOT?.trim() || resolve(import.meta.dirname, '../..');
  if (!existsSync(join(root, 'web/dist/index.html')))
    fail_validation(
      invocation,
      `This installation has no built web app at ${join(root, 'web/dist')}.`,
    );
  const out = resolve(values.out ?? (environment.TMPDIR?.trim() || tmpdir()));
  await mkdir(out, { recursive: true });
  const index = await indexHtml(root, environment.REGULAR_STAFF_APP_SHA ?? null);
  const { chromium } = await import('playwright-core');
  let browser: Browser;
  try {
    browser = await chromium.launch({ headless: true, args: BROWSER_FLAGS });
  } catch (error) {
    return fail_validation(
      invocation,
      'No Chromium for previews on this machine. Install it once with: ' +
        `npx --prefix '${join(root, 'server')}' playwright-core install chromium-headless-shell`,
      { cause: error },
    );
  }
  return {
    browser,
    out,
    async serve_app(route) {
      const request = route.request();
      const { pathname } = new URL(request.url());
      for (const [prefix, folder] of [
        ['/_app/', 'web/dist'],
        ['/assets/', 'assets'],
        ['/static/', 'static'],
      ] as const) {
        if (!pathname.startsWith(prefix)) continue;
        const file = resolve(
          root,
          folder,
          '.' + decodeURIComponent(pathname.slice(prefix.length - 1)),
        );
        if (!file.startsWith(resolve(root, folder) + '/') || !existsSync(file))
          return route.fulfill({ status: 404, body: '' });
        return route.fulfill({
          status: 200,
          contentType: MIME[extname(file)] ?? 'application/octet-stream',
          body: await readFile(file),
        });
      }
      if (request.resourceType() === 'document')
        return route.fulfill({ status: 200, contentType: MIME['.html'], body: index });
      return route.fulfill({ status: 404, body: '' });
    },
  };
}
